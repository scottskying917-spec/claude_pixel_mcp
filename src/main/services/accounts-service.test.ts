import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StatusRun } from '../../shared/accounts.ts';
import { systemProgram } from '../../shared/system-exe.ts';
import { OUTPUT_LIMIT, createAccountsService, runStatus, type StatusRunner } from './accounts-service.ts';

const DATA = 'D:\\data';
const BIN = 'D:\\data\\bin';
const HOME = 'C:\\Users\\demo';
/** cmd where an env with no SystemRoot puts it. */
const CMD = 'C:\\Windows\\System32\\cmd.exe';

/** A runner that records every call and answers each from `answer`, waiting for `release` when one is given. */
function recorder(answer: (file: string, args: readonly string[]) => StatusRun) {
  const calls: { file: string; args: readonly string[]; cwd: string; env?: Record<string, string>; verbatim?: boolean }[] = [];
  let running = 0;
  let most = 0;
  const run: StatusRunner = async (file, args, { cwd, env, verbatim }) => {
    calls.push({ file, args, cwd, env, verbatim });
    running++;
    most = Math.max(most, running);
    await new Promise((done) => setTimeout(done, 1));
    running--;
    return answer(file, args);
  };
  return { run, calls, most: () => most };
}

const installed = (...names: string[]) => {
  const files = new Set(names);
  return (p: string) => files.has(p);
};

describe('isolated mode never runs a real CLI', () => {
  it('without PIXEL_OFFICE_STATUS_CMD: the PATH lookup only, every login unknown, nothing run', async () => {
    const r = recorder(() => ({ code: 0, stdout: '', stderr: '', timedOut: false }));
    const service = createAccountsService({ env: { PIXEL_OFFICE_DATA_DIR: DATA, PIXEL_OFFICE_PATH: BIN, PATH: 'C:\\real' }, exists: installed(`${BIN}\\claude.cmd`, 'C:\\real\\codex.cmd'), cwd: HOME, execPath: 'electron.exe', run: r.run });
    expect(await service.check()).toEqual([
      { id: 'claude', installed: true, login: 'unknown' },
      { id: 'agy', installed: false, login: 'unknown' },
      { id: 'codex', installed: false, login: 'unknown' },
      { id: 'grok', installed: false, login: 'unknown' },
    ]);
    expect(r.calls).toEqual([]);
  });

  it('with it: runs the fake script under Electron in Node mode, given the command and its status arguments', async () => {
    const r = recorder((_file, args) => (args[1] === 'codex' ? { code: 1, stdout: 'Not logged in', stderr: '', timedOut: false } : { code: 0, stdout: '{"loggedIn": true}', stderr: '', timedOut: false }));
    const service = createAccountsService({
      env: { PIXEL_OFFICE_DATA_DIR: DATA, PIXEL_OFFICE_PATH: BIN, PIXEL_OFFICE_STATUS_CMD: 'D:\\fake-status.mjs' },
      exists: installed(`${BIN}\\claude.cmd`, `${BIN}\\codex.cmd`),
      cwd: DATA,
      execPath: 'electron.exe',
      run: r.run,
    });
    expect((await service.check()).map((s) => s.login)).toEqual(['logged_in', 'unknown', 'logged_out', 'unknown']);
    expect(r.calls).toEqual([
      { file: 'electron.exe', args: ['D:\\fake-status.mjs', 'claude', 'auth', 'status', '--json'], cwd: DATA, env: { ELECTRON_RUN_AS_NODE: '1' }, verbatim: undefined },
      { file: 'electron.exe', args: ['D:\\fake-status.mjs', 'codex', 'login', 'status'], cwd: DATA, env: { ELECTRON_RUN_AS_NODE: '1' }, verbatim: undefined },
    ]);
  });

  it('PIXEL_OFFICE_STATUS_CMD without a data dir is ignored', async () => {
    const r = recorder(() => ({ code: 0, stdout: '', stderr: '', timedOut: false }));
    const service = createAccountsService({ env: { PIXEL_OFFICE_STATUS_CMD: 'D:\\fake.mjs', PATH: 'C:\\bin' }, exists: installed('C:\\bin\\grok.exe'), cwd: HOME, execPath: 'electron.exe', run: r.run });
    await service.checkOne('grok');
    expect(r.calls).toEqual([{ file: 'C:\\bin\\grok.exe', args: ['models'], cwd: HOME, env: undefined, verbatim: undefined }]);
  });
});

describe('the user\'s own CLIs (default mode)', () => {
  it('runs an .exe directly and an npm .cmd shim through cmd by its full path, both in the home folder (審查第 1、2 點)', async () => {
    const r = recorder(() => ({ code: 0, stdout: '', stderr: '', timedOut: false }));
    const service = createAccountsService({ env: { Path: 'C:\\npm;C:\\bin', PATHEXT: '.EXE;.CMD' }, exists: installed('C:\\npm\\codex.cmd', 'C:\\bin\\grok.exe'), cwd: HOME, execPath: 'x', run: r.run });
    await service.checkOne('codex');
    await service.checkOne('grok');
    expect(r.calls).toEqual([
      { file: CMD, args: ['/d', '/s', '/c', '""C:\\npm\\codex.cmd" login status"'], cwd: HOME, env: undefined, verbatim: true },
      { file: 'C:\\bin\\grok.exe', args: ['models'], cwd: HOME, env: undefined, verbatim: undefined },
    ]);
  });

  it('never hands cmd a shim whose path holds a character cmd reads: that login reads unknown (審查第 7 點)', async () => {
    const r = recorder(() => ({ code: 0, stdout: '', stderr: '', timedOut: false }));
    for (const dir of ['C:\\100%\\npm', 'C:\\a&b', 'C:\\x"y', 'C:\\hi!']) {
      const service = createAccountsService({ env: { PATH: dir, PATHEXT: '.CMD' }, cwd: HOME, exists: installed(`${dir}\\codex.cmd`), execPath: 'x', run: r.run });
      expect(await service.checkOne('codex'), dir).toEqual({ id: 'codex', installed: true, login: 'unknown' });
    }
    expect(r.calls).toEqual([]);
  });

  it('a status command that times out reads unknown', async () => {
    const r = recorder(() => ({ code: null, stdout: '', stderr: '', timedOut: true }));
    const service = createAccountsService({ env: { PATH: 'C:\\bin', PATHEXT: '.EXE' }, exists: installed('C:\\bin\\claude.exe'), cwd: HOME, execPath: 'x', run: r.run });
    expect(await service.checkOne('claude')).toEqual({ id: 'claude', installed: true, login: 'unknown' });
  });
});

describe('one command at a time', () => {
  it('a check while one runs shares it; single checks wait their turn; known() runs nothing and remembers the last login', async () => {
    const r = recorder(() => ({ code: 0, stdout: '{"loggedIn": true}', stderr: '', timedOut: false }));
    const all = ['claude', 'agy', 'codex', 'grok'].map((c) => `C:\\bin\\${c}.exe`);
    const service = createAccountsService({ env: { PATH: 'C:\\bin', PATHEXT: '.EXE' }, exists: installed(...all), cwd: HOME, execPath: 'x', run: r.run });
    expect(service.known('claude')).toEqual({ id: 'claude', installed: true, login: 'unknown' });
    const first = service.check();
    const second = service.check();
    const one = service.checkOne('claude');
    expect(second).toBe(first);
    await Promise.all([first, one]);
    expect(r.calls).toHaveLength(4);
    expect(r.most()).toBe(1);
    expect(service.known('claude')).toEqual({ id: 'claude', installed: true, login: 'logged_in' });
    await Promise.all([service.checkOne('agy'), service.checkOne('grok'), service.check()]);
    expect(r.calls).toHaveLength(10);
    expect(r.most()).toBe(1);
  });
});

describe('runStatus with real processes (審查第 3、4 點)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pixel-office-status-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const script = (name: string, body: string) => {
    const file = join(dir, name);
    writeFileSync(file, body);
    return file;
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('past its time ends the command with everything it started, and answers without waiting for the pipes', async () => {
    const pidFile = join(dir, 'node.pid');
    // As an npm shim runs: cmd starts node, and node, not cmd, holds the pipes and hangs.
    const hang = script('hang.cjs', `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); process.stdout.write('started'); setInterval(() => {}, 1000);`);
    const start = Date.now();
    const result = await runStatus(systemProgram('cmd'), ['/d', '/s', '/c', `""${process.execPath}" "${hang}""`], { timeoutMs: 3_000, cwd: dir, verbatim: true });
    const node = Number(readFileSync(pidFile, 'utf8'));
    try {
      expect(result).toEqual({ code: null, stdout: 'started', stderr: '', timedOut: true });
      expect(Date.now() - start).toBeLessThan(8_000);
      await expect.poll(() => alive(node), { timeout: 5_000 }).toBe(false);
    } finally {
      if (alive(node)) process.kill(node);
    }
  }, 20_000);

  it('closes stdin at once: a command that reads its input gets EOF, not its timeout', async () => {
    const reads = script('reads.cjs', "let n = 0; process.stdin.on('data', (c) => (n += c.length)); process.stdin.on('end', () => process.stdout.write('eof ' + n));");
    expect(await runStatus(process.execPath, [reads], { timeoutMs: 10_000, cwd: dir })).toEqual({ code: 0, stdout: 'eof 0', stderr: '', timedOut: false });
  }, 15_000);

  it('keeps stdout and stderr apart, and runs in the folder it is given', async () => {
    const both = script('both.cjs', "process.stdout.write(JSON.stringify({ cwd: process.cwd() })); process.stderr.write('warning'); process.exitCode = 3;");
    const result = await runStatus(process.execPath, [both], { timeoutMs: 10_000, cwd: dir });
    expect({ ...result, stdout: JSON.parse(result.stdout) }).toEqual({ code: 3, stdout: { cwd: dir }, stderr: 'warning', timedOut: false });
  }, 15_000);

  it('past the output limit ends the command and reads as saying nothing', async () => {
    const flood = script('flood.cjs', `process.stdout.write('x'.repeat(${OUTPUT_LIMIT + 1})); setInterval(() => {}, 1000);`);
    const start = Date.now();
    expect(await runStatus(process.execPath, [flood], { timeoutMs: 10_000, cwd: dir })).toEqual({ code: null, stdout: '', stderr: '', timedOut: false });
    expect(Date.now() - start).toBeLessThan(8_000);
  }, 15_000);
});
