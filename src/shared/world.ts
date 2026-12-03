import { tileAt, type Office } from './office.ts';
import { MODEL_IDS, type AgentState, type Facing, type ModelId, type OfficeStateDump, type Tile } from './types.ts';

export const STEP_MS = 200;
export const WALK_SEQUENCE = [0, 1, 0, 2] as const;
export const WALK_FPS = 8;

const DELTA: Readonly<Record<Facing, Tile>> = {
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
};

export interface Creature {
  id: ModelId;
  tile: Tile;
  facing: Facing;
  state: AgentState;
}

export interface World {
  player: { tile: Tile; facing: Facing; moving: boolean; walkMs: number };
  creatures: Creature[];
}

export function createWorld(office: Office): World {
  return {
    player: { tile: { ...office.spawn }, facing: 'down', moving: false, walkMs: 0 },
    creatures: MODEL_IDS.map((id) => ({ id, tile: { ...office.seats[id] }, facing: 'down', state: 'idle' })),
  };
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
    creatures: world.creatures.map((c) => ({ id: c.id, tile: { ...c.tile }, facing: c.facing, state: c.state })),
  };
}
