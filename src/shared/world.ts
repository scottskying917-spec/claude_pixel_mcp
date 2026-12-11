import { blocksPlayer, createIdle, tickIdle, type Idle } from './idle.ts';
import { monitorColorOf } from './monitor.ts';
import { STEP_MS, stepTile } from './motion.ts';
import { tileAt, type Office } from './office.ts';
import { buildOfficeSnapshot, createOfficeMachine, fixedInstanceId } from './state-machine.ts';
import {
  QUOTA_COLOR,
  type AccountsWindowDump,
  type BannerDump,
  type CabinetViewDump,
  type ClickTarget,
  type ControllerId,
  type CreatureKey,
  type CreatureSnapshot,
  type Facing,
  type FindMeCall,
  type IdleMode,
  type LogViewDump,
  type Look,
  type ModelId,
  type ModelMenuDump,
  type MonitorColor,
  type NotifyCounters,
  type OfficeSnapshot,
  type OfficeStateDump,
  type PopupDump,
  type RoomSnapshot,
  type SetupWindowDump,
  type SubagentListDump,
  type Tile,
  type TutorialDump,
  type UpdateDump,
  type VisitState,
} from './types.ts';
import { callVisitor, tickVisits, walkTo, type Visit, type Visits } from './visits.ts';
import { STANDARD_ASSIGNMENT, deskLabels, type WorkflowBoardDump, type WorkflowStatus } from './workflow.ts';

export const WALK_SEQUENCE = [0, 1, 0, 2] as const;
export const WALK_FPS = 8;

/**
 * What the state machine says about a creature, plus its key (its `instanceId`), where it sits and where the renderer
 * has it, how its visit to the player goes, what it does while idle, and the colour of the monitor on its desk.
 */
export type Creature = CreatureSnapshot & {
  key: CreatureKey;
  /**
   * A fixed creature's own seat; a subagent's spot, a guest seat or a waiting tile (M4 D6). Null once a subagent got up
   * to leave (it walks to a door, and is removed there), and for a resumed one until it has a spot again.
   */
  seat: Tile | null;
  tile: Tile;
  facing: Facing;
  visit: VisitState;
  idle: IdleMode;
  speech: string | null;
  /** Null: no monitor, for a subagent on a waiting tile, not yet at its spot, or leaving. */
  monitorColor: MonitorColor | null;
  /**
   * Whether it has sat on its spot since it was given it. A subagent walking in or moving up has not: its guest desk
   * stays dark until it sits there (M4 D2). Always true for a fixed creature.
   */
  atSpot: boolean;
  /**
   * Why a subagent is on its way out: its 「做完了！」 push came (`done`), or the snapshot dropped it (`dropped`). One the
   * snapshot names again after dropping it was resumed under its id: it stays, and takes a spot again. Null for a fixed
   * creature and a subagent that stays.
   */
  leaving: 'done' | 'dropped' | null;
  /** When a leaving subagent stepped onto the door: it is removed a step's time later, once that step is drawn. */
  leftAtMs: number | null;
  /**
   * The look its 「AI 找我」 call named, kept while that visit lasts: the toast's name stays the one walking over, though
   * the work that gave the look (Carbon on Prizu's desk) has ended. Null otherwise.
   */
  callLook: Look | null;
};

/** What a creature looks like on screen, on its card and in the dump. */
export const shownLook = (c: Pick<Creature, 'look' | 'callLook'>): Look => c.callLook ?? c.look;

/** Whose wait it is: `c` in the room the creatures are from, as `seenWaits` and `standingBy` key it. */
export const waitOwner = (world: Pick<World, 'room'>, c: Pick<Creature, 'key'>): string => `${world.room}|${c.key}`;

/** The 「!」 over `c`, on screen and in the dump: the snapshot's, unless the player has seen this wait (12/10 第 3 點). */
export const shownBubble = (world: Pick<World, 'room' | 'seenWaits'>, c: Pick<Creature, 'key' | 'bubble' | 'startedAtEpochMs'>): '!' | null =>
  c.bubble !== null && world.seenWaits.get(waitOwner(world, c)) !== c.startedAtEpochMs ? c.bubble : null;

/** A live subagent with no spot (every guest seat and waiting tile is taken): kept, not drawn, until one frees up. */
export interface Offstage {
  snapshot: CreatureSnapshot;
  /** False only for one in the first snapshot applied: it sits straight down on its spot, as it was already there. */
  walksIn: boolean;
}

export interface World {
  /** `route` is a click walk under way (D4): what the player heads for, and the tile the current path ends on. */
  player: { tile: Tile; facing: Facing; moving: boolean; walkMs: number; route: { target: ClickTarget; to: Tile } | null };
  /** The five fixed creatures in MODEL_IDS order, then the subagents drawn, in arrival order. */
  creatures: Creature[];
  /** Live subagents not drawn, in arrival order. */
  offstage: Offstage[];
  /** The rooms, as the last snapshot listed them (12/10 第 11 點): everything else here is the current one's. */
  rooms: RoomSnapshot[];
  /** The id of the room the creatures are from; null before the first snapshot. */
  room: number | null;
  /** The fixed creatures' idle walks (M4 D5); null until the window is ready. */
  idle: Idle | null;
  /**
   * The waits the player has seen (12/10 第 3 點), by `waitOwner`: when each started. The player stood by the creature
   * while it waited at its seat, then walked off, so its 「!」 is not drawn. Its next wait starts later and shows the
   * 「!」 again. Renderer state, not in the snapshot.
   */
  seenWaits: Map<string, number>;
  /** The waits of the creatures the player stands by now, keyed like `seenWaits`: each is seen once the player leaves it. */
  standingBy: Map<string, number>;
  popup: PopupDump | null;
  snapshotSeq: number;
  controller: ControllerId;
  /** The current room has had an event from Codex's own hook: Codex's card no longer asks for it (12/10 第 6 點). */
  codexHooked: boolean;
  /**
   * The one-click setup reads the Codex item as installed, as main last said (on start, and after each read or write
   * in the setup window). Renderer state, not in the snapshot or the dump.
   */
  codexInstalled: boolean;
  modelMenu: ModelMenuDump | null;
  notifications: NotifyCounters;
  banner: BannerDump | null;
  logView: LogViewDump | null;
  subagentList: SubagentListDump | null;
  cabinet: CabinetViewDump | null;
  /** A new version: while there is one its box stands on `office.updateBox` and blocks the player. */
  update: UpdateDump;
  workflowBoard: WorkflowBoardDump | null;
  workflow: WorkflowStatus | null;
  setup: SetupWindowDump | null;
  accounts: AccountsWindowDump | null;
  tutorial: TutorialDump | null;
}

/** Everyone at their seat, idle, quota unknown: what an empty office machine reports. */
export function createWorld(office: Office): World {
  const empty = buildOfficeSnapshot(createOfficeMachine(), 0);
  return {
    player: { tile: { ...office.spawn }, facing: 'down', moving: false, walkMs: 0, route: null },
    creatures: empty.creatures.map((c) => {
      const seat = office.seats[c.id];
      return { ...c, key: fixedInstanceId(c.id), seat: { ...seat }, tile: { ...seat }, facing: 'down', visit: 'seated', idle: 'none', speech: null, monitorColor: monitorColorOf(c.state, c.toolName), atSpot: true, leaving: null, leftAtMs: null, callLook: null };
    }),
    offstage: [],
    rooms: [],
    room: null,
    idle: null,
    seenWaits: new Map(),
    standingBy: new Map(),
    popup: null,
    snapshotSeq: 0,
    controller: empty.controller,
    codexHooked: empty.codexHooked,
    codexInstalled: false,
    modelMenu: null,
    notifications: { tier1: 0, tier2: 0, toast: 0, sound: 0, lastSound: null },
    banner: null,
    logView: null,
    subagentList: null,
    cabinet: null,
    update: { phase: 'none', bannerShown: false },
    workflowBoard: null,
    workflow: null,
    setup: null,
    accounts: null,
    tutorial: null,
  };
}

const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const isSubagent = (c: Pick<Creature, 'key'>) => c.key.startsWith('subagent:');
const isDoor = (office: Office, tile: Tile) => office.doors.some((d) => same(d, tile));
const distance = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
/** The door nearest `tile` that the player is not standing on: nobody comes in on top of the player, or waits to go out. */
const nearestDoor = (office: Office, tile: Tile, player: Tile) => {
  const free = office.doors.filter((d) => !same(d, player));
  return (free.length > 0 ? free : office.doors).reduce((best, d) => (distance(d, tile) < distance(best, tile) ? d : best));
};

/**
 * The monitor on the desk in front of its seat, once it has sat there: a waiting tile has no desk, one leaving has no
 * seat, and a guest desk is dark while its subagent walks to it.
 */
const monitorOf = (office: Office, c: Creature): MonitorColor | null =>
  c.seat && c.atSpot && tileAt(office, stepTile(c.seat, 'down'))?.kind === 'desk' ? monitorColorOf(c.state, c.toolName) : null;

/** What a subagent the snapshot dropped shows while it walks out: it has nothing more to do. */
const FINISHED = { state: 'idle', activityState: 'idle', task: null, toolName: null, bubble: null, startedAtEpochMs: null } as const;

/**
 * Copies a snapshot onto the creatures and lights each desk's monitor from it. Melo is Sonnet itself and never stands
 * in for a subagent (M4 D6): each subagent copies its own. One the snapshot dropped (finished, or timed out) gets up to
 * leave; one it names again after that was resumed and stays; one it names for the first time waits offstage until
 * `tickCreatures` gives it a spot. A snapshot older than the one applied is ignored.
 */
export function applySnapshot(world: World, office: Office, snapshot: OfficeSnapshot): void {
  if (snapshot.seq < world.snapshotSeq) return;
  // The subagents of the first snapshot were there before the window opened, so they do not walk in.
  const walksIn = world.snapshotSeq > 0;
  const live = new Map(snapshot.creatures.map((c) => [c.instanceId, c]));
  for (const c of world.creatures) {
    const own = live.get(c.key);
    if (own) {
      // Dropped, then named again: resumed under its id (SubagentStart after SubagentStop) while it walked out.
      if (c.leaving === 'dropped') Object.assign(c, { leaving: null, leftAtMs: null });
      Object.assign(c, own);
    } else if (isSubagent(c)) Object.assign(c, FINISHED, { seat: null, leaving: 'dropped' });
    c.monitorColor = monitorOf(office, c);
  }
  const drawn = new Set<string>(world.creatures.map((c) => c.key));
  const waiting = new Map(world.offstage.map((o) => [o.snapshot.instanceId, o.walksIn]));
  world.offstage = snapshot.creatures.filter((c) => c.subagent !== null && !drawn.has(c.instanceId)).map((c) => ({ snapshot: c, walksIn: waiting.get(c.instanceId) ?? walksIn }));
  world.controller = snapshot.controller;
  world.codexHooked = snapshot.codexHooked;
  world.rooms = snapshot.rooms;
  world.room = currentRoomOf(snapshot.rooms)?.id ?? null;
  world.snapshotSeq = snapshot.seq;
}

const currentRoomOf = (rooms: readonly RoomSnapshot[]) => rooms.find((r) => r.current);

/** Whether `snapshot` shows another room than the one the creatures are from: `enterRoom` first, then `applySnapshot`. */
export const changesRoom = (world: Pick<World, 'room'>, snapshot: Pick<OfficeSnapshot, 'rooms'>): boolean => world.room !== null && currentRoomOf(snapshot.rooms)?.id !== world.room;

/**
 * How a room looked when the player left it (12/11 第 5 點): its creatures where they stood, the visits under way and
 * the idle walks. The room's own work goes on in main; only where its creatures are is kept here.
 */
export interface RoomLayout {
  creatures: Creature[];
  visits: [string, Visit][];
  idle: Idle | null;
}

/** Each room the player has left, by id, as it looked then. */
export type RoomLayouts = Map<number, RoomLayout>;

/**
 * The player walks into another room (12/10 第 11 點). The room left is kept in `layouts`, and one the player has been
 * in shows as it was then (12/11 第 5 點): each creature where it stood, its visit and idle walk going on from there,
 * their clocks being times. A subagent that finished meanwhile is gone, and one that came meanwhile is on its spot with
 * no walk. A room shown for the first time shows as the window would first show it: everyone at their seat, its
 * subagents on their spots, no visit, the idle clocks started now. A room that closed is forgotten. The player stays on
 * the same tile, or moves to the nearest free one when a creature sits there in this room.
 */
export function enterRoom(world: World, office: Office, visits: Visits, snapshot: OfficeSnapshot, nowMs: number, layouts: RoomLayouts): void {
  if (world.room !== null) layouts.set(world.room, { creatures: world.creatures, visits: [...visits], idle: world.idle });
  const open = new Set(snapshot.rooms.map((r) => r.id));
  for (const id of layouts.keys()) if (!open.has(id)) layouts.delete(id);
  const id = currentRoomOf(snapshot.rooms)?.id;
  const saved = id === undefined ? undefined : layouts.get(id);
  if (id !== undefined) layouts.delete(id);
  const live = new Set(snapshot.creatures.map((c) => c.instanceId));
  world.creatures = saved ? saved.creatures.filter((c) => !isSubagent(c) || live.has(c.key)) : createWorld(office).creatures;
  const drawn = new Set<string>(world.creatures.map((c) => c.key));
  world.offstage = snapshot.creatures.filter((c) => c.subagent !== null && !drawn.has(c.instanceId)).map((c) => ({ snapshot: c, walksIn: false }));
  visits.clear();
  for (const [key, visit] of saved?.visits ?? []) if (drawn.has(key)) visits.set(key, visit);
  world.idle = world.idle && (saved?.idle ?? createIdle(office, nowMs, world.idle.thresholdMs));
  world.popup = null;
  world.player.route = null;
  world.player.tile = nearestFree(office, world.player.tile, playerBlockers(office, world));
}

/** `tile` when the player may stand there, else the nearest tile it may, by steps. */
function nearestFree(office: Office, tile: Tile, blocked: readonly Tile[]): Tile {
  const seen = new Set([`${tile.x},${tile.y}`]);
  for (let ring = [tile]; ring.length > 0; ) {
    const free = ring.find((t) => isWalkable(office, t, blocked));
    if (free) return { ...free };
    ring = ring.flatMap((t) => (['up', 'down', 'left', 'right'] as const).map((f) => stepTile(t, f))).filter((t) => tileAt(office, t) !== undefined && !seen.has(`${t.x},${t.y}`) && seen.add(`${t.x},${t.y}`));
  }
  return tile;
}

/**
 * Each subagent's spot, given where each sits now (null: none yet), in arrival order. One on a guest seat keeps it; a
 * free guest seat, left to right, goes to the first without one, so the one that has waited longest moves up; then one
 * on a waiting tile keeps it, and a free waiting tile goes to the next without a spot. Past that, null: not drawn. A
 * free spot someone still stands on (`occupied`: the player, one moving up, one queued to leave) is not handed out yet.
 */
export function assignSpots(spots: readonly (Tile | null)[], office: Office, occupied: readonly Tile[] = []): (Tile | null)[] {
  const on = (list: readonly Tile[], tile: Tile | null) => tile !== null && list.some((t) => same(t, tile));
  const out = spots.map((tile) => (on(office.guestSeats, tile) ? tile : null));
  const fill = (list: readonly Tile[]) => {
    for (const tile of list) {
      const i = out.indexOf(null);
      if (i >= 0 && !on(out.filter((t) => t !== null), tile) && !on(occupied, tile)) out[i] = tile;
    }
  };
  fill(office.guestSeats);
  spots.forEach((tile, i) => {
    if (out[i] === null && on(office.waitingTiles, tile)) out[i] = tile;
  });
  fill(office.waitingTiles);
  return out;
}

/**
 * Brings the subagents up to date, the same however often it runs: each staying one on its spot (walking over when it
 * moves up), a newcomer drawn on a door walking in (or straight on its spot from the first snapshot), and each one
 * leaving on its way to a door.
 */
function settleSubagents(world: World, office: Office, visits: Visits, nowMs: number): void {
  const player = world.player.tile;
  const subagents = world.creatures.filter(isSubagent);
  const staying = subagents.filter((c) => c.leaving === null);
  const occupied = [player, ...subagents.map((c) => c.tile)];
  const spots = assignSpots([...staying.map((c) => c.seat), ...world.offstage.map(() => null)], office, occupied);
  staying.forEach((c, i) => {
    // A subagent with a spot keeps it or moves up to a guest seat; a resumed one takes a free one again.
    const spot = spots[i];
    if (spot === null) {
      // Resumed with every spot taken: it goes on out, and comes back in from the offstage line.
      c.leaving = 'dropped';
      return;
    }
    if (c.seat !== null && same(spot, c.seat)) return;
    c.seat = { ...spot };
    c.atSpot = false;
    c.monitorColor = monitorOf(office, c);
    walkTo(visits, c.key, c.tile, spot, nowMs);
  });
  world.offstage = world.offstage.filter((o, i) => {
    const spot = spots[staying.length + i];
    if (!spot) {
      o.walksIn = true;
      return true;
    }
    const door = nearestDoor(office, spot, player);
    const c: Creature = { ...o.snapshot, key: o.snapshot.instanceId as CreatureKey, seat: { ...spot }, tile: { ...(o.walksIn ? door : spot) }, facing: 'down', visit: 'seated', idle: 'none', speech: null, monitorColor: null, atSpot: !o.walksIn, leaving: null, leftAtMs: null, callLook: null };
    c.monitorColor = monitorOf(office, c);
    if (o.walksIn) walkTo(visits, c.key, door, spot, nowMs);
    world.creatures.push(c);
    return false;
  });
  for (const c of world.creatures) {
    if (c.leaving === null || c.leftAtMs !== null) continue;
    c.seat = null;
    c.monitorColor = null;
    // Leaving: a visit under way ends at a door, and one with none walks from its spot to the nearest.
    const visit = visits.get(c.key);
    if (visit && isDoor(office, visit.home)) continue;
    // Already on a door with no walk left (resumed there, then sent on out): it has left.
    if (!visit && isDoor(office, c.tile)) c.leftAtMs = nowMs;
    else walkTo(visits, c.key, c.tile, nearestDoor(office, visit?.tile ?? c.tile, player), nowMs, visit?.seat ?? c.tile);
  }
}

/**
 * A 「AI 找我」 push: the creature it names walks over to the player from where it stands, and back to its seat. A
 * finished subagent leaves by a door instead, and its spot is free from now on. A creature not drawn stays put.
 */
export function answerFindMe(world: World, office: Office, visits: Visits, call: Pick<FindMeCall, 'instanceId' | 'tier' | 'reason' | 'look'>, nowMs: number): void {
  const c = world.creatures.find((x) => x.key === call.instanceId);
  if (!c || c.leftAtMs !== null) return;
  c.callLook = call.look;
  const leaves = call.reason === 'subagent_done';
  callVisitor(visits, { id: c.key, tier: call.tier, seat: c.seat ?? c.tile, from: c.tile, ...(leaves && { home: nearestDoor(office, c.tile, world.player.tile) }) }, nowMs);
  if (!leaves) return;
  c.seat = null;
  c.monitorColor = null;
  // A dropped one stays `dropped`, so the snapshot that names it again can still tell it was resumed.
  c.leaving ??= 'done';
}

/** Inside the map, not solid, and nobody standing there. */
export function isWalkable(office: Office, tile: Tile, occupied: readonly Tile[]): boolean {
  const def = tileAt(office, tile);
  return def !== undefined && !def.solid && !occupied.some((o) => o.x === tile.x && o.y === tile.y);
}

/**
 * Where the creatures that block the player stand: only those still on their own spot, per `blocksPlayer`. A subagent
 * walking in, moving up or out never blocks; one sits on a guest seat or a waiting tile as a fixed creature sits.
 */
const seatedTiles = (creatures: readonly Pick<Creature, 'visit' | 'idle' | 'tile'>[]): Tile[] => creatures.filter((c) => blocksPlayer(c.visit, c.idle)).map((c) => c.tile);

/** The floor tiles the player may not step onto: the seated creatures', and the update box's while it stands. */
export function playerBlockers(office: Office, world: World): Tile[] {
  return [...seatedTiles(world.creatures), ...(world.update.phase === 'none' ? [] : [office.updateBox])];
}

/**
 * Where the player lands when stepping toward `facing`, or null when blocked (then the player only turns). The update
 * box blocks while it stands; only the step onto it, so a player it showed up under walks off.
 */
export function stepTarget(office: Office, world: World, facing: Facing): Tile | null {
  const target = stepTile(world.player.tile, facing);
  return isWalkable(office, target, playerBlockers(office, world)) ? target : null;
}

/**
 * Settles the subagents, moves the visits, then the idle walks, on by a tick and a step at most, and puts each creature
 * where they have it: a visit wins, then its idle state, then its seat facing down. Visitors and idle walkers avoid
 * only the creatures that sit, as the player does. A subagent that has walked out of the door is removed.
 */
export function tickCreatures(world: World, office: Office, visits: Visits, nowMs: number, rng: () => number): void {
  settleSubagents(world, office, visits, nowMs);
  const place = () => {
    for (const c of world.creatures) {
      const visit = visits.get(c.key);
      const idle = world.idle?.creatures.get(c.key);
      c.tile = { ...(visit?.tile ?? idle?.tile ?? c.seat ?? c.tile) };
      c.facing = visit?.facing ?? idle?.facing ?? (c.seat ? 'down' : c.facing);
      // On the door for its last step, a leaving subagent is still walking out: it blocks no one.
      c.visit = visit?.state ?? (c.leftAtMs !== null ? 'returning' : 'seated');
      c.idle = visit ? 'none' : (idle?.mode ?? 'none');
      if (!visit) c.callLook = null;
      // Sat down on its spot at last: its guest desk lights up.
      if (!c.atSpot && !visit && c.seat && same(c.tile, c.seat)) {
        c.atSpot = true;
        c.monitorColor = monitorOf(office, c);
      }
    }
  };
  // A call that landed since the last frame has its visit already: place first, so it no longer counts as seated.
  place();
  // Among visitors M3's rule holds: `tickVisits` itself avoids one queued at its seat.
  const sitting = world.creatures.filter((c) => !visits.has(c.key));
  const walking = new Map(visits);
  // A leaving subagent's walk ends on the door: it stands there for its last step, then goes.
  for (const id of tickVisits(visits, { office, player: world.player.tile, seated: seatedTiles(sitting) }, nowMs)) {
    const c = world.creatures.find((x) => x.key === id);
    const v = walking.get(id)!;
    if (c?.leaving) Object.assign(c, { tile: { ...v.tile }, facing: v.facing, leftAtMs: nowMs });
  }
  if (world.idle) {
    place();
    const inputs = new Map(world.creatures.map((c) => [c.key, { state: c.state, visiting: visits.has(c.key) }]));
    tickIdle(world.idle, inputs, { office, player: world.player.tile, seated: seatedTiles(world.creatures) }, nowMs, rng);
  }
  place();
  world.creatures = world.creatures.filter((c) => c.leftAtMs === null || nowMs < c.leftAtMs + STEP_MS);
}

/** Each fixed desk's label (12/9 第 3 點): from the workflow written last, else the standard one. */
export const currentDeskLabels = (world: Pick<World, 'workflow'>): Readonly<Record<ModelId, string>> => deskLabels(world.workflow?.active?.assignment ?? STANDARD_ASSIGNMENT);

/** Sheet column while walking. Starts on step_a so a single tap shows a step. */
export function walkFrame(walkMs: number): number {
  const tick = Math.floor((walkMs * WALK_FPS) / 1000);
  return WALK_SEQUENCE[(tick + 1) % WALK_SEQUENCE.length];
}

export function dumpState(world: World): OfficeStateDump {
  const { player } = world;
  return {
    player: {
      tile: { ...player.tile },
      facing: player.facing,
      moving: player.moving,
      frame: player.moving ? walkFrame(player.walkMs) : 0,
      route: player.route && { kind: player.route.target.kind, to: { ...player.route.to } },
    },
    creatures: world.creatures.map((c) => ({
      instanceId: c.instanceId,
      id: c.id,
      look: shownLook(c),
      tile: { ...c.tile },
      seat: c.seat && { ...c.seat },
      facing: c.facing,
      state: c.state,
      quotaColor: QUOTA_COLOR[c.quota.status],
      remainingPct: c.quota.remainingPct,
      countdownSec: c.countdownSec,
      bubble: shownBubble(world, c),
      task: c.task,
      project: c.project,
      subagent: c.subagent && { ...c.subagent },
      visit: c.visit,
      speech: c.speech,
      monitorColor: c.monitorColor,
      idle: c.idle,
    })),
    offstageSubagents: world.offstage.length,
    subagentList: world.subagentList && { ...world.subagentList },
    deskLabels: { ...currentDeskLabels(world) },
    rooms: world.rooms.map((r) => ({ ...r })),
    currentRoom: currentRoomOf(world.rooms)?.name ?? null,
    idleThresholdMs: world.idle && Number.isFinite(world.idle.thresholdMs) ? world.idle.thresholdMs : null,
    popup: world.popup && {
      ...world.popup,
      subagent: world.popup.subagent && { ...world.popup.subagent },
      history: world.popup.history.map((entry) => ({ ...entry })),
    },
    snapshotSeq: world.snapshotSeq,
    controller: world.controller,
    modelMenu: world.modelMenu && structuredClone(world.modelMenu),
    notifications: { ...world.notifications },
    banner: world.banner && { ...world.banner },
    logView: world.logView && { ...world.logView },
    cabinet: world.cabinet && { ...world.cabinet },
    update: { ...world.update },
    workflowBoard: world.workflowBoard && { ...world.workflowBoard, draft: world.workflowBoard.draft && { ...world.workflowBoard.draft } },
    workflow: world.workflow && structuredClone(world.workflow),
    setup: world.setup && structuredClone(world.setup),
    accounts: world.accounts && structuredClone(world.accounts),
    tutorial: world.tutorial && { ...world.tutorial },
  };
}
