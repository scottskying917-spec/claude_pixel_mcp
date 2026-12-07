/**
 * The work of Claude Code's async command hook (plan-m2 C1): one hook payload becomes one redacted line in the
 * events.jsonl the office tails. Imports only shared logic, so the hook starts fast and never loads Electron.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { defaultUserDataDir, resolveDataPaths } from '../shared/data-paths.ts';
import { hookPayloadToPixelEvent } from '../shared/model-detector.ts';

export interface HookContext {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  homeDir: string;
  now: Date;
}

/** The app's rule (src/main/index.ts): `PIXEL_OFFICE_DATA_DIR` when set, else Electron's default userData. */
export function hookEventsPath({ env, platform, homeDir }: HookContext): { path: string; isolated: boolean } {
  const raw = env.PIXEL_OFFICE_DATA_DIR;
  const paths = resolveDataPaths({ dataDir: raw ? resolve(raw) : undefined, homeDir, userDataDir: defaultUserDataDir(platform, env, homeDir) });
  return { path: paths.sources.events!, isolated: paths.mode === 'isolated' };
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
 * Appends the event for one stdin payload and returns the line, or null when stdin is not a hook payload.
 * Throws when the file cannot be written; the entry swallows it.
 */
export function recordHook(stdin: string, ctx: HookContext): string | null {
  let payload: unknown;
  try {
    payload = JSON.parse(stdin);
  } catch {
    return null;
  }
  const event = hookPayloadToPixelEvent(payload, ctx.now, ctx.homeDir);
  if (event === null) return null;
  const { path, isolated } = hookEventsPath(ctx);
  // The default folder may predate the first office launch; an isolated data dir is the caller's to create.
  if (!isolated) mkdirSync(dirname(path), { recursive: true });
  const line = `${JSON.stringify(event)}\n`;
  append(path, line);
  return line;
}

/** The whole hook: reads the payload from stdin and records it; never throws, so Claude Code is never disturbed. */
export function recordHookFromStdin(): void {
  try {
    recordHook(readFileSync(0, 'utf8'), { env: process.env, platform: process.platform, homeDir: homedir(), now: new Date() });
  } catch {
    // A missing data dir, a locked file, unreadable stdin: the event is lost, Claude Code is not disturbed.
  }
}
