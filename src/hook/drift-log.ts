/**
 * Writes the drift lines of src/shared/drift.ts (12/11). Called by the hook and the status line only when a payload
 * could not be read whole, so a healthy run never touches the file. Never throws: a line that cannot be written is lost,
 * and the agent is not disturbed.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { defaultUserDataDir, resolveDataPaths } from '../shared/data-paths.ts';
import { DRIFT_MAX_BYTES, driftKey, driftLine, oldDriftPath, parseDriftLog, recentDriftKeys, type DriftFinding } from '../shared/drift.ts';

export interface DriftContext {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  homeDir: string;
  now: Date;
}

/** The hook's rule for its events file: `PIXEL_OFFICE_DATA_DIR` when set, else the app's own folder. */
export function driftLogPath({ env, platform, homeDir }: Pick<DriftContext, 'env' | 'platform' | 'homeDir'>): { path: string; isolated: boolean } {
  const raw = env.PIXEL_OFFICE_DATA_DIR;
  const paths = resolveDataPaths({ dataDir: raw ? resolve(raw) : undefined, homeDir, userDataDir: defaultUserDataDir(platform, env, homeDir) });
  return { path: paths.driftLog, isolated: paths.mode === 'isolated' };
}

/**
 * What the file holds now, for telling a repeat: null once it is full, when it is set aside (replacing the one set aside
 * before) and starts empty. Throws when a full file cannot be set aside, so it takes no line and never grows past its
 * size. Two runs setting it aside at the same moment can replace the file just set aside with the next, shorter one:
 * a week's lines are lost then, and the next findings start it again.
 */
function heldLines(path: string, maxBytes: number): string | null {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return null;
  }
  if (size < maxBytes) return readFileSync(path, 'utf8');
  renameSync(path, oldDriftPath(path));
  return null;
}

/**
 * Appends one line per finding, but none for a finding the file already holds from the last hour
 * (`DRIFT_REPEAT_MS`). Returns the lines written, none when the file could not take them.
 */
export function recordDrift(findings: readonly DriftFinding[], ctx: DriftContext, maxBytes = DRIFT_MAX_BYTES): string[] {
  if (findings.length === 0) return [];
  try {
    const { path, isolated } = driftLogPath(ctx);
    // As for events.jsonl: the default folder may predate the first office launch; an isolated data dir is the caller's.
    if (!isolated) mkdirSync(dirname(path), { recursive: true });
    const held = heldLines(path, maxBytes);
    const seen = held === null ? new Set<string>() : recentDriftKeys(parseDriftLog(held), ctx.now);
    const lines: string[] = [];
    for (const finding of findings) {
      const key = driftKey(finding);
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(driftLine(finding, ctx.now));
    }
    if (lines.length > 0) appendFileSync(path, lines.join(''));
    return lines;
  } catch {
    return [];
  }
}
