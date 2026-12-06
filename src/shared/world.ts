import { blocksPlayer, tickIdle, type Idle } from './idle.ts';
import { monitorColorOf } from './monitor.ts';
import { stepTile } from './motion.ts';
import { tileAt, type Office } from './office.ts';
import { buildOfficeSnapshot, createOfficeMachine, fixedInstanceId } from './state-machine.ts';
import {
  QUOTA_COLOR,
  type BannerDump,
  type CabinetViewDump,
  type ControllerId,
  type CreatureKey,
  type CreatureSnapshot,
  type Facing,
  type IdleMode,
  type LogViewDump,
  type ModelMenuDump,
  type MonitorColor,
  type NotifyCounters,
  type OfficeSnapshot,
  type OfficeStateDump,
  type PopupDump,
  type Tile,
  type VisitState,
} from './types.ts';
import { tickVisits, type Visits } from './visits.ts';

export const WALK_SEQUENCE = [0, 1, 0, 2] as const;
export const WALK_FPS = 8;

/**
 * What the state machine says about a creature, plus its stable key, where the renderer has it, how its visit to the
 * player goes, what it does while idle, and the colour of the monitor on its desk. A snapshot never changes `key`,
 * while the Sonnet seat's `instanceId` follows the subagent it shows.
 */
export type Creature = CreatureSnapshot & { key: CreatureKey; tile: Tile; facing: Facing; visit: VisitState; idle: IdleMode; speech: string | null; monitorColor: MonitorColor };

export interface World {
  player: { tile: Tile; facing: Facing; moving: boolean; walkMs: number };
  /** One per seat, in MODEL_IDS order. */
  creatures: Creature[];
  /** The fixed creatures' idle walks (M4 D5); null until the window is ready. */
  idle: Idle | null;
  popup: PopupDump | null;
  snapshotSeq: number;
  controller: ControllerId;
  modelMenu: ModelMenuDump | null;
  notifications: NotifyCounters;
  banner: BannerDump | null;
  logView: LogViewDump | null;
  cabinet: CabinetViewDump | null;
}

/** Everyone at their seat, idle, quota unknown: what an empty office machine reports. */
export function createWorld(office: Office): World {
  const empty = buildOfficeSnapshot(createOfficeMachine(), 0);
  return {
    player: { tile: { ...office.spawn }, facing: 'down', moving: false, walkMs: 0 },
    creatures: empty.creatures.map((c) => ({ ...c, key: fixedInstanceId(c.id), tile: { ...office.seats[c.id] }, facing: 'down', visit: 'seated', idle: 'none', speech: null, monitorColor: monitorColorOf(c.state, c.toolName) })),
    idle: null,
    popup: null,
    snapshotSeq: 0,
    controller: empty.controller,
    modelMenu: null,
    notifications: { tier1: 0, tier2: 0, toast: 0, sound: 0 },
    banner: null,
    logView: null,
    cabinet: null,
  };
}

/**
 * Copies a snapshot onto the seats, keeping each creature's tile and facing, and lights each desk's monitor from it.
 * The Sonnet seat shows the longest-running live subagent, or the idle Sonnet when there is none; M4 gives every
 * subagent its own creature. A snapshot older than the one applied is ignored.
 */
export function applySnapshot(world: World, snapshot: OfficeSnapshot): void {
  if (snapshot.seq < world.snapshotSeq) return;
  const byInstance = new Map(snapshot.creatures.map((c) => [c.instanceId, c]));
  const subagent = snapshot.creatures.find((c) => c.subagent !== null);
  for (const creature of world.creatures) {
    const shown = (creature.id === 'sonnet' && subagent) || byInstance.get(fixedInstanceId(creature.id));
    if (shown) Object.assign(creature, shown, { monitorColor: monitorColorOf(shown.state, shown.toolName) });
  }
  world.controller = snapshot.controller;
  world.snapshotSeq = snapshot.seq;
}

/** Inside the map, not solid, and nobody standing there. */
export function isWalkable(office: Office, tile: Tile, occupied: readonly Tile[]): boolean {
  const def = tileAt(office, tile);
  return def !== undefined && !def.solid && !occupied.some((o) => o.x === tile.x && o.y === tile.y);
}

/** Where the creatures that block the player stand: only those on their own seat, per `blocksPlayer`. */
const seatedTiles = (creatures: readonly Pick<Creature, 'visit' | 'idle' | 'tile'>[]): Tile[] => creatures.filter((c) => blocksPlayer(c.visit, c.idle)).map((c) => c.tile);

/** Where the player lands when stepping toward `facing`, or null when blocked (then the player only turns). */
export function stepTarget(office: Office, world: World, facing: Facing): Tile | null {
  const target = stepTile(world.player.tile, facing);
  return isWalkable(office, target, seatedTiles(world.creatures)) ? target : null;
}

/**
 * Moves the visits, then the idle walks, on by a tick and a step at most, and puts each creature where they have it:
 * a visit wins, then its idle state, then its seat facing down. Visitors and idle walkers avoid only the creatures that
 * sit, as the player does.
 */
export function tickCreatures(world: World, office: Office, visits: Visits, nowMs: number, rng: () => number): void {
  const place = () => {
    for (const c of world.creatures) {
      const visit = visits.get(c.key);
      const idle = world.idle?.creatures.get(c.key);
      c.tile = { ...(visit?.tile ?? idle?.tile ?? office.seats[c.id]) };
      c.facing = visit?.facing ?? idle?.facing ?? 'down';
      c.visit = visit?.state ?? 'seated';
      c.idle = visit ? 'none' : (idle?.mode ?? 'none');
    }
  };
  // A call that landed since the last frame has its visit already: place first, so it no longer counts as seated.
  place();
  // Among visitors M3's rule holds: `tickVisits` itself avoids one queued at its seat.
  const sitting = world.creatures.filter((c) => !visits.has(c.key));
  tickVisits(visits, { office, player: world.player.tile, seated: seatedTiles(sitting) }, nowMs);
  if (world.idle) {
    place();
    const inputs = new Map(world.creatures.map((c) => [c.key, { state: c.state, visiting: visits.has(c.key) }]));
    tickIdle(world.idle, inputs, { office, player: world.player.tile, seated: seatedTiles(world.creatures) }, nowMs, rng);
  }
  place();
}

/** Sheet column while walking. Starts on step_a so a single tap shows a step. */
export function walkFrame(walkMs: number): number {
  const tick = Math.floor((walkMs * WALK_FPS) / 1000);
  return WALK_SEQUENCE[(tick + 1) % WALK_SEQUENCE.length];
}

export function dumpState(world: World): OfficeStateDump {
  const { player } = world;
  return {
    player: { tile: { ...player.tile }, facing: player.facing, moving: player.moving, frame: player.moving ? walkFrame(player.walkMs) : 0 },
    creatures: world.creatures.map((c) => ({
      instanceId: c.instanceId,
      id: c.id,
      tile: { ...c.tile },
      facing: c.facing,
      state: c.state,
      quotaColor: QUOTA_COLOR[c.quota.status],
      remainingPct: c.quota.remainingPct,
      countdownSec: c.countdownSec,
      bubble: c.bubble,
      task: c.task,
      project: c.project,
      subagent: c.subagent && { ...c.subagent },
      visit: c.visit,
      speech: c.speech,
      monitorColor: c.monitorColor,
      idle: c.idle,
    })),
    idleThresholdMs: world.idle && Number.isFinite(world.idle.thresholdMs) ? world.idle.thresholdMs : null,
    popup: world.popup && {
      ...world.popup,
      subagent: world.popup.subagent && { ...world.popup.subagent },
      history: world.popup.history.map((entry) => ({ ...entry })),
    },
    snapshotSeq: world.snapshotSeq,
    controller: world.controller,
    modelMenu: world.modelMenu && { ...world.modelMenu, options: [...world.modelMenu.options] },
    notifications: { ...world.notifications },
    banner: world.banner && { ...world.banner },
    logView: world.logView && { ...world.logView },
    cabinet: world.cabinet && { ...world.cabinet },
  };
}
