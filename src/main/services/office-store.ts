/**
 * Owns the office machine in the main process: watches every data source, feeds it through the shared pure
 * logic, and hands snapshots to `onSnapshot` (the IPC push). No Electron import, so tests drive it with temp dirs.
 */
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { expandHome, type DataPaths } from '../../shared/data-paths.ts';
import { parseAgyUsage, parseStateQuota, parseStatusline } from '../../shared/formats.ts';
import { normalizeAllQuotas, type QuotaInputs } from '../../shared/quota-normalizer.ts';
import {
  applyPixelEvent,
  buildOfficeSnapshot,
  completeBackgroundJob,
  createOfficeMachine,
  drainCalls,
  setController as applyController,
  setQuotas,
  tickTimeouts,
} from '../../shared/state-machine.ts';
import type { ControllerId, FindMeCall, OfficeSnapshot } from '../../shared/types.ts';
import { AGY_POLL_MS, pollAgy, runAgyUsage, type AgyRunner } from '../watchers/agy-poller.ts';
import { createEventsTailer, type TailerOptions } from '../watchers/events-tailer.ts';
import { readTextOrNull, watchFile, withRetry, type WatchOptions } from '../watchers/file-watcher.ts';

export interface OfficeStoreOptions {
  paths: DataPaths;
  /** Expands the `~` in background output paths. */
  homeDir: string;
  onSnapshot(snapshot: OfficeSnapshot): void;
  /** Creatures coming to find the player (the notifier), raised after the first load only: a replay never calls. */
  onCalls?(calls: FindMeCall[]): void;
  onError?(error: unknown): void;
  /** Who has taken over the work at startup (`controller.json`); Claude Code by default. */
  controller?: ControllerId;
  /** Default mode only; isolated mode never runs agy. */
  runAgy?: AgyRunner;
  tickMs?: number;
  /** At most one push per this many ms (10 Hz). */
  minPushMs?: number;
  agyPollMs?: number;
  /** A background job's output is complete once non-empty and unchanged this long. */
  outputQuietMs?: number;
  watch?: WatchOptions;
  tailer?: Pick<TailerOptions, 'rotateBytes' | 'rotateLines' | 'keepLines' | 'settleMs'>;
}

export interface OfficeStore {
  /** The first snapshot, once events have been replayed and quotas read: its `seq` is above 0. */
  initialLoad(): Promise<OfficeSnapshot>;
  snapshot(): OfficeSnapshot;
  /** Switches who has taken over the work: Opus's quota moves with it, and a snapshot is pushed. */
  setController(controller: ControllerId): void;
  /** Lines in events.jsonl skipped because they did not parse. */
  readonly unparsableEvents: number;
  /** Stops every timer, watcher and poll. */
  close(): void;
}

/** Parses `path`; null when there is no path, no file, or the file does not parse. */
async function readSource<T>(path: string | null, parse: (text: string) => T): Promise<{ value: T; mtimeMs: number } | null> {
  if (path === null) return null;
  try {
    const file = await readTextOrNull(path);
    return file && { value: parse(file.text), mtimeMs: file.mtimeMs };
  } catch {
    return null;
  }
}

/** Temp file, then rename: the watcher never reads half a file. A reader's lock is retried; no temp file is left. */
async function writeAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temp, text);
    await withRetry(() => rename(temp, path));
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Whether `child` is `parent` or lies under it; Windows paths compare without regard to case. */
function isWithin(parent: string, child: string): boolean {
  const fold = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  const rel = relative(fold(parent), fold(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function startOfficeStore({
  paths,
  homeDir,
  onSnapshot,
  onCalls = () => {},
  onError = () => {},
  controller = 'claude',
  runAgy = runAgyUsage,
  tickMs = 1000,
  minPushMs = 100,
  agyPollMs = AGY_POLL_MS,
  outputQuietMs = 2000,
  watch,
  tailer: tailerOptions,
}: OfficeStoreOptions): OfficeStore {
  const { sources } = paths;
  const m = createOfficeMachine();
  const inputs: QuotaInputs = { statusline: null, agyUsage: null, stateQuota: null };
  applyController(m, controller, inputs, Date.now());
  const eventsPath = sources.events!;
  const tailer = createEventsTailer({ path: eventsPath, prevPath: join(dirname(eventsPath), 'events.prev.jsonl'), ...tailerOptions });
  let closed = false;
  let loaded = false;

  const snapshot = () => buildOfficeSnapshot(m, Date.now());

  // ---- Pushes: on change, at most every minPushMs ----
  let pushedSeq = 0;
  let lastPushMs = 0;
  let pushTimer: NodeJS.Timeout | undefined;
  function push(): void {
    pushTimer = undefined;
    if (closed) return;
    lastPushMs = Date.now();
    const s = snapshot();
    pushedSeq = s.seq;
    onSnapshot(s);
  }
  /** No timer once closed: a tick still awaiting its output checks can finish after `close()`. */
  function schedulePush(): void {
    if (closed) return;
    pushTimer ??= setTimeout(push, Math.max(0, lastPushMs + minPushMs - Date.now()));
  }
  /** Hands the calls raised since the last time to `onCalls`; until the first load ends, they are dropped. */
  function handCalls(): void {
    const calls = drainCalls(m);
    if (loaded && !closed && calls.length > 0) onCalls(calls);
  }
  function changed(): void {
    handCalls();
    if (closed || !loaded || m.seq === pushedSeq) return;
    schedulePush();
  }

  // ---- Sources ----
  const setAllQuotas = () => {
    const nowMs = Date.now();
    setQuotas(m, normalizeAllQuotas(inputs, nowMs, m.controller), nowMs);
  };
  const loaders = {
    async statusline() {
      inputs.statusline = (await readSource(sources.statusline, parseStatusline))?.value ?? null;
    },
    /** The file's mtime is when agy reported it: the poll time in default mode, the writer's in isolated mode. */
    async agyUsage() {
      const usage = await readSource(sources.agyUsage, parseAgyUsage);
      inputs.agyUsage = usage && { data: usage.value, fetchedAtMs: usage.mtimeMs };
    },
    async state() {
      inputs.stateQuota = (await readSource(sources.state, parseStateQuota))?.value ?? null;
    },
  };

  async function readEvents(): Promise<void> {
    try {
      for (const event of await tailer.read()) applyPixelEvent(m, event);
    } catch (error) {
      onError(error); // a locked or vanished file: the next change reads again from the same offset
    }
  }

  /** Where a job writes its output; in isolated mode only a file inside the data dir, so a test never probes the real home. */
  function outputFile(outputPath: string): string | null {
    const file = expandHome(outputPath, homeDir);
    return paths.mode === 'isolated' && !(paths.dataDir && isWithin(paths.dataDir, file)) ? null : file;
  }

  /** agy -p and grok -p print once, at the end: a non-empty output that stopped changing means the job is done. */
  async function finishQuietOutputs(): Promise<void> {
    for (const job of [...m.backgroundJobs.values()]) {
      const file = job.outputPath === null ? null : outputFile(job.outputPath);
      if (file === null) continue;
      try {
        const s = await stat(file);
        const now = Date.now();
        if (s.size > 0 && now - s.mtimeMs >= outputQuietMs) completeBackgroundJob(m, job.taskId, 'done', now);
      } catch {
        // Not written yet, or gone: Stop's background_tasks or the timeout ends the job.
      }
    }
  }

  // ---- Lifecycle ----
  const closers: (() => void)[] = [];
  const watchSource = (path: string | null, reload: () => Promise<void>) => {
    if (path !== null) closers.push(watchFile(path, () => void reload().then(changed), watch).close);
  };
  const reloadQuota = (load: () => Promise<void>) => async () => {
    await load();
    setAllQuotas();
  };
  watchSource(sources.statusline, reloadQuota(loaders.statusline));
  watchSource(sources.agyUsage, reloadQuota(loaders.agyUsage));
  watchSource(sources.state, reloadQuota(loaders.state));
  watchSource(eventsPath, readEvents);

  if (paths.mode === 'default') {
    const agyFile = sources.agyUsage!;
    // The poll writes agy's answer to the cached file; the watcher above reads it like any other source.
    const poller = pollAgy(runAgy, agyPollMs, async (stdout) => {
      parseAgyUsage(stdout);
      await writeAtomic(agyFile, stdout);
    });
    closers.push(poller.close);
  }

  const first = (async () => {
    await Promise.all([loaders.statusline(), loaders.agyUsage(), loaders.state()]);
    await readEvents();
    // Replayed work whose deadline passed while the office was closed ends now, not on the first tick.
    tickTimeouts(m, Date.now());
    setAllQuotas();
    drainCalls(m); // the replay's calls: reopening the office never notifies
    loaded = true;
    return snapshot();
  })();

  let ticking = false;
  const tick = setInterval(async () => {
    if (!loaded || ticking || closed) return;
    ticking = true;
    try {
      await finishQuietOutputs();
      tickTimeouts(m, Date.now());
      // Staleness and Grok's reset depend on the clock, not only on file changes.
      const nowMs = Date.now();
      const quotas = normalizeAllQuotas(inputs, nowMs, m.controller);
      if (JSON.stringify(quotas) !== JSON.stringify(m.quotas)) setQuotas(m, quotas, nowMs);
      handCalls();
      if (m.seq !== pushedSeq) changed();
      // A visible countdown moves every second even when nothing else does.
      else if (snapshot().creatures.some((c) => c.countdownSec !== null)) schedulePush();
    } finally {
      ticking = false;
    }
  }, tickMs);
  closers.push(() => clearInterval(tick));

  return {
    initialLoad: () => first,
    snapshot,
    setController(next) {
      applyController(m, next, inputs, Date.now());
      changed();
    },
    get unparsableEvents() {
      return tailer.unparsable;
    },
    close() {
      closed = true;
      clearTimeout(pushTimer);
      for (const close of closers) close();
    },
  };
}
