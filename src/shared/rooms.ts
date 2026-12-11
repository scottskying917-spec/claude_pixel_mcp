/**
 * The office's rooms (12/10 第 11 點): one per project, each with its own office machine, so two projects' work never
 * lands on the same desks. Pure data: the office store does the reading, the timers and the pushes.
 *
 * A session stays in the room its first event went to, whatever folder it works in later (a `cd`, a worktree
 * subagent). A session not seen before goes to the room of the folder it works in; one that names no project, to the
 * current room. A room is its project folder (優化第 4 點): two folders of one name are two rooms, and their tabs add
 * the folder each is in. An office opened with no project starts in a room with no name, which takes the first project
 * whose work shows up there. A room stays while it is pinned or current, or has work, a session or a call waiting for the
 * player; a quiet one closes ROOM_GRACE_MS after its last event, so one Stop never makes a tab blink away.
 */
import type { PixelEvent } from './formats.ts';
import { applyPixelEvent, buildOfficeSnapshot, createOfficeMachine, drainCalls, dropHeldStops, type OfficeMachine } from './state-machine.ts';
import type { OfficeSnapshot, RoomCall, RoomSnapshot } from './types.ts';

/** Rooms kept as tabs while idle, at most (`launcher.json`). */
export const MAX_PINNED_ROOMS = 8;
/** How long a quiet room nobody pinned stays after its last event. */
export const ROOM_GRACE_MS = 5 * 60_000;
/** Calls a room keeps for the player's visit, newest kept. */
export const PENDING_CALLS_KEPT = 20;

export interface Room {
  readonly id: number;
  /** The project's folder name; null for the room of an office opened with no project. */
  name: string | null;
  /** The project folder as `keyOf` folds it, which tells rooms apart; null with `name`. */
  key: string | null;
  /** The name of the folder the project folder is in: shown beside `name` while another room has that name too. */
  parent: string | null;
  /** Its tab's colour, which its terminals' tabs share (12/10 分頁顏色): one of ROOM_COLORS; null with `name`. */
  color: string | null;
  machine: OfficeMachine;
  pinned: boolean;
  /** Its folder when the office may use it: the one pinned, else an event's cwd that is this folder. Never leaves main. */
  dir: string | null;
  /** Calls raised while it was not current, oldest first: the creatures walk over once the player comes. */
  pending: RoomCall[];
  /**
   * The creatures, by instance id, that were waiting on the player when the player last left: the player has seen
   * them, so they mark no tab. One drops out once it stops waiting, and its next wait marks the tab again.
   */
  seen: Set<string>;
  /** The newest event's own time; 0 before any. */
  lastEventMs: number;
}

export interface RoomsOptions {
  /** Sets machine `m` up as the room of `project`: its controller and quotas in place, nothing they raise kept. */
  prepare(m: OfficeMachine, project: ProjectOf): void;
  /** The name folder `cwd` shows as; null when it is no folder, or one the office may not use. */
  folderName(cwd: string): string | null;
  /** A folder's key: the same for every spelling of one folder (the case on Windows, a trailing separator). */
  keyOf(path: string): string;
  /** The name shown for the folder `path` is in; null when nothing visible is left. */
  parentName(path: string): string | null;
}

/** What tells a room's project apart: its key and its name, both null for the room with no project. */
export type ProjectOf = Pick<Room, 'key' | 'name'>;

export interface Rooms extends RoomsOptions {
  /** In tab order: the pinned ones as saved, then each other as it showed up. */
  list: Room[];
  current: Room;
  /** The room each live session went to first, by session id; forgotten once the session ends or the room closes. */
  sessions: Map<string, Room>;
  nextId: number;
  /** The seq of every closed room's machine, so the office's seq never goes down. */
  closedSeq: number;
  /** Grows when the list, a name, a pin, a pending call or the current room changes. */
  changes: number;
}

/** A project folder, `path`, and its name; `dir` is `path` when the office may use the folder. */
interface Project {
  name: string;
  path: string;
  dir: string | null;
}

type RoomMaker = Pick<Rooms, 'prepare' | 'nextId' | 'keyOf' | 'parentName'>;

/**
 * The tabs' colours (12/10 分頁顏色): a room's on its tab in the office and on the tab of each terminal the office
 * opens for it, so a project is told apart at a glance. Mid tones: readable on the office's dark tabs, and Windows
 * Terminal picks its tab text to suit.
 */
export const ROOM_COLORS: readonly string[] = ['#e05d5d', '#e8913a', '#d4b83c', '#6cbf4f', '#2fb5a3', '#3f9fdc', '#6f7fe0', '#a368d8', '#d65fa8', '#8f9a3e'];

/** The colour a project folder starts from: its key hashed (FNV-1a), so a folder keeps it from one run to the next. */
export function roomColor(key: string): string {
  let hash = 0x811c9dc5;
  for (const ch of key) hash = Math.imul(hash ^ ch.codePointAt(0)!, 0x01000193) >>> 0;
  return ROOM_COLORS[hash % ROOM_COLORS.length];
}

/** `key`'s colour, or the next one round the palette that no room of `others` has, while one is free. */
function colorFor(key: string, others: readonly Room[]): string {
  const taken = new Set(others.map((r) => r.color));
  const start = ROOM_COLORS.indexOf(roomColor(key));
  for (let i = 0; i < ROOM_COLORS.length; i++) {
    const color = ROOM_COLORS[(start + i) % ROOM_COLORS.length];
    if (!taken.has(color)) return color;
  }
  return roomColor(key);
}

/** The project's fields of a room: its name, key, parent folder's name and colour beside `others`, all null for no project. */
function projectFields(rooms: RoomMaker, project: Project | null, others: readonly Room[]) {
  if (project === null) return { name: null, key: null, parent: null, color: null };
  const key = rooms.keyOf(project.path);
  return { name: project.name, key, parent: rooms.parentName(project.path), color: colorFor(key, others) };
}

function newRoom(rooms: RoomMaker, project: Project | null, pinned: boolean, others: readonly Room[]): Room {
  const room: Room = { id: rooms.nextId++, ...projectFields(rooms, project, others), machine: createOfficeMachine(), pinned, dir: project?.dir ?? null, pending: [], seen: new Set(), lastEventMs: 0 };
  rooms.prepare(room.machine, room);
  return room;
}

const byKey = (rooms: Pick<Rooms, 'list'>, key: string) => rooms.list.find((r) => r.key === key);

/** Past MAX_PINNED_ROOMS, the oldest pinned room other than the current one and `keep` is unpinned (it stays while it has work). */
function limitPins(rooms: Pick<Rooms, 'list' | 'current'>, keep: Room): void {
  const pinned = rooms.list.filter((r) => r.pinned);
  if (pinned.length > MAX_PINNED_ROOMS) pinned.find((r) => r !== rooms.current && r !== keep)!.pinned = false;
}

/**
 * The rooms of an office opened on `start` (a folder and its name), with `pinned` kept from the last run. The start's
 * room is pinned too and is current; with no start, the first pinned room is, else a room with no name. Past
 * MAX_PINNED_ROOMS, the oldest saved pins other than the start's are left out.
 */
export function createRooms({ start, pinned, ...options }: RoomsOptions & { start: { name: string; dir: string } | null; pinned: readonly { name: string; dir: string }[] }): Rooms {
  const ids = { ...options, nextId: 1 };
  const startKey = start && options.keyOf(start.dir);
  const all: Project[] = [];
  for (const p of [...pinned, ...(start ? [start] : [])]) {
    // The folder the office was opened on keeps the start's spelling, wherever it was pinned.
    const { name, dir } = options.keyOf(p.dir) === startKey ? start! : p;
    if (!all.some((q) => options.keyOf(q.path) === options.keyOf(dir))) all.push({ name, path: dir, dir });
  }
  const left = new Set(all.filter((p) => options.keyOf(p.path) !== startKey).slice(0, Math.max(0, all.length - MAX_PINNED_ROOMS)));
  // One by one, in tab order: each room's colour is told from those before it.
  const list: Room[] = [];
  for (const p of all.filter((q) => !left.has(q))) list.push(newRoom(ids, p, true, list));
  const current = list.find((r) => r.key === startKey) ?? list[0] ?? newRoom(ids, null, false, list);
  if (list.length === 0) list.push(current);
  return { ...options, list, current, sessions: new Map(), nextId: ids.nextId, closedSeq: 0, changes: 0 };
}

/**
 * The room event `e` goes to: its session's, else its folder's, the current one for no project, or a new one (the room
 * with no project takes it).
 */
function roomOf(rooms: Rooms, e: PixelEvent): Room {
  const session = e.session_id === null ? undefined : rooms.sessions.get(e.session_id);
  if (session) return session;
  // Both hooks name the project after the cwd, so a project comes with its cwd.
  if (e.project === null || e.cwd === null) return rooms.current;
  const known = byKey(rooms, rooms.keyOf(e.cwd));
  if (known) return known;
  rooms.changes++;
  const project = { name: e.project, path: e.cwd, dir: null };
  if (rooms.current.key === null) {
    Object.assign(rooms.current, projectFields(rooms, project, rooms.list.filter((r) => r !== rooms.current)));
    return rooms.current;
  }
  const room = newRoom(rooms, project, false, rooms.list);
  rooms.list.push(room);
  return room;
}

/**
 * Applies `e` in its room, which keeps its session from then on while the session lasts. A room nobody pinned learns
 * its folder from the event's cwd, when that is its project folder and one the office may use. Returns that room.
 */
export function applyRoomEvent(rooms: Rooms, e: PixelEvent): Room {
  const room = roomOf(rooms, e);
  applyPixelEvent(room.machine, e);
  room.lastEventMs = Math.max(room.lastEventMs, Date.parse(e.ts));
  if (e.session_id !== null) {
    if (room.machine.sessions.has(e.session_id)) rooms.sessions.set(e.session_id, room);
    else rooms.sessions.delete(e.session_id);
  }
  if (!room.pinned && room.key !== null && e.cwd !== null && e.cwd !== room.dir && rooms.keyOf(e.cwd) === room.key && rooms.folderName(e.cwd) !== null) room.dir = e.cwd;
  return room;
}

/**
 * Takes every room's new calls, each naming its room. The current room's go to the player now; another room's are
 * kept for the player's visit too, except Opus running out, which only the current room tells (it is the account's).
 * `live` false (the startup replay) drops them all, with the Stops still held.
 */
export function takeCalls(rooms: Rooms, live: boolean): RoomCall[] {
  const out: RoomCall[] = [];
  for (const room of rooms.list) {
    // A replay's Stop still held (12/11) is the replay's too.
    if (!live) dropHeldStops(room.machine);
    const calls = drainCalls(room.machine).map((c) => ({ ...c, project: roomLabel(rooms, room), room: room.id }));
    if (!live || calls.length === 0) continue;
    if (room === rooms.current) {
      out.push(...calls);
      continue;
    }
    const kept = calls.filter((c) => c.reason !== 'opus_exhausted');
    room.pending = [...room.pending, ...kept].slice(-PENDING_CALLS_KEPT);
    out.push(...kept);
    if (kept.length > 0) rooms.changes++;
  }
  return out;
}

/** The creatures in `room` waiting on the player (a permission, a finished turn), by instance id. */
const waitingIds = (room: Room): string[] => [...room.machine.creatures].filter(([, c]) => c.activity?.state === 'waiting_user').map(([id]) => id);

/** A call is still due while its creature is there and has started nothing since. */
function stillDue(m: OfficeMachine, call: RoomCall): boolean {
  const c = m.creatures.get(call.instanceId);
  return c !== undefined && (c.activity === null || c.activity.startedAtMs <= Date.parse(call.ts));
}

/** Nothing going on: no session, no work, no subagent, no background job, no call waiting. */
function quiet(room: Room): boolean {
  const m = room.machine;
  return m.sessions.size === 0 && m.backgroundJobs.size === 0 && room.pending.length === 0 && [...m.creatures.values()].every((c) => c.subagent === null && c.activity === null);
}

function close(rooms: Rooms, room: Room): void {
  rooms.closedSeq += room.machine.seq;
  rooms.list = rooms.list.filter((r) => r !== room);
  for (const [id, r] of rooms.sessions) if (r === room) rooms.sessions.delete(id);
  rooms.changes++;
}

/**
 * Drops the calls no longer due (the creature went back to work, or left), forgets the sessions that ended (a timeout
 * too) and the creatures seen waiting that wait no more, and closes each quiet room that is neither pinned nor current once ROOM_GRACE_MS has passed since its last
 * event. Returns whether anything changed.
 */
export function tidyRooms(rooms: Rooms, nowMs: number): boolean {
  const before = rooms.changes;
  for (const room of rooms.list) {
    const due = room.pending.filter((c) => stillDue(room.machine, c));
    if (due.length === room.pending.length) continue;
    room.pending = due;
    rooms.changes++;
  }
  for (const [id, room] of rooms.sessions) if (!room.machine.sessions.has(id)) rooms.sessions.delete(id);
  for (const room of rooms.list) {
    const waiting = new Set(waitingIds(room));
    for (const id of room.seen) if (!waiting.has(id)) room.seen.delete(id);
  }
  for (const room of rooms.list.filter((r) => r !== rooms.current && !r.pinned && quiet(r) && r.lastEventMs + ROOM_GRACE_MS <= nowMs)) close(rooms, room);
  return rooms.changes !== before;
}

/**
 * Makes room `id` current. The room left behind counts everyone waiting in it as seen. Returns the calls that waited
 * for the player there, now due; null when there is no such room.
 */
export function switchRoom(rooms: Rooms, id: number): RoomCall[] | null {
  const room = rooms.list.find((r) => r.id === id);
  if (!room) return null;
  const calls = room.pending;
  room.pending = [];
  if (room !== rooms.current) rooms.current.seen = new Set(waitingIds(rooms.current));
  if (room !== rooms.current || calls.length > 0) rooms.changes++;
  rooms.current = room;
  return calls;
}

/**
 * The room of the project in `dir`, pinned there: the folder's room when there is one (a room that only showed up by
 * its work is pinned now, in `dir`), else a new one at the end. Past MAX_PINNED_ROOMS the oldest pinned room that is
 * neither current nor this one is unpinned (it stays while it has work).
 */
export function addRoom(rooms: Rooms, name: string, dir: string): { room: Room; created: boolean } {
  const known = byKey(rooms, rooms.keyOf(dir));
  if (known?.pinned) return { room: known, created: false };
  const room = known ?? newRoom(rooms, { name, path: dir, dir }, true, rooms.list);
  if (known) Object.assign(known, { pinned: true, dir });
  else rooms.list.push(room);
  limitPins(rooms, room);
  rooms.changes++;
  return { room, created: !known };
}

/**
 * The tab's 「✕」: unpins room `id` when it is pinned, not current and has no session. A quiet one closes at once; one
 * still at work stays until it is quiet. Returns whether it was unpinned.
 */
export function unpinRoom(rooms: Rooms, id: number): boolean {
  const room = rooms.list.find((r) => r.id === id);
  if (!room || !room.pinned || room === rooms.current || room.machine.sessions.size > 0) return false;
  room.pinned = false;
  rooms.changes++;
  if (quiet(room)) close(rooms, room);
  return true;
}

/**
 * The name a room shows (tab, title, calls): its folder's, and while another room has that name too, the folder it is
 * in; when that tells them apart no better (two twins in folders of one name, or a twin with no folder above it),
 * every twin shows its place among them instead, so no two labels are ever the same. Null for the room with no project.
 */
export function roomLabel(rooms: Pick<Rooms, 'list'>, room: Room): string | null {
  if (room.name === null) return null;
  const twins = rooms.list.filter((r) => r.name === room.name);
  if (twins.length === 1) return room.name;
  const parents = twins.map((r) => r.parent);
  const byParent = !parents.includes(null) && new Set(parents).size === twins.length;
  return `${room.name}（${byParent ? room.parent : twins.indexOf(room) + 1}）`;
}

/** Grows with every change in any room, and never goes down. */
export const officeSeq = (rooms: Rooms): number => rooms.list.reduce((sum, r) => sum + r.machine.seq, rooms.closedSeq + rooms.changes);

function roomSnapshot(rooms: Rooms, room: Room): RoomSnapshot {
  const creatures = [...room.machine.creatures.values()];
  return {
    id: room.id,
    name: roomLabel(rooms, room),
    color: room.color,
    current: room === rooms.current,
    pinned: room.pinned,
    sessions: room.machine.sessions.size,
    busy: creatures.filter((c) => c.activity !== null).length,
    findMe: room.pending.length,
    attention: room !== rooms.current && (room.pending.length > 0 || waitingIds(room).some((id) => !room.seen.has(id))),
  };
}

/** What the renderer draws: the current room's office, and every room's tab. */
export function buildRoomsSnapshot(rooms: Rooms, nowMs: number): OfficeSnapshot {
  return { ...buildOfficeSnapshot(rooms.current.machine, nowMs), seq: officeSeq(rooms), rooms: rooms.list.map((r) => roomSnapshot(rooms, r)) };
}
