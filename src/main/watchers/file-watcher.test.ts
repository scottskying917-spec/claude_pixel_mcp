import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readTextOrNull, watchFile, withRetry, type Watcher } from './file-watcher.ts';

let dir: string;
let watcher: Watcher | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-watch-'));
});
afterEach(() => {
  watcher?.close();
  watcher = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const locked = (code: string) => Object.assign(new Error(code), { code });

/** Watches `path`, counting calls. */
function count(path: string, options: Parameters<typeof watchFile>[2]) {
  const calls = { n: 0 };
  watcher = watchFile(path, () => calls.n++, options);
  return calls;
}

describe('watchFile', () => {
  it('a burst of writes makes one call, after the debounce', async () => {
    const file = join(dir, 'a.json');
    writeFileSync(file, '0');
    const calls = count(file, { debounceMs: 150, pollMs: 60_000 });
    await sleep(50);
    for (let i = 1; i <= 5; i++) {
      writeFileSync(file, String(i));
      await sleep(10);
    }
    expect(calls.n).toBe(0);
    await sleep(400);
    expect(calls.n).toBe(1);
  });

  it('sees a file created later and a file replaced by rename', async () => {
    const file = join(dir, 'a.json');
    const calls = count(file, { debounceMs: 30, pollMs: 60_000 });
    await sleep(50);
    writeFileSync(file, 'new');
    await expect.poll(() => calls.n).toBe(1);
    writeFileSync(join(dir, 'a.json.tmp'), 'replaced');
    renameSync(join(dir, 'a.json.tmp'), file);
    await expect.poll(() => calls.n).toBe(2);
  });

  it('one write makes one call: the poll does not report a change fs.watch already reported', async () => {
    const file = join(dir, 'a.json');
    writeFileSync(file, '0');
    const calls = count(file, { debounceMs: 20, pollMs: 300 });
    await sleep(100);
    writeFileSync(file, '1');
    await sleep(900); // three polls
    expect(calls.n).toBe(1);
  });

  it('ignores other files in the folder', async () => {
    const calls = count(join(dir, 'a.json'), { debounceMs: 30, pollMs: 60_000 });
    await sleep(50);
    writeFileSync(join(dir, 'b.json'), 'other');
    await sleep(300);
    expect(calls.n).toBe(0);
  });

  it('falls back to the stat poll when the folder cannot be watched yet', async () => {
    const sub = join(dir, 'later');
    const file = join(sub, 'a.json');
    const calls = count(file, { debounceMs: 20, pollMs: 50 });
    await sleep(100);
    mkdirSync(sub);
    writeFileSync(file, 'x');
    await expect.poll(() => calls.n).toBe(1);
  });

  it('makes no call after close', async () => {
    const file = join(dir, 'a.json');
    const calls = count(file, { debounceMs: 20, pollMs: 50 });
    await sleep(50);
    watcher!.close();
    writeFileSync(file, 'x');
    await sleep(300);
    expect(calls.n).toBe(0);
  });
});

describe('withRetry', () => {
  it('retries while the file is locked, then returns', async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        if (++calls < 3) throw locked(calls === 1 ? 'EBUSY' : 'EPERM');
        return 'ok';
      },
      { delayMs: 1 },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
  });

  it('gives up after its attempts', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw locked('EBUSY'); }, { attempts: 3, delayMs: 1 })).rejects.toMatchObject({ code: 'EBUSY' });
    expect(calls).toBe(3);
  });

  it('never retries an error that is not a lock', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw locked('ENOENT'); }, { delayMs: 1 })).rejects.toMatchObject({ code: 'ENOENT' });
    expect(calls).toBe(1);
  });
});

describe('readTextOrNull', () => {
  it('reads text and mtime, and returns null for a missing file', async () => {
    const file = join(dir, 'a.txt');
    expect(await readTextOrNull(file)).toBeNull();
    writeFileSync(file, 'hello');
    expect(await readTextOrNull(file)).toMatchObject({ text: 'hello', mtimeMs: expect.any(Number) });
  });
});
