/**
 * The work of the office's command hook (plan-m2 C1), for Claude Code, agy and Codex alike: one hook payload becomes one
 * redacted line in the events.jsonl the office tails. Imports only shared logic, so the hook starts fast and never
 * loads Electron. It waits `HOOK_WAIT_MS` at the longest (12/11), and a payload it cannot read whole leaves a line in
 * drift.jsonl for `--doctor` (src/shared/drift.ts).
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { isatty } from 'node:tty';
import { AGY_CONTROLLER_ROLE, AGY_ROLE_ENV, agyPayloadToPixelEvent } from '../shared/agy-hook.ts';
import { defaultUserDataDir, resolveDataPaths } from '../shared/data-paths.ts';
import { hookDrift, openStdinDrift, stdinDrift } from '../shared/drift.ts';
import type { PixelEvent } from '../shared/formats.ts';
import { hookPayloadToPixelEvent, isPlainModelId } from '../shared/model-detector.ts';
import { recordDrift } from './drift-log.ts';

/**
 * The longest one hook run waits, counted from its start, for its stdin to end and for a locked file together. agy
 * waits for its hooks, so past this the hook gives the event up, not the agent's time. A caller that has not sent
 * the whole payload by then loses that event (it used to be waited for until the caller's own 5 s); a payload already
 * whole is kept. Measured (12/11): a 10 MB payload is read in about 6 ms.
 */
export const HOOK_WAIT_MS = 200;
/** Between two tries at a locked file. */
const LOCK_PAUSE_MS = 50;

export interface HookContext {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  homeDir: string;
  now: Date;
  /** Run as `--hook --codex` (12/10 第 6 點): the payload is Codex's. */
  codex?: boolean;
  /** The `performance.now()` past which the run waits for nothing more. Absent: `HOOK_WAIT_MS` from the call. */
  giveUpAt?: number;
  /** The stdin was read only as far as it had come when the wait ran out. */
  stdinTimedOut?: boolean;
}

/** The flag the office's Codex hook passes after `--hook` (the installed exe) or the script (a source checkout). */
export const CODEX_FLAG = '--codex';

/** The app's rule (src/main/index.ts): `PIXEL_OFFICE_DATA_DIR` when set, else Electron's default userData. */
export function hookEventsPath({ env, platform, homeDir }: HookContext): { path: string; isolated: boolean } {
  const raw = env.PIXEL_OFFICE_DATA_DIR;
  const paths = resolveDataPaths({ dataDir: raw ? resolve(raw) : undefined, homeDir, userDataDir: defaultUserDataDir(platform, env, homeDir) });
  return { path: paths.sources.events!, isolated: paths.mode === 'isolated' };
}

/**
 * The line for one parsed payload: Claude Code's snake_case one, else agy's camelCase one. The hook agy runs inherits
 * agy's environment: `CLAUDECODE=1` from Claude Code's Bash tool, and `PIXEL_OFFICE_AGY_ROLE=controller` from the
 * office's model switch (both measured on agy 1.5.27).
 */
export function hookEvent(payload: unknown, { env, homeDir, now, codex = false }: Pick<HookContext, 'env' | 'homeDir' | 'now' | 'codex'>): PixelEvent | null {
  if (codex) return codexEvent(payload, env, homeDir, now);
  const origin = { fromClaude: env.CLAUDECODE === '1', controller: env[AGY_ROLE_ENV] === AGY_CONTROLLER_ROLE };
  return hookPayloadToPixelEvent(payload, now, homeDir) ?? agyPayloadToPixelEvent(payload, now, homeDir, origin);
}

/**
 * A Codex payload is snake_case like Claude Code's, so the same fields are picked, with only Codex's `model` added.
 * A Codex that Claude Code's Bash tool started (`CLAUDECODE=1`: the board's `codex exec` seat) records nothing: that
 * Bash call already shows the work.
 */
function codexEvent(payload: unknown, env: NodeJS.ProcessEnv, homeDir: string, now: Date): PixelEvent | null {
  if (env.CLAUDECODE === '1') return null;
  const event = hookPayloadToPixelEvent(payload, now, homeDir);
  if (event === null) return null;
  const model = (payload as { model?: unknown }).model;
  return { ...event, codex: { model: typeof model === 'string' && isPlainModelId(model) ? model : null } };
}

/** Windows reports a file another process holds for a moment (the office rotating it) as one of these. */
const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES']);
const pause = new Int32Array(new SharedArrayBuffer(4));

/** What `appendLine` does with the world: the tests' way in. */
export interface AppendIo {
  write(path: string, line: string): void;
  now(): number;
  sleep(ms: number): void;
}
const realIo: AppendIo = { write: appendFileSync, now: () => performance.now(), sleep: (ms) => void Atomics.wait(pause, 0, 0, ms) };

/**
 * One write per line, so concurrent hooks append whole lines. A brief lock is tried again while the next try would
 * still start before `giveUpAt`; the first try is always made.
 */
export function appendLine(path: string, line: string, giveUpAt: number, io: AppendIo = realIo): void {
  for (;;) {
    try {
      io.write(path, line);
      return;
    } catch (error) {
      if (!LOCKED.has((error as NodeJS.ErrnoException).code ?? '') || io.now() + LOCK_PAUSE_MS > giveUpAt) throw error;
      io.sleep(LOCK_PAUSE_MS);
    }
  }
}

/**
 * Appends the event for one stdin payload and returns the line, or null when stdin is not a hook payload the office keeps.
 * Whatever the office looked for and did not find goes to drift.jsonl, event or none. Throws when events.jsonl cannot
 * be written; the entry swallows it.
 */
export function recordHook(stdin: string, ctx: HookContext): string | null {
  const codex = ctx.codex ?? false;
  const giveUpAt = ctx.giveUpAt ?? performance.now() + HOOK_WAIT_MS;
  let payload: unknown;
  try {
    payload = JSON.parse(stdin);
  } catch {
    recordDrift([stdinDrift(codex, ctx.stdinTimedOut ?? false)], ctx);
    return null;
  }
  // A whole payload from a stdin that never ended is kept, and the wait it cost its caller is still worth a line.
  const findings = [...(ctx.stdinTimedOut ? [openStdinDrift(payload, codex)] : []), ...hookDrift(payload, codex)];
  try {
    const event = hookEvent(payload, ctx);
    if (event === null) return null;
    const { path, isolated } = hookEventsPath(ctx);
    // The default folder may predate the first office launch; an isolated data dir is the caller's to create.
    if (!isolated) mkdirSync(dirname(path), { recursive: true });
    const line = `${JSON.stringify(event)}\n`;
    appendLine(path, line, giveUpAt);
    return line;
  } finally {
    recordDrift(findings, ctx);
  }
}

export interface StdinRead {
  text: string;
  /** The wait ran out before the stdin ended: `text` is what had come. */
  timedOut: boolean;
}

/**
 * The hook's stdin, waited for `waitMs` at the longest. Read as a pipe through `net.Socket`: Electron's own
 * `process.stdin` is always empty in a Windows main process, and a `fs.read` still waiting in the thread pool keeps a
 * plain node from exiting (both measured, Electron 45). A file or NUL is not a pipe and is read at once; a terminal is
 * nobody's payload and is not read.
 */
export function readStdin(waitMs: number, fd = 0): Promise<StdinRead> {
  return new Promise((done) => {
    if (isatty(fd)) return done({ text: '', timedOut: false });
    let socket: Socket;
    try {
      socket = new Socket({ fd, readable: true, writable: false });
    } catch {
      let text = '';
      try {
        text = readFileSync(fd, 'utf8');
      } catch {
        // No stdin at all.
      }
      return done({ text, timedOut: false });
    }
    const chunks: Buffer[] = [];
    let over = false;
    const end = (timedOut: boolean) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      socket.destroy();
      done({ text: Buffer.concat(chunks).toString('utf8'), timedOut });
    };
    const timer = setTimeout(() => end(true), waitMs);
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.once('end', () => end(false));
    socket.once('error', () => end(false));
  });
}

/**
 * The whole hook: reads the payload from stdin and records it; never throws or prints, so neither Claude Code, agy nor
 * Codex is disturbed. The caller exits when it resolves: a stdin left open would otherwise keep the process.
 */
export async function recordHookFromStdin(argv: readonly string[] = process.argv): Promise<void> {
  const giveUpAt = performance.now() + HOOK_WAIT_MS;
  try {
    const { text, timedOut } = await readStdin(HOOK_WAIT_MS);
    recordHook(text, { env: process.env, platform: process.platform, homeDir: homedir(), now: new Date(), codex: argv.includes(CODEX_FLAG), giveUpAt, stdinTimedOut: timedOut });
  } catch {
    // A missing data dir, a locked file, unreadable stdin: the event is lost, the agent is not disturbed.
  }
}
