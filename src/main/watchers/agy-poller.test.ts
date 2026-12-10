import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runAgyUsage } from './agy-poller.ts';

const execFile = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFile }));

let bin: string;
beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), 'pixel-office-alias-'));
  execFile.mockReset();
  execFile.mockImplementation((_file, _args, _options, callback: (error: Error | null, stdout: string) => void) => callback(null, '{"status":"SUCCESS"}'));
});
afterEach(() => rmSync(bin, { recursive: true, force: true }));

it('runs `agy usage --json` for an agy that is an app execution alias, a link existsSync calls missing (第 2 輪第 2 點)', async () => {
  // A junction to nowhere stands in for the alias: lstat sees it, existsSync follows it and finds nothing.
  const alias = join(bin, 'agy.exe');
  symlinkSync(join(bin, 'nowhere'), alias, 'junction');
  expect(existsSync(alias)).toBe(false);
  expect(await runAgyUsage({ PATH: bin })).toBe('{"status":"SUCCESS"}');
  expect(execFile).toHaveBeenCalledWith(alias, ['usage', '--json'], expect.anything(), expect.any(Function));
});

it('runs nothing when PATH has no agy', async () => {
  await expect(runAgyUsage({ PATH: bin })).rejects.toThrow(/not on PATH/);
  expect(execFile).not.toHaveBeenCalled();
});
