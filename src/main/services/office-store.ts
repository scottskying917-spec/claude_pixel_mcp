/**
 * Owns the office machine in the main process: watches every data source, feeds it through the shared pure
 * logic, and hands snapshots to `onSnapshot` (the IPC push). No Electron import, so tests drive it with temp dirs.
 */
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { expandHome, type DataPaths } from '../../shared/data-paths.ts';
import { parseAgyUsage, parseStatusline } from '../../shared/formats.ts';
import { normalizeAllQuotas, type QuotaInputs } from '../../shared/quota-normalizer.ts';
import { folderName } from '../../shared/redact.ts';
import {
  applyPixelEvent,
  buildOfficeSnapshot,
  completeBackgroundJob,
  createOfficeMachine,
  drainCalls,
  releaseStaleWait,
  setController as applyController,
  setGrokOutProjects,
  setQuotas,
  tickTimeouts,
} from '../../shared/state-machine.ts';
import type { ClaudeLaunch, ControllerId, FindMeCall, OfficeSnapshot } from '../../shared/types.ts';
import type { WorkflowQuotaInputs } from '../../shared/workflow.ts';
import { AGY_POLL_MS, pollAgy, runAgyUsage, type AgyRunner } from '../watchers/agy-poller.ts';
import { createEventsTailer, type TailerOptions } from '../watchers/events-tailer.ts';
import { readTextOrNull, watchFile, withRetry, type WatchOptions } from '../watchers/file-watcher.ts';
import { readCodexUsage } from './codex-usage-reader.ts';
import { createProjectQuotas } from './project-quotas.ts';

/** How often Codex's session logs are read for its quota (第 4 點 L7): files only, never Codex itself. */
export const CODEX_POLL_MS = 60_000;

export interface OfficeStoreOptions {
  paths: DataPaths;
  /** Expands the `~` in background output paths. */
  homeDir: string;
  /** The project the office was opened for: listed first, and its name only ever leaves main (M4 D7). */
  projectDir?: string;
  onSnapshot(snapshot: OfficeSnapshot): void;
  /** Creatures coming to find the player (the notifier), raised after the first load only: a replay never calls. */
  onCalls?(calls: FindMeCall[]): void;
  onError?(error: unknown): void;
  /** Who has taken over the work at startup (`controller.json`); Claude Code by default. */
  controller?: ControllerId;
  /** How Claude Code last started from the menu (`controller.json`): the controller's look under Claude Code. */
  claude?: ClaudeLaunch | null;
  /** Default mode only; isolated mode never runs agy. */
  runAgy?: AgyRunner;
  tickMs?: number;
  /** At most one push per this many ms (10 Hz). */
  minPushMs?: number;
  agyPollMs?: number;
  codexPollMs?: number;
  /** A background job's output is complete once non-empty and unchanged this long. */
  outputQuietMs?: number;
  watch?: WatchOptions;
  tailer?: Pick<TailerOptions, 'rotateBytes' | 'rotateLines' | 'keepLines' | 'settleMs'>;
}

export interface OfficeStore {
  /** The first snapshot, once events have been replayed and quotas read: its `seq` is above 0. */
  initialLoad(): Promise<OfficeSnapshot>;
  snapshot(): OfficeSnapshot;
  /**
   * Switches who has taken over the work, with how Claude Code last started from the menu: Opus's quota and the
   * controller's look move with it, and a snapshot is pushed.
   */
  setController(controller: ControllerId, claude: ClaudeLaunch | null): void;
  /** The quota sources as last read, with the bound project's own STATE.md lines: what the workflow board reads (M8). */
  quotaInputs(): WorkflowQuotaInputs;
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
  projectDir,
  onSnapshot,
  onCalls = () => {},
  onError = () => {},
  controller = 'claude',
  claude = null,
  runAgy = runAgyUsage,
  tickMs = 1000,
  minPushMs = 100,
  agyPollMs = AGY_POLL_MS,
  codexPollMs = CODEX_POLL_MS,
  outputQuietMs = 2000,
  watch,
  tailer: tailerOptions,
}: OfficeStoreOptions): OfficeStore {
  const { sources } = paths;
  const boundProject = projectDir === undefined ? null : folderName(projectDir, homeDir);
  const m = createOfficeMachine({ boundProject });
  // Every project's STATE.md feeds Grok's quota; isolated mode reads none outside the data dir (M4 D7).
  const projects = createProjectQuotas({ homeDir, bound: { name: boundProject, file: sources.state }, confineTo: paths.mode === 'isolated' ? paths.dataDir : null });
  const inputs: QuotaInputs = { statusline: null, agyUsage: null, stateQuota: null, codexUsage: null };
  applyController(m, controller, inputs, Date.now(), claude);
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
  /** Sets the quotas only when they differ: staleness and Grok's reset move with the clock, not only with the files. */
  const updateQuotas = () => {
    const nowMs = Date.now();
    const quotas = normalizeAllQuotas(inputs, nowMs, m.controller);
    if (JSON.stringify(quotas) !== JSON.stringify(m.quotas)) setQuotas(m, quotas, nowMs);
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
    async codexUsage() {
      inputs.codexUsage = await readCodexUsage(paths.codexSessionsDir).catch(() => null);
    },
  };

  /** Re-reads the STATE.md files that changed, one run at a time, then Grok's quota and each project's mark. */
  let projectsRead = Promise.resolve();
  const readProjects = () =>
    (projectsRead = projectsRead.then(async () => {
      await projects.refresh(Date.now());
      inputs.stateQuota = projects.merged();
      updateQuotas();
      setGrokOutProjects(m, projects.grokOut(Date.now()));
    }).catch(onError)); // the chain must outlive a failed run

  async function readEvents(): Promise<void> {
    try {
      for (const read of await tailer.read()) {
        // A folder name only, masked like any shown text, whatever the line says (M4 D7).
        const event = { ...read, project: read.project ? folderName(read.project, homeDir) : null };
        applyPixelEvent(m, event);
        if (event.cwd !== null) projects.touch(event.cwd, event.project, Date.parse(event.ts));
      }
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
  watchSource(sources.state, readProjects);
  watchSource(eventsPath, async () => {
    await readEvents();
    await readProjects();
  });

  const codexPoll = setInterval(() => void reloadQuota(loaders.codexUsage)().then(changed), codexPollMs);
  closers.push(() => clearInterval(codexPoll));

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
    await Promise.all([loaders.statusline(), loaders.agyUsage(), loaders.codexUsage()]);
    await readEvents();
    await readProjects();
    // Replayed work whose deadline passed while the office was closed ends now, not on the first tick, and so does a
    // wait from the tool that is no longer in control, as switching to the saved controller would have ended it.
    tickTimeouts(m, Date.now());
    releaseStaleWait(m);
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
      // Polls the projects' STATE.md files too, and lets go of the idle ones.
      await readProjects();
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
    setController(next, nextClaude) {
      applyController(m, next, inputs, Date.now(), nextClaude);
      changed();
    },
    quotaInputs: () => ({ statusline: inputs.statusline, agyUsage: inputs.agyUsage, codexUsage: inputs.codexUsage, boundQuota: projects.boundLines() }),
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
