import { monitorColorOf } from './monitor.ts';
import { tileAt, type Office } from './office.ts';
import { buildOfficeSnapshot, createOfficeMachine, fixedInstanceId } from './state-machine.ts';
import {
  QUOTA_COLOR,
  type BannerDump,
  type CabinetViewDump,
  type ControllerId,
  type CreatureSnapshot,
  type Facing,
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

export const STEP_MS = 200;
export const WALK_SEQUENCE = [0, 1, 0, 2] as const;
export const WALK_FPS = 8;

const DELTA: Readonly<Record<Facing, Tile>> = {
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
};

/**
 * What the state machine says about a creature, plus where the renderer has it, how its visit to the player goes, and
 * the colour of the monitor on its desk.
 */
export type Creature = CreatureSnapshot & { tile: Tile; facing: Facing; visit: VisitState; speech: string | null; monitorColor: MonitorColor };

export interface World {
  player: { tile: Tile; facing: Facing; moving: boolean; walkMs: number };
  /** One per seat, in MODEL_IDS order. */
  creatures: Creature[];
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
    creatures: empty.creatures.map((c) => ({ ...c, tile: { ...office.seats[c.id] }, facing: 'down', visit: 'seated', speech: null, monitorColor: monitorColorOf(c.state, c.toolName) })),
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

export function stepTile(tile: Tile, facing: Facing): Tile {
  return { x: tile.x + DELTA[facing].x, y: tile.y + DELTA[facing].y };
}

/** Inside the map, not solid, and nobody standing there. */
export function isWalkable(office: Office, tile: Tile, occupied: readonly Tile[]): boolean {
  const def = tileAt(office, tile);
  return def !== undefined && !def.solid && !occupied.some((o) => o.x === tile.x && o.y === tile.y);
}

/** Creatures at their seats block the player; one out on a visit does not (M3 D5), so it never traps the player. */
const BLOCKS_PLAYER: ReadonlySet<VisitState> = new Set(['seated', 'queued']);

/** Where the player lands when stepping toward `facing`, or null when blocked (then the player only turns). */
export function stepTarget(office: Office, world: World, facing: Facing): Tile | null {
  const target = stepTile(world.player.tile, facing);
  const blocking = world.creatures.filter((c) => BLOCKS_PLAYER.has(c.visit)).map((c) => c.tile);
  return isWalkable(office, target, blocking) ? target : null;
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
    })),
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
