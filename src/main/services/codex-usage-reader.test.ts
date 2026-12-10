import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readCodexUsage } from './codex-usage-reader.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-codex-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const line = (used: number, limits = true) =>
  JSON.stringify({ timestamp: '2026-12-10T08:00:00Z', type: 'event_msg', payload: { type: 'token_count', rate_limits: limits ? { primary: { used_percent: used, resets_at: 1_800_000_000 } } : null } });

function rollout(day: string, name: string, lines: string[], mtimeSec: number) {
  const folder = join(dir, ...day.split('/'));
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `rollout-${name}.jsonl`);
  writeFileSync(file, `${lines.join('\n')}\n`);
  utimesSync(file, mtimeSec, mtimeSec);
}

it('a missing or empty sessions folder is no reading', async () => {
  expect(await readCodexUsage(join(dir, 'nope'))).toBeNull();
  expect(await readCodexUsage(dir)).toBeNull();
});

it('reads the newest file first, and looks further back past a codex exec session with no limits', async () => {
  rollout('2026/12/08', 'a', [line(10)], 1000);
  rollout('2026/12/09', 'b', [line(20), line(25)], 2000);
  rollout('2026/12/10', 'c', [line(0, false)], 3000);
  writeFileSync(join(dir, '2026', '12', '10', 'notes.txt'), line(99));
  expect((await readCodexUsage(dir))!.primary!.usedPercent).toBe(25);
  rollout('2026/12/10', 'd', [line(40)], 4000);
  expect((await readCodexUsage(dir))!.primary!.usedPercent).toBe(40);
});

it('does not read a file again while its size and mtime stay the same, and does once either changes', async () => {
  rollout('2026/12/10', 'a', [line(10)], 1000);
  expect((await readCodexUsage(dir))!.primary!.usedPercent).toBe(10);
  // Same length, same mtime: the reading remembered stands, so the file was not read.
  rollout('2026/12/10', 'a', [line(70)], 1000);
  expect((await readCodexUsage(dir))!.primary!.usedPercent).toBe(10);
  rollout('2026/12/10', 'a', [line(70)], 1001);
  expect((await readCodexUsage(dir))!.primary!.usedPercent).toBe(70);
  rollout('2026/12/10', 'a', [line(75), line(80)], 1001);
  expect((await readCodexUsage(dir))!.primary!.usedPercent).toBe(80);
});
