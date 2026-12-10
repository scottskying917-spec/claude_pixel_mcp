/**
 * One run of the office's Claude Code status line (12/9 第 1 點 S3): records the quota Claude Code passes on stdin
 * where the office reads it, then prints the office's line, or runs the status line it wraps and passes on what that
 * prints and its exit code. Imports only shared logic, so it starts fast and never loads Electron.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { defaultUserDataDir, resolveDataPaths } from '../shared/data-paths.ts';
import { findGitBash, parseStatuslineArgs, statuslineState, statuslineText, type StatuslineShell } from '../shared/statusline.ts';

/** Under Claude Code's own: a new update cancels a run still going, and a stuck one must never hold the line. */
export const WRAPPED_TIMEOUT_MS = 4_500;
/** The whole run's ceiling (pixel-statusline.ts): past it the script exits, even with a wrapped tree still holding stdout. */
export const RUN_TIMEOUT_MS = 5_000;

/** What a wrapped status line printed and exited with. */
export interface ShellResult {
  stdout: Buffer;
  status: number;
}

export interface StatuslineContext {
  /** The script's own arguments. */
  args: readonly string[];
  stdin: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  homeDir: string;
  now: Date;
  /** Runs `command` in `shell` with `input` on its stdin; null when the shell cannot be started. */
  runShell(shell: StatuslineShell, command: string, input: string, env: NodeJS.ProcessEnv): Promise<ShellResult | null>;
  writeFile(path: string, text: string): void;
}

/** What the run prints and exits with. */
export interface StatuslineOutput {
  stdout: Buffer;
  code: number;
}

/** The hook's rule: `PIXEL_OFFICE_DATA_DIR` reads (and so writes) the data dir's copy, else `~/.claude/statusline-state.json`. */
export function statuslineStatePath({ env, platform, homeDir }: Pick<StatuslineContext, 'env' | 'platform' | 'homeDir'>): string {
  const raw = env.PIXEL_OFFICE_DATA_DIR;
  return resolveDataPaths({ dataDir: raw ? resolve(raw) : undefined, homeDir, userDataDir: defaultUserDataDir(platform, env, homeDir) }).sources.statusline!;
}

export async function runStatusline(ctx: StatuslineContext): Promise<StatuslineOutput> {
  let input: unknown = null;
  try {
    input = JSON.parse(ctx.stdin);
  } catch {
    // Not Claude Code's JSON: nothing to record; a wrapped status line still gets the stdin as it came.
  }
  const state = statuslineState(input, ctx.now);
  if (state !== null) {
    try {
      ctx.writeFile(statuslineStatePath(ctx), `${JSON.stringify(state, null, 2)}\n`);
    } catch {
      // A locked or missing folder loses this reading; the status line still shows.
    }
  }
  const parsed = parseStatuslineArgs(ctx.args);
  if (parsed === null) return { stdout: Buffer.alloc(0), code: 2 };
  if (parsed.wrapped === null) return { stdout: Buffer.from(`${statuslineText(input)}\n`, 'utf8'), code: 0 };
  // The wrapped command gets the environment Claude Code gave, without the switch that made this exe a node.
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = ctx.env;
  const ran = await ctx.runShell(parsed.wrapped.shell, parsed.wrapped.command, ctx.stdin, env);
  // A shell that cannot start is a status line that failed: blank, as the original would be.
  return ran === null ? { stdout: Buffer.alloc(0), code: 1 } : { stdout: ran.stdout, code: ran.status };
}

/** Atomic, so the office never reads half a file: a temp file renamed over the old one. */
export function writeTextAtomicSync(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Ends `pid` and every process it started. A timeout that ended only the shell would leave the status line's own
 * program running, still holding the pipe the run waits on. A run Claude Code cancels ends this script only: what it
 * started is left to finish by itself.
 */
export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    // Bounded, so a taskkill that hangs never outlasts the run's own ceiling.
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, timeout: 1_000 });
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Gone already.
  }
}

export interface RunShellOptions {
  timeoutMs?: number;
  /** Tests watch the call; the run uses `killTree`. */
  kill?: (pid: number) => void;
}

/** Git Bash as Claude Code finds it, or PowerShell, as the wrapped status line ran before the office wrapped it. */
export function runShell(shell: StatuslineShell, command: string, input: string, env: NodeJS.ProcessEnv, { timeoutMs = WRAPPED_TIMEOUT_MS, kill = killTree }: RunShellOptions = {}): Promise<ShellResult | null> {
  const file = shell === 'bash' ? findGitBash(env, existsSync) : 'powershell.exe';
  if (file === null) return Promise.resolve(null);
  const args = shell === 'bash' ? ['-c', command] : ['-NoProfile', '-Command', command];
  return new Promise((done) => {
    const child = spawn(file, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    const end = (result: ShellResult | null) => {
      clearTimeout(timer);
      done(result);
    };
    const timer = setTimeout(() => {
      // Only a shell still running is ended: once it has exited, its PID may already be another program's.
      if (child.exitCode === null && child.signalCode === null) {
        if (child.pid !== undefined) kill(child.pid);
        return;
      }
      // The shell is done, and a program it left in the background still holds stdout: what came is the line.
      child.stdout.destroy();
      end({ stdout: Buffer.concat(chunks), status: child.exitCode ?? 1 });
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    // A status line that never reads its stdin closes it early: nothing to report.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
    child.once('error', () => end(null));
    child.once('close', (code) => end({ stdout: Buffer.concat(chunks), status: code ?? 1 }));
  });
}
