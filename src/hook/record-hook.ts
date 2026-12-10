/**
 * The work of the office's command hook (plan-m2 C1), for Claude Code, agy and Codex alike: one hook payload becomes one
 * redacted line in the events.jsonl the office tails. Imports only shared logic, so the hook starts fast and never
 * loads Electron.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { AGY_CONTROLLER_ROLE, AGY_ROLE_ENV, agyPayloadToPixelEvent } from '../shared/agy-hook.ts';
import { defaultUserDataDir, resolveDataPaths } from '../shared/data-paths.ts';
import type { PixelEvent } from '../shared/formats.ts';
import { hookPayloadToPixelEvent, isPlainModelId } from '../shared/model-detector.ts';

export interface HookContext {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  homeDir: string;
  now: Date;
  /** Run as `--hook --codex` (12/10 第 6 點): the payload is Codex's. */
  codex?: boolean;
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

/** One write per line, so concurrent hooks append whole lines; a brief lock is retried. */
function append(path: string, line: string, attempts = 4): void {
  for (let attempt = 1; ; attempt++) {
    try {
      appendFileSync(path, line);
      return;
    } catch (error) {
      if (attempt >= attempts || !LOCKED.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      Atomics.wait(pause, 0, 0, 50);
    }
  }
}

/**
 * Appends the event for one stdin payload and returns the line, or null when stdin is not a hook payload the office keeps.
 * Throws when the file cannot be written; the entry swallows it.
 */
export function recordHook(stdin: string, ctx: HookContext): string | null {
  let payload: unknown;
  try {
    payload = JSON.parse(stdin);
  } catch {
    return null;
  }
  const event = hookEvent(payload, ctx);
  if (event === null) return null;
  const { path, isolated } = hookEventsPath(ctx);
  // The default folder may predate the first office launch; an isolated data dir is the caller's to create.
  if (!isolated) mkdirSync(dirname(path), { recursive: true });
  const line = `${JSON.stringify(event)}\n`;
  append(path, line);
  return line;
}

/** The whole hook: reads the payload from stdin and records it; never throws or prints, so neither Claude Code, agy nor Codex is disturbed. */
export function recordHookFromStdin(argv: readonly string[] = process.argv): void {
  try {
    recordHook(readFileSync(0, 'utf8'), { env: process.env, platform: process.platform, homeDir: homedir(), now: new Date(), codex: argv.includes(CODEX_FLAG) });
  } catch {
    // A missing data dir, a locked file, unreadable stdin: the event is lost, the agent is not disturbed.
  }
}
