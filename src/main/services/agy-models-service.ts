/**
 * The agy models the switch menu offers (D8; since 12/8 Opus, Sonnet, Neon and Carbon at Medium and High, `menuModels`).
 * Isolated mode reads only the data dir's `agy-models.txt` and never runs agy. Default mode runs `agy models`, which spends no tokens, at most once per
 * five minutes, and keeps its last good answer on disk for when agy fails.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { DataMode } from '../../shared/data-paths.ts';
import { writeTextAtomic } from '../../shared/launcher.ts';
import { menuModels, parseAgyModels } from '../../shared/model-switch.ts';
import type { AgyModelEntry, AgyModelsSource } from '../../shared/types.ts';

/** Resolves with agy's stdout. Injectable so tests never run agy. */
export type AgyModelsRunner = () => Promise<string>;

export interface AgyModelsList {
  /** The switch menu's models (`menuModels`). */
  models: AgyModelEntry[];
  /** Every `claude-*` and `gemini-*` model agy listed, in its order: the workflow board's agy options (M8). */
  all: AgyModelEntry[];
  source: AgyModelsSource;
  /** A short note when agy's own answer was not used; null otherwise. */
  warning: string | null;
}

export interface AgyModelsService {
  load(): Promise<AgyModelsList>;
  /** The model ids of the last `load()`: the only agy models a switch may launch. */
  allowedIds(): ReadonlySet<string>;
}

const TTL_MS = 5 * 60_000;
/** A failed run is retried this soon, so one bad moment (agy not signed in yet, a slow start) does not hide agy for long. */
const RETRY_MS = 30_000;

export const runAgyModels: AgyModelsRunner = () =>
  new Promise((done, fail) => {
    execFile('agy', ['models'], { timeout: 10_000, windowsHide: true }, (error, stdout) => (error ? fail(error) : done(stdout)));
  });

/** Every model in `path`; none when the file is missing or unreadable. */
function readModels(path: string): AgyModelEntry[] {
  try {
    return parseAgyModels(readFileSync(path, 'utf8'));
  } catch {
    return [];
  }
}

const unavailable = (warning: string): AgyModelsList => ({ models: [], all: [], source: 'unavailable', warning });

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
    const models = menuModels(all);
    return models.length ? { models, all, source, warning } : unavailable('agy models unavailable');
  }

  async function ask(): Promise<AgyModelsList> {
    const all = await run().then(parseAgyModels, () => []);
    const models = menuModels(all);
    // Missing, slow or failing agy, or an answer with no menu model: the last good answer stands in.
    if (models.length === 0) return fromFile('cache', 'agy models failed; showing the last list');
    try {
      writeTextAtomic(cachePath, all.map((m) => `${m.id}\t${m.name}`).join('\n'));
    } catch {
      // Only the fallback is lost; this answer still serves.
    }
    return { models, all, source: 'live', warning: null };
  }

  async function refresh(): Promise<AgyModelsList> {
    last = await ask();
    lastAtMs = now();
    return last;
  }

  return {
    load() {
      if (mode === 'isolated') return Promise.resolve((last = fromFile('fixture', null)));
      if (now() - lastAtMs < (last.source === 'live' ? ttlMs : retryMs)) return Promise.resolve(last);
      return (running ??= refresh().finally(() => (running = undefined)));
    },
    allowedIds: () => new Set(last.models.map((m) => m.id)),
  };
}
