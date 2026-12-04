import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readTextOrNull } from './file-watcher.ts';

/** Runs once, right after the reader's first look at the file: the moment a writer's rename can land. */
const race = vi.hoisted(() => ({ afterFirstAccess: undefined as (() => void) | undefined }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const thenRace =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const result = await fn(...args);
      const swap = race.afterFirstAccess;
      race.afterFirstAccess = undefined;
      swap?.();
      return result;
    };
  return { ...real, stat: thenRace(real.stat), open: thenRace(real.open) };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-race-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('readTextOrNull pairs the text with the mtime of the same file when a rename replaces it mid-read', async () => {
  const OLD_S = 1_700_000_000;
  const NEW_S = 1_800_000_000;
  const file = join(dir, 'agy-usage.json');
  const next = join(dir, 'agy-usage.json.tmp');
  writeFileSync(file, 'old');
  utimesSync(file, OLD_S, OLD_S);
  writeFileSync(next, 'new');
  utimesSync(next, NEW_S, NEW_S);
  race.afterFirstAccess = () => renameSync(next, file);

  const read = await readTextOrNull(file);
  expect(read).not.toBeNull();
  expect(Math.round(read!.mtimeMs / 1000)).toBe(read!.text === 'old' ? OLD_S : NEW_S);
});
