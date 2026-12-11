/**
 * Owns the office's rooms in the main process (12/10 第 11 點), one office machine per project: watches every data
 * source, feeds it through the shared pure logic, and hands the current room's snapshot to `onSnapshot` (the IPC push).
 * Every room's machine gets the same account quotas; its own STATE.md decides its Grok. No Electron import, so tests
 * drive it with temp dirs.
 */
import { statSync } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { expandHome, type DataPaths } from '../../shared/data-paths.ts';
import { parseAgyUsage, parseStatusline } from '../../shared/formats.ts';
import { normalizeAllQuotas, type QuotaInputs } from '../../shared/quota-normalizer.ts';
import { folderName } from '../../shared/redact.ts';
import { addRoom, applyRoomEvent, buildRoomsSnapshot, createRooms, officeSeq, roomLabel, switchRoom, takeCalls, tidyRooms, unpinRoom, type ProjectOf, type Room } from '../../shared/rooms.ts';
import { completeBackgroundJob, drainCalls, releaseStaleWait, setController as applyController, setQuotas, tickTimeouts, type OfficeMachine } from '../../shared/state-machine.ts';
import type { ClaudeLaunch, ControllerId, OfficeSnapshot, RoomCall } from '../../shared/types.ts';
import type { WorkflowQuotaInputs } from '../../shared/workflow.ts';
import { AGY_POLL_MS, pollAgy, runAgyUsage, type AgyRunner } from '../watchers/agy-poller.ts';
import { createEventsTailer, type TailerOptions } from '../watchers/events-tailer.ts';
import { readTextOrNull, watchFile, withRetry, type WatchOptions } from '../watchers/file-watcher.ts';
import { readCodexUsage } from './codex-usage-reader.ts';
import { createProjectQuotas } from './project-quotas.ts';

/**
 * How often Codex's session logs are read for its quota (第 4 點 L7): files only, never Codex itself. A file that has
 * not changed is not read again, so a short poll costs a few stats (12/10 第 6 點 C2).
 */
export const CODEX_POLL_MS = 15_000;

export interface OfficeStoreOptions {
  paths: DataPaths;
  /** Expands the `~` in background output paths. */
  homeDir: string;
  /**
   * The room the office opens on: its project folder, pinned. Undefined: the first pinned room, else a room with no
   * project. Only folder names ever leave main (M4 D7).
   */
  projectDir?: string;
  /** The rooms kept from the last run (`launcher.json`), in tab order. */
  pinned?: readonly string[];
  onSnapshot(snapshot: OfficeSnapshot): void;
  /** Creatures coming to find the player (the notifier), raised after the first load only: a replay never calls. */
  onCalls?(calls: RoomCall[]): void;
  onError?(error: unknown): void;
  /**
   * Who took over the work in a room's project (`controller.json`), and how Claude Code last started from the menu
   * there; Claude Code by default. Its key and name are null for the room with no project.
   */
  controllerOf?(project: ProjectOf): { controller: ControllerId; claude: ClaudeLaunch | null };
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
   * Switches who has taken over the work in the current room, with how Claude Code last started from the menu: Opus's
   * quota and the controller's look move with it, and a snapshot is pushed.
   */
  setController(controller: ControllerId, claude: ClaudeLaunch | null): void;
  /** The quota sources as last read, with the current room's own STATE.md lines: what the workflow board reads (M8). */
  quotaInputs(): WorkflowQuotaInputs;
  /** The current room: its id, its project's name, key and shown name (`roomLabel`), and its folder when known (main only). */
  currentRoom(): ProjectOf & { id: number; label: string | null; dir: string | null; pinned: boolean };
  /** The name and colour of `dir`'s room, when one is open (12/10 分頁): what a terminal opened for it shows on its tab. */
  roomTab(dir: string): { label: string; color: string } | null;
  /** The pinned rooms' folders, in tab order: what `launcher.json` keeps. */
  pinnedDirs(): string[];
  /** Makes room `id` current. Returns the calls that waited there for the player; null when there is no such room. */
  switchRoom(id: number): RoomCall[] | null;
  /**
   * The room of the project in `dir` becomes current, pinned: a new one when no room has its name (`created`), else the
   * room of that name, pinned in `dir` if it was not. Returns the calls that waited there, as `switchRoom` does; null
   * for a folder with no name to show.
   */
  addRoom(dir: string): { created: boolean; calls: RoomCall[] } | null;
  /** The tab's 「✕」 (`unpinRoom`). Returns whether the room was unpinned. */
  unpinRoom(id: number): boolean;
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

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** One key for every spelling of a folder: resolved, and on Windows without regard to case. A room's key (優化第 4 點). */
export const folderKey = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));

/** Whether `child` is `parent` or lies under it; Windows paths compare without regard to case. */
function isWithin(parent: string, child: string): boolean {
  const rel = relative(folderKey(parent), folderKey(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function startOfficeStore({
  paths,
  homeDir,
  projectDir,
  onSnapshot,
  onCalls = () => {},
  onError = () => {},
  pinned = [],
  controllerOf = () => ({ controller: 'claude', claude: null }),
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
  // Each room's STATE.md feeds its Grok's quota; isolated mode reads none outside the data dir (M4 D7).
  const projects = createProjectQuotas({ confineTo: paths.mode === 'isolated' ? paths.dataDir : null });
  /** The account quotas, as last read: the same for every room. */
  const inputs: Omit<QuotaInputs, 'stateQuota'> = { statusline: null, agyUsage: null, codexUsage: null };
  const inputsOf = (key: string | null): QuotaInputs => ({ ...inputs, stateQuota: projects.linesOf(key) });
  /** A folder as a room: its name, when it has one to show. */
  const named = (dir: string) => {
    const name = folderName(dir, homeDir);
    return name === null ? [] : [{ name, dir }];
  };
  const rooms = createRooms({
    start: projectDir === undefined ? null : (named(projectDir)[0] ?? null),
    pinned: pinned.flatMap(named),
    prepare,
    keyOf: folderKey,
    parentName: (path) => folderName(dirname(path), homeDir),
    // An isolated run never looks at a folder outside the data dir that only an event named (M4 D7).
    folderName(cwd) {
      const outside = paths.mode === 'isolated' && !(paths.dataDir && isWithin(paths.dataDir, cwd));
      return outside || !isFolder(cwd) ? null : folderName(cwd, homeDir);
    },
  });
  // The room the office opens on reads data-paths' STATE.md when there is one (the data dir's own in isolated mode);
  // every other pinned room, and that one without it, its folder's.
  for (const room of rooms.list) {
    if (room === rooms.current && sources.state !== null) projects.keep(room.key, sources.state);
    else if (room.pinned) keepState(room);
  }
  const eventsPath = sources.events!;
  const tailer = createEventsTailer({ path: eventsPath, prevPath: join(dirname(eventsPath), 'events.prev.jsonl'), ...tailerOptions });
  let closed = false;
  let loaded = false;

  const snapshot = () => buildRoomsSnapshot(rooms, Date.now());

  /**
   * Machine `m` as the room of `project` (a new room, or the room with no name taking one): its saved controller and
   * quotas in place at once. What that raises (Opus running out) is not news; calls raised before stay.
   */
  function prepare(m: OfficeMachine, project: ProjectOf): void {
    const raised = drainCalls(m);
    const saved = controllerOf(project);
    applyController(m, saved.controller, inputsOf(project.key), Date.now(), saved.claude);
    drainCalls(m);
    m.calls.push(...raised);
  }
  const machines = () => rooms.list.map((r) => r.machine);

  /** A pinned room's STATE.md is read for as long as the office runs. */
  function keepState(room: Room): void {
    if (room.dir !== null) projects.keep(room.key, join(room.dir, '.ai', 'STATE.md'));
  }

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
    const calls = takeCalls(rooms, loaded && !closed);
    if (calls.length > 0) onCalls(calls);
  }
  function changed(): void {
    handCalls();
    if (closed || !loaded || officeSeq(rooms) === pushedSeq) return;
    schedulePush();
  }

  // ---- Sources ----
  const setAllQuotas = () => {
    const nowMs = Date.now();
    for (const { key, machine } of rooms.list) setQuotas(machine, normalizeAllQuotas(inputsOf(key), nowMs, machine.controller), nowMs);
  };
  /** Sets the quotas only where they differ: staleness and Grok's reset move with the clock, not only with the files. */
  const updateQuotas = () => {
    const nowMs = Date.now();
    for (const { key, machine } of rooms.list) {
      const quotas = normalizeAllQuotas(inputsOf(key), nowMs, machine.controller);
      if (JSON.stringify(quotas) !== JSON.stringify(machine.quotas)) setQuotas(machine, quotas, nowMs);
    }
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

  /** Re-reads the STATE.md files that changed, one run at a time, then each room's Grok. */
  let projectsRead = Promise.resolve();
  const readProjects = () =>
    (projectsRead = projectsRead.then(async () => {
      await projects.refresh(Date.now());
      updateQuotas();
    }).catch(onError)); // the chain must outlive a failed run

  async function readEvents(): Promise<void> {
    try {
      for (const read of await tailer.read()) {
        // A folder name only, masked like any shown text, whatever the line says (M4 D7).
        const event = { ...read, project: read.project ? folderName(read.project, homeDir) : null };
        const nameless = rooms.current.name === null;
        const room = applyRoomEvent(rooms, event);
        // The room with no project took this one: so do the files it reads, and its controller is the project's.
        if (nameless && room.key !== null && room === rooms.current) {
          projects.rename(null, room.key);
          prepare(room.machine, room);
        }
        if (event.cwd !== null) projects.touch(event.cwd, folderKey(event.cwd), Date.parse(event.ts));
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
    for (const m of machines()) {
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
  }

  /** Ends what timed out in every room, then lets go of the calls no longer due and the rooms gone quiet. */
  function tickRooms(nowMs: number): void {
    for (const m of machines()) tickTimeouts(m, nowMs);
    tidyRooms(rooms, nowMs);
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
    // wait from the tool that is no longer in control, as switching to the saved controller would have ended it. The
    // rooms that only the replay opened and that are quiet by now close with it.
    const nowMs = Date.now();
    for (const m of machines()) tickTimeouts(m, nowMs);
    for (const m of machines()) releaseStaleWait(m);
    setAllQuotas();
    takeCalls(rooms, false); // the replay's calls: reopening the office never notifies
    tidyRooms(rooms, nowMs);
    loaded = true;
    return snapshot();
  })();

  let ticking = false;
  const tick = setInterval(async () => {
    if (!loaded || ticking || closed) return;
    ticking = true;
    try {
      await finishQuietOutputs();
      tickRooms(Date.now());
      // Polls the projects' STATE.md files too, and lets go of the idle ones.
      await readProjects();
      handCalls();
      if (officeSeq(rooms) !== pushedSeq) changed();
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
      const { key, machine } = rooms.current;
      applyController(machine, next, inputsOf(key), Date.now(), nextClaude);
      changed();
    },
    quotaInputs: () => ({ ...inputs, roomQuota: projects.linesOf(rooms.current.key) }),
    currentRoom: () => {
      const { id, name, key, dir, pinned } = rooms.current;
      return { id, name, key, label: roomLabel(rooms, rooms.current), dir, pinned };
    },
    roomTab(dir) {
      const key = rooms.keyOf(dir);
      const room = rooms.list.find((r) => r.key === key);
      const label = room === undefined ? null : roomLabel(rooms, room);
      return room === undefined || room.color === null || label === null ? null : { label, color: room.color };
    },
    pinnedDirs: () => rooms.list.flatMap((r) => (r.pinned && r.dir !== null ? [r.dir] : [])),
    switchRoom(id) {
      const calls = switchRoom(rooms, id);
      changed();
      return calls;
    },
    addRoom(dir) {
      const [folder] = named(dir);
      if (!folder) return null;
      const { room, created } = addRoom(rooms, folder.name, dir);
      keepState(room);
      void readProjects().then(changed);
      const calls = switchRoom(rooms, room.id)!;
      changed();
      return { created, calls };
    },
    unpinRoom(id) {
      const unpinned = unpinRoom(rooms, id);
      changed();
      return unpinned;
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
