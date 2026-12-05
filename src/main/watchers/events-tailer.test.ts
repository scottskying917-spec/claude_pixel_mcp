import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventsTailer, type TailerOptions } from './events-tailer.ts';

let dir: string;
let path: string;
let prevPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-tail-'));
  path = join(dir, 'events.jsonl');
  prevPath = join(dir, 'events.prev.jsonl');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A minimal events.jsonl line whose summary names it. */
const line = (name: string) => `${JSON.stringify({ v: 2, ts: '2026-12-04T01:00:00.000Z', source: 'emit', event: 'Activity', summary: name })}\n`;
const lines = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => line(`n${from + i}`)).join('');
const tail = (options: Partial<TailerOptions> = {}) => createEventsTailer({ path, prevPath, settleMs: 5, ...options });
const names = async (t: ReturnType<typeof tail>) => (await t.read()).map((e) => e.summary);

describe('events tailer', () => {
  it('a missing file reads as no events, and is read from the start once it appears', async () => {
    const t = tail();
    expect(await names(t)).toEqual([]);
    writeFileSync(path, line('a') + line('b'));
    expect(await names(t)).toEqual(['a', 'b']);
    expect(await names(t)).toEqual([]);
  });

  it('reads only new lines, and holds a partial line until its newline arrives', async () => {
    writeFileSync(path, line('a'));
    const t = tail();
    expect(await names(t)).toEqual(['a']);
    const b = line('b');
    appendFileSync(path, b.slice(0, 20));
    expect(await names(t)).toEqual([]);
    appendFileSync(path, b.slice(20) + line('c'));
    expect(await names(t)).toEqual(['b', 'c']);
  });

  it('keeps a multi-byte character split across two reads intact', async () => {
    const text = line('額度用完');
    const bytes = Buffer.from(text);
    const cut = bytes.indexOf(Buffer.from('額')) + 1; // inside the first character
    writeFileSync(path, bytes.subarray(0, cut));
    const t = tail();
    expect(await names(t)).toEqual([]);
    appendFileSync(path, bytes.subarray(cut));
    expect(await names(t)).toEqual(['額度用完']);
  });

  it('skips and counts lines that do not parse, CRLF lines parse', async () => {
    writeFileSync(path, `${line('a')}not json\n{"v":99}\n\n${line('b').replace('\n', '\r\n')}`);
    const t = tail();
    expect(await names(t)).toEqual(['a', 'b']);
    expect(t.unparsable).toBe(2);
  });

  it('starts over when the file is truncated', async () => {
    writeFileSync(path, line('a') + line('b') + line('c'));
    const t = tail();
    await t.read();
    writeFileSync(path, line('d'));
    expect(await names(t)).toEqual(['d']);
  });

  it('starts over when the file is replaced by a longer one', async () => {
    writeFileSync(path, line('a'));
    const t = tail();
    await t.read();
    writeFileSync(join(dir, 'other'), line('x') + line('y'));
    renameSync(join(dir, 'other'), path);
    expect(await names(t)).toEqual(['x', 'y']);
  });

  it('rotates past the line limit: every line once, the last ones kept in events.prev.jsonl', async () => {
    writeFileSync(path, lines(0, 12));
    const t = tail({ rotateLines: 10, keepLines: 4 });
    expect(await names(t)).toEqual(Array.from({ length: 12 }, (_, i) => `n${i}`));
    expect(readFileSync(prevPath, 'utf8')).toBe(lines(8, 12));
    expect(existsSync(path)).toBe(false);
    appendFileSync(path, line('after'));
    expect(await names(t)).toEqual(['after']);
  });

  it('rotates past the byte limit', async () => {
    writeFileSync(path, lines(0, 5));
    const t = tail({ rotateBytes: line('n0').length * 3, keepLines: 2 });
    expect((await t.read()).length).toBe(5);
    expect(readFileSync(prevPath, 'utf8')).toBe(lines(3, 5));
  });

  it('delivers every event once when the rotation cleanup fails, and finishes the cleanup on a later read', async () => {
    writeFileSync(path, lines(0, 12));
    mkdirSync(prevPath); // writing events.prev.jsonl fails while a folder sits there, as a locked file would
    const t = tail({ rotateLines: 10, keepLines: 4 });
    expect(await names(t)).toEqual(Array.from({ length: 12 }, (_, i) => `n${i}`));
    expect(existsSync(`${path}.rotating`)).toBe(true);
    expect(readdirSync(dir).some((f) => f.endsWith('.tmp'))).toBe(false);

    appendFileSync(path, line('after'));
    expect(await names(t)).toEqual(['after']); // still blocked: new lines flow, the drained ones are not repeated
    rmSync(prevPath, { recursive: true });
    appendFileSync(path, line('later'));
    expect(await names(t)).toEqual(['later']);
    expect(existsSync(`${path}.rotating`)).toBe(false);
    expect(readFileSync(prevPath, 'utf8')).toBe(lines(8, 12));
  });

  it('finishes a rotation a crash left behind, before the new file', async () => {
    writeFileSync(`${path}.rotating`, lines(0, 3));
    writeFileSync(path, line('new'));
    const t = tail({ keepLines: 2 });
    expect(await names(t)).toEqual(['n0', 'n1', 'n2', 'new']);
    expect(existsSync(`${path}.rotating`)).toBe(false);
    expect(readFileSync(prevPath, 'utf8')).toBe(lines(1, 3));
  });

  it('loses no line and reads none twice while another process appends through many rotations', async () => {
    const total = 3000;
    // A hook-like writer: open, append one whole line, close; a lock during a rename is retried.
    const writer = `
      const fs = require('fs');
      for (let i = 0; i < ${total}; i++) {
        const text = ${JSON.stringify(line('NAME'))}.replace('NAME', 'n' + i);
        for (;;) { try { fs.appendFileSync(process.argv[1], text); break; } catch (e) { if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e; } }
      }`;
    const child = spawn(process.execPath, ['-e', writer, path], { stdio: 'inherit' });
    const exited = new Promise<number | null>((done) => child.once('exit', done));
    let running = true;
    void exited.then(() => (running = false));

    const t = tail({ rotateLines: 100, keepLines: 20 });
    const seen: (string | null)[] = [];
    while (running) {
      seen.push(...(await t.read()).map((e) => e.summary));
      await sleep(2);
    }
    expect(await exited).toBe(0);
    seen.push(...(await t.read()).map((e) => e.summary));

    expect(seen).toEqual(Array.from({ length: total }, (_, i) => `n${i}`));
    expect(existsSync(prevPath)).toBe(true); // it really rotated
  }, 60_000);
});
