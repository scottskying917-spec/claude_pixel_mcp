import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exeOnPath, linkExists, systemProgram, terminalPrograms } from './system-exe.ts';

const SRC = resolve(import.meta.dirname, '..');

describe('systemProgram', () => {
  const at = (root: string) => ({
    cmd: `${root}\\System32\\cmd.exe`,
    powershell: `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    taskkill: `${root}\\System32\\taskkill.exe`,
  });

  it('is the program under SystemRoot, read in any case, when it is there', () => {
    const files = new Set(Object.values(at('D:\\Win')));
    for (const name of ['cmd', 'powershell', 'taskkill'] as const) expect(systemProgram(name, { SYSTEMROOT: 'D:\\Win' }, (p) => files.has(p))).toBe(at('D:\\Win')[name]);
    expect(terminalPrograms({ SystemRoot: 'D:\\Win' }, (p) => files.has(p))).toEqual({ cmd: at('D:\\Win').cmd, powershell: at('D:\\Win').powershell });
  });

  it('falls back to C:\\Windows, never to a bare name: SystemRoot unset, relative, or without the program', () => {
    for (const env of [{}, { SystemRoot: 'Windows' }, { SystemRoot: '.' }, { SystemRoot: '\\Windows' }, { SystemRoot: 'D:\\Empty' }]) {
      expect(systemProgram('cmd', env, (p) => !p.startsWith('D:')), JSON.stringify(env)).toBe(at('C:\\Windows').cmd);
      expect(systemProgram('powershell', env, () => false), JSON.stringify(env)).toBe(at('C:\\Windows').powershell);
    }
  });
});

describe('exeOnPath', () => {
  it('finds a .com or .exe in a full PATH folder only, never an npm shim Node could not start without a shell', () => {
    const files = new Set(['C:\\npm\\agy.cmd', 'C:\\tools\\agy.exe', 'agy.exe']);
    expect(exeOnPath('agy', { Path: '.;C:\\npm;C:\\tools' }, (p) => files.has(p))).toBe('C:\\tools\\agy.exe');
    expect(exeOnPath('agy', { PATH: '.;C:\\npm' }, (p) => files.has(p))).toBeNull();
    expect(exeOnPath('agy', {}, () => true)).toBeNull();
  });

  it('finds an app execution alias by default: a link existsSync follows and calls missing (第 2 輪第 2 點)', () => {
    const bin = mkdtempSync(join(tmpdir(), 'pixel-office-alias-'));
    try {
      const alias = join(bin, 'agy.exe');
      symlinkSync(join(bin, 'nowhere'), alias, 'junction');
      expect(existsSync(alias)).toBe(false);
      expect(linkExists(alias)).toBe(true);
      expect(exeOnPath('agy', { PATH: bin })).toBe(alias);
      expect(linkExists(join(bin, 'grok.exe'))).toBe(false);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

/** Every source file under src, tests left out. */
function allSources(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return allSources(path);
    return /\.(?:ts|cts|mts)$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

/** The same, less the module that names the system programs. */
const sources = () => allSources().filter((file) => !file.endsWith('system-exe.ts'));

describe('no program is started by a bare name (審查第 1 點)', () => {
  it('src starts no spawn, execFile or exec with a literal program name', () => {
    const found = sources().flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*['"`]/g)].map((m) => `${relative(SRC, file)}: ${m[0]}`),
    );
    expect(found).toEqual([]);
  });

  it('src names no Windows program as a bare word: each comes from systemProgram', () => {
    // `'cmd'` and `'powershell'` alone are names in the office's own types (systemProgram's, the status line's shell).
    const bare = /['"`](?:(?:cmd|powershell|pwsh|taskkill|where|explorer|reg|tasklist|conhost)\.exe|taskkill|where|tasklist|explorer|pwsh)['"`]/gi;
    const found = sources().flatMap((file) => [...readFileSync(file, 'utf8').matchAll(bare)].map((m) => `${relative(SRC, file)}: ${m[0]}`));
    expect(found).toEqual([]);
  });

  it('only the reviewed files start a process at all, and none through a shell (第 2 輪第 4 點)', () => {
    // A program name built at run time escapes the scans above; these are the files whose spawns were each checked by hand.
    const reviewed = ['hook/statusline-run.ts', 'main/index.ts', 'main/services/accounts-service.ts', 'main/services/agy-models-service.ts', 'main/watchers/agy-poller.ts', 'shared/system-exe.ts'];
    const starters = allSources()
      .filter((file) => /['"`](?:node:)?child_process['"`]/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file).replaceAll('\\', '/'));
    expect(starters.sort()).toEqual(reviewed);
    expect(allSources().filter((file) => /\bshell\s*:\s*true\b/.test(readFileSync(file, 'utf8')))).toEqual([]);
  });
});

/**
 * The bug itself, with real processes: a project folder holding a `cmd.exe`, `powershell.exe` and `taskkill.exe` (each
 * a harmless copy of `hostname.exe`, which fails on any argument it is given). Windows looks in the current folder first
 * unless `NoDefaultCurrentDirectoryInExePath` is set, as it is on some machines: the probe runs without it, in that
 * folder, and shows first that a bare name does find the planted copy, then that the office's code never does.
 */
describe.skipIf(process.platform !== 'win32')('a project folder with planted system programs (審查第 1 點)', () => {
  let dir: string;
  let project: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pixel-office-planted-'));
    project = join(dir, 'project');
    mkdirSync(project);
    const hostname = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'hostname.exe');
    for (const name of ['cmd.exe', 'powershell.exe', 'taskkill.exe']) copyFileSync(hostname, join(project, name));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('runs the real cmd, PowerShell and taskkill from the status check, the status line and its kill', () => {
    // A stand-in Claude Code as npm installs it: a .cmd shim, which only a real cmd runs.
    const npm = join(dir, 'npm');
    mkdirSync(npm);
    writeFileSync(join(npm, 'claude.cmd'), '@echo {"loggedIn": true}\r\n');
    const url = (path: string) => JSON.stringify(pathToFileURL(join(SRC, path)).href);
    const probe = join(dir, 'probe.mts');
    writeFileSync(
      probe,
      `import { spawn, spawnSync } from 'node:child_process';
const { killTree, systemProgram } = await import(${url('shared/system-exe.ts')});
const { createAccountsService } = await import(${url('main/services/accounts-service.ts')});
const { runShell } = await import(${url('hook/statusline-run.ts')});
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const control = spawnSync('cmd.exe', ['/d', '/c', 'echo real-cmd'], { encoding: 'utf8' });
const bare = { stdout: control.stdout.trim(), status: control.status };
const accounts = createAccountsService({ env: { PATH: ${JSON.stringify(npm)}, PATHEXT: '.CMD', SystemRoot: process.env.SystemRoot }, cwd: process.cwd(), exists: (await import('node:fs')).existsSync, execPath: process.execPath });
const status = await accounts.checkOne('claude');
// Which PowerShell runs, not how fast: a cold start on a slow machine takes longer than a status line's limit.
const shell = (await runShell('powershell', "Write-Output 'real-powershell'", '', process.env, { timeoutMs: 40_000 }))?.stdout.toString('utf8').trim();
const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
await new Promise((done) => sleeper.once('spawn', done));
killTree(sleeper.pid);
await new Promise((done) => setTimeout(done, 1000));
const killed = !alive(sleeper.pid);
if (!killed) process.kill(sleeper.pid);
process.stdout.write(JSON.stringify({ bare, cmd: systemProgram('cmd'), status, shell, killed }));
`,
    );
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'NODEFAULTCURRENTDIRECTORYINEXEPATH'));
    const run = spawnSync(process.execPath, [probe], { cwd: project, env, encoding: 'utf8', timeout: 60_000 });
    expect(run.status, run.stderr).toBe(0);
    const out = JSON.parse(run.stdout) as { bare: { stdout: string; status: number }; cmd: string; status: unknown; shell: string; killed: boolean };
    // The control: a bare name runs the planted copy, which refuses cmd's arguments, where the real cmd would echo.
    expect(out.bare.stdout).not.toBe('real-cmd');
    expect(out.bare.status).not.toBe(0);
    expect(out.cmd).toMatch(/^[A-Za-z]:\\.*\\System32\\cmd\.exe$/i);
    expect.soft(out.status).toEqual({ id: 'claude', installed: true, login: 'logged_in' });
    expect.soft(out.shell).toBe('real-powershell');
    expect.soft(out.killed).toBe(true);
  }, 90_000);
});
