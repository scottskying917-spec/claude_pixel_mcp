/**
 * Programs the office starts, always by full path (審查第 1 點, 12/10). Windows looks for a bare name in the current
 * folder before PATH unless `NoDefaultCurrentDirectoryInExePath` is set, and most machines leave it unset: a
 * `cmd.exe` planted in a project folder would run in place of the real one. Windows' own programs come from
 * `%SystemRoot%\System32`; a user's CLI from an absolute PATH folder.
 */
import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { win32 } from 'node:path';
import { envValue, findOnPath, isFullPath } from './accounts.ts';

const UNDER_SYSTEM_ROOT = {
  cmd: ['System32', 'cmd.exe'],
  powershell: ['System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'],
  taskkill: ['System32', 'taskkill.exe'],
} as const;
export type SystemProgram = keyof typeof UNDER_SYSTEM_ROOT;

const DEFAULT_SYSTEM_ROOT = 'C:\\Windows';

type Env = Record<string, string | undefined>;

/**
 * Whether `path` is there, a link included: an app execution alias (`wt.exe`, a Store app's CLI) is a link that
 * `existsSync` follows and reports missing, while `lstat` sees it and the program still starts (第 2 輪第 2 點).
 */
export function linkExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** `name` under `SystemRoot` when that is a full path holding it, else under `C:\Windows`: never a bare name. */
export function systemProgram(name: SystemProgram, env: Env = process.env, exists: (path: string) => boolean = linkExists): string {
  const root = envValue(env, 'SYSTEMROOT');
  if (root !== undefined && isFullPath(root)) {
    const file = win32.join(root, ...UNDER_SYSTEM_ROOT[name]);
    if (exists(file)) return file;
  }
  return win32.join(DEFAULT_SYSTEM_ROOT, ...UNDER_SYSTEM_ROOT[name]);
}

/** The two programs a new terminal window is made of. */
export interface TerminalPrograms {
  cmd: string;
  powershell: string;
}

export const terminalPrograms = (env: Env = process.env, exists: (path: string) => boolean = linkExists): TerminalPrograms => ({
  cmd: systemProgram('cmd', env, exists),
  powershell: systemProgram('powershell', env, exists),
});

/** `name` as Node starts it without a shell (a `.com` or `.exe`), from an absolute PATH folder; null when there is none. */
export const exeOnPath = (name: string, env: Env = process.env, exists: (path: string) => boolean = linkExists): string | null =>
  findOnPath(name, envValue(env, 'PATH') ?? '', '.COM;.EXE', exists);

/**
 * Ends `pid` and every process it started, at most a second spent: a timeout that ended only the top process would
 * leave what it started running, still holding the pipes its caller waits on.
 */
export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync(systemProgram('taskkill'), ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, timeout: 1_000 });
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Gone already.
  }
}
