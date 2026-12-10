/**
 * The office's rooms (12/10 第 11 點): one per project, each with its own office machine, so two projects' work never
 * lands on the same desks. Pure data: the office store does the reading, the timers and the pushes.
 *
 * A session stays in the room its first event went to, whatever folder it works in later (a `cd`, a worktree
 * subagent). A session not seen before goes to the room of the project it names; one that names none, to the current
 * room. An office opened with no project starts in a room with no name, which takes the name of the first project whose
 * work shows up there. A room stays while it is pinned or current, or has work, a session or a call waiting for the
 * player; a quiet one closes ROOM_GRACE_MS after its last event, so one Stop never makes a tab blink away.
 */
import type { PixelEvent } from './formats.ts';
import { applyPixelEvent, buildOfficeSnapshot, createOfficeMachine, drainCalls, type OfficeMachine } from './state-machine.ts';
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
  machine: OfficeMachine;
  pinned: boolean;
  /** Its folder: the one pinned, else the newest event's cwd that is a folder of its name. Never leaves main. */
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
  /** Sets machine `m` up as the room of project `name`: its controller and quotas in place, nothing they raise kept. */
  prepare(m: OfficeMachine, name: string | null): void;
  /** The name folder `cwd` shows as; null when it is no folder, or one the office may not use. */
  folderName(cwd: string): string | null;
}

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

function newRoom(rooms: Pick<Rooms, 'prepare' | 'nextId'>, name: string | null, dir: string | null, pinned: boolean): Room {
  const machine = createOfficeMachine();
  rooms.prepare(machine, name);
  return { id: rooms.nextId++, name, machine, pinned, dir, pending: [], seen: new Set(), lastEventMs: 0 };
}

const byName = (rooms: Pick<Rooms, 'list'>, name: string | null) => rooms.list.find((r) => r.name === name);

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
  const all: { name: string; dir: string }[] = [];
  for (const p of [...pinned, ...(start ? [start] : [])]) if (!all.some((q) => q.name === p.name)) all.push(p);
  const left = new Set(all.filter((p) => p.name !== start?.name).slice(0, Math.max(0, all.length - MAX_PINNED_ROOMS)));
  // A pinned folder of the same name as the start's (a known limit) gives way to the folder the office was opened on.
  const list = all.filter((p) => !left.has(p)).map((p) => newRoom(ids, p.name, p.name === start?.name ? start.dir : p.dir, true));
  const current = list.find((r) => r.name === start?.name) ?? list[0] ?? newRoom(ids, null, null, false);
  if (list.length === 0) list.push(current);
  return { ...options, list, current, sessions: new Map(), nextId: ids.nextId, closedSeq: 0, changes: 0 };
}

/**
 * The room event `e` goes to: its session's, else its project's, the current one for none, or a new one (the room
 * with no name takes the name).
 */
function roomOf(rooms: Rooms, e: PixelEvent): Room {
  const session = e.session_id === null ? undefined : rooms.sessions.get(e.session_id);
  if (session) return session;
  if (e.project === null) return rooms.current;
  const known = byName(rooms, e.project);
  if (known) return known;
  rooms.changes++;
  if (rooms.current.name === null) {
    rooms.current.name = e.project;
    return rooms.current;
  }
  const room = newRoom(rooms, e.project, null, false);
  rooms.list.push(room);
  return room;
}

/**
 * Applies `e` in its room, which keeps its session from then on while the session lasts. A room nobody pinned learns
 * its folder from the event's cwd, when that is a folder of the room's name. Returns that room.
 */
export function applyRoomEvent(rooms: Rooms, e: PixelEvent): Room {
  const room = roomOf(rooms, e);
  applyPixelEvent(room.machine, e);
  room.lastEventMs = Math.max(room.lastEventMs, Date.parse(e.ts));
  if (e.session_id !== null) {
    if (room.machine.sessions.has(e.session_id)) rooms.sessions.set(e.session_id, room);
    else rooms.sessions.delete(e.session_id);
  }
  if (!room.pinned && room.name !== null && e.cwd !== null && e.cwd !== room.dir && rooms.folderName(e.cwd) === room.name) room.dir = e.cwd;
  return room;
}

/**
 * Takes every room's new calls, each naming its room. The current room's go to the player now; another room's are
 * kept for the player's visit too, except Opus running out, which only the current room tells (it is the account's).
 * `live` false (the startup replay) drops them all.
 */
export function takeCalls(rooms: Rooms, live: boolean): RoomCall[] {
  const out: RoomCall[] = [];
  for (const room of rooms.list) {
    const calls = drainCalls(room.machine).map((c) => ({ ...c, project: room.name, room: room.id }));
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
 * The room of the project in `dir`, pinned there: the one of that name when there is one (a room that only showed up
 * by its work is pinned now, in `dir`), else a new one at the end. Past MAX_PINNED_ROOMS the oldest pinned room that
 * is neither current nor this one is unpinned (it stays while it has work).
 */
export function addRoom(rooms: Rooms, name: string, dir: string): { room: Room; created: boolean } {
  const known = byName(rooms, name);
  if (known?.pinned) return { room: known, created: false };
  const room = known ?? newRoom(rooms, name, dir, true);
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

/** Grows with every change in any room, and never goes down. */
export const officeSeq = (rooms: Rooms): number => rooms.list.reduce((sum, r) => sum + r.machine.seq, rooms.closedSeq + rooms.changes);

function roomSnapshot(rooms: Rooms, room: Room): RoomSnapshot {
  const creatures = [...room.machine.creatures.values()];
  return {
    id: room.id,
    name: room.name,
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
