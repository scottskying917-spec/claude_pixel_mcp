import { tileAt, type Office } from './office.ts';
import { buildOfficeSnapshot, createOfficeMachine, fixedInstanceId } from './state-machine.ts';
import {
  QUOTA_COLOR,
  type ControllerId,
  type CreatureSnapshot,
  type Facing,
  type ModelMenuDump,
  type OfficeSnapshot,
  type OfficeStateDump,
  type PopupDump,
  type Tile,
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

/** What the state machine says about a creature, plus where the renderer has it. */
export type Creature = CreatureSnapshot & { tile: Tile; facing: Facing };

export interface World {
  player: { tile: Tile; facing: Facing; moving: boolean; walkMs: number };
  /** One per seat, in MODEL_IDS order. */
  creatures: Creature[];
  popup: PopupDump | null;
  snapshotSeq: number;
  controller: ControllerId;
  modelMenu: ModelMenuDump | null;
}

/** Everyone at their seat, idle, quota unknown: what an empty office machine reports. */
export function createWorld(office: Office): World {
  const empty = buildOfficeSnapshot(createOfficeMachine(), 0);
  return {
    player: { tile: { ...office.spawn }, facing: 'down', moving: false, walkMs: 0 },
    creatures: empty.creatures.map((c) => ({ ...c, tile: { ...office.seats[c.id] }, facing: 'down' })),
    popup: null,
    snapshotSeq: 0,
    controller: empty.controller,
    modelMenu: null,
  };
}

/**
 * Copies a snapshot onto the seats, keeping each creature's tile and facing. The Sonnet seat shows the
 * longest-running live subagent, or the idle Sonnet when there is none; M4 gives every subagent its own creature.
 * A snapshot older than the one applied is ignored.
 */
export function applySnapshot(world: World, snapshot: OfficeSnapshot): void {
  if (snapshot.seq < world.snapshotSeq) return;
  const byInstance = new Map(snapshot.creatures.map((c) => [c.instanceId, c]));
  const subagent = snapshot.creatures.find((c) => c.subagent !== null);
  for (const creature of world.creatures) {
    const shown = (creature.id === 'sonnet' && subagent) || byInstance.get(fixedInstanceId(creature.id));
    if (shown) Object.assign(creature, shown);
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

/** Where the player lands when stepping toward `facing`, or null when blocked (then the player only turns). */
export function stepTarget(office: Office, world: World, facing: Facing): Tile | null {
  const target = stepTile(world.player.tile, facing);
  return isWalkable(office, target, world.creatures.map((c) => c.tile)) ? target : null;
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
      commandPreview: c.commandPreview,
      task: c.task,
      project: c.project,
      subagent: c.subagent && { ...c.subagent },
    })),
    popup: world.popup && { ...world.popup },
    snapshotSeq: world.snapshotSeq,
    controller: world.controller,
    modelMenu: world.modelMenu && { ...world.modelMenu, options: [...world.modelMenu.options] },
  };
}
