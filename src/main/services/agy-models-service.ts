/**
 * The agy models the switch menu and the workflow board offer (D8; since 12/9 every one agy lists).
 * Isolated mode reads only the data dir's `agy-models.txt`, as agy's answer, and never runs agy: on the first load and on
 * each rescan, so a test can change the second answer (12/10 第 9 點). Default mode runs `agy models`, which spends no
 * tokens, at most once per five minutes unless asked to rescan, and keeps its last good answer on disk for when agy fails.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { DataMode } from '../../shared/data-paths.ts';
import { writeTextAtomic } from '../../shared/launcher.ts';
import { parseAgyModels } from '../../shared/model-switch.ts';
import { exeOnPath, linkExists } from '../../shared/system-exe.ts';
import type { AgyModelEntry, AgyModelsSource } from '../../shared/types.ts';

/** Resolves with agy's stdout. Injectable so tests never run agy. */
export type AgyModelsRunner = () => Promise<string>;

export interface AgyModelsList {
  /** Every `claude-*` and `gemini-*` model agy listed, in its order: the switch menu's agy rows and the workflow board's agy options (M8). */
  all: AgyModelEntry[];
  source: AgyModelsSource;
  /** A short note when agy's own answer was not used; null otherwise. */
  warning: string | null;
}

export interface AgyModelsService {
  /**
   * `refresh` runs agy again past the five-minute cache (the menu's 「切換模型」, 12/10 第 9 點); a run under way is
   * shared. `cached` answers at once and never runs agy: the last answer, or before any the disk cache (審查 F1: the
   * list shown while the detection runs must not wait for it).
   */
  load(options?: { refresh?: boolean; cached?: boolean }): Promise<AgyModelsList>;
  /** The model ids of the last `load()`: the only agy models a switch may launch. */
  allowedIds(): ReadonlySet<string>;
}

const TTL_MS = 5 * 60_000;
/** A failed run is retried this soon, so one bad moment (agy not signed in yet, a slow start) does not hide agy for long. */
const RETRY_MS = 30_000;

/** agy by its full path on PATH, never a bare name the office's folder could answer (審查第 1 點). */
export const runAgyModels = (env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = linkExists): Promise<string> =>
  new Promise((done, fail) => {
    const agy = exeOnPath('agy', env, exists);
    if (agy === null) return fail(new Error('agy is not on PATH'));
    execFile(agy, ['models'], { timeout: 10_000, windowsHide: true }, (error, stdout) => (error ? fail(error) : done(stdout)));
  });

/** Every model in `path`; none when the file is missing or unreadable. */
function readModels(path: string): AgyModelEntry[] {
  try {
    return parseAgyModels(readFileSync(path, 'utf8'));
  } catch {
    return [];
  }
}

const unavailable = (warning: string): AgyModelsList => ({ all: [], source: 'unavailable', warning });

export function createAgyModelsService({ mode, cachePath, run = runAgyModels, ttlMs = TTL_MS, retryMs = RETRY_MS, now = Date.now }: {
  mode: DataMode;
  /** Isolated mode: the data dir's list. Default mode: the disk cache in userData. */
  cachePath: string;
  run?: AgyModelsRunner;
  /** How long agy's own answer is kept. */
  ttlMs?: number;
  /** How long a failure (the disk cache or nothing) is kept before agy is asked again. */
  retryMs?: number;
  now?: () => number;
}): AgyModelsService {
  let last: AgyModelsList = unavailable('agy models not read yet');
  let lastAtMs = -Infinity;
  let running: Promise<AgyModelsList> | undefined;

  function fromFile(source: AgyModelsSource, warning: string | null): AgyModelsList {
    const all = readModels(cachePath);
    return all.length ? { all, source, warning } : unavailable('agy models unavailable');
  }

  async function ask(): Promise<AgyModelsList> {
    const all = await run().then(parseAgyModels, () => []);
    // Missing, slow or failing agy, or an answer with no model: the last good answer stands in.
    if (all.length === 0) return fromFile('cache', 'agy models failed; showing the last list');
    try {
      writeTextAtomic(cachePath, all.map((m) => `${m.id}\t${m.name}`).join('\n'));
    } catch {
      // Only the fallback is lost; this answer still serves.
    }
    return { all, source: 'live', warning: null };
  }

  async function rescan(): Promise<AgyModelsList> {
    last = await ask();
    lastAtMs = now();
    return last;
  }

  return {
    load({ refresh = false, cached = false } = {}) {
      if (mode !== 'isolated' && cached) {
        // Before any answer the disk cache stands in, still unasked: the next plain load runs agy.
        if (lastAtMs === -Infinity && last.source === 'unavailable') last = fromFile('cache', null);
        return Promise.resolve(last);
      }
      if (mode === 'isolated') {
        if (refresh || lastAtMs === -Infinity) {
          last = fromFile('fixture', null);
          lastAtMs = now();
        }
        return Promise.resolve(last);
      }
      if (!refresh && now() - lastAtMs < (last.source === 'live' ? ttlMs : retryMs)) return Promise.resolve(last);
      return (running ??= rescan().finally(() => (running = undefined)));
    },
    allowedIds: () => new Set(last.all.map((m) => m.id)),
  };
}
