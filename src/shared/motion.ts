/**
 * Walking on the tile grid: how long a step takes and where it lands. A leaf module, so the world, the visits and the
 * idle logic can all use it without importing each other.
 */
import type { Facing, Tile } from './types.ts';

/** One tile of walking, for the player and every creature. */
export const STEP_MS = 200;

const DELTA: Readonly<Record<Facing, Tile>> = {
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
};

export function stepTile(tile: Tile, facing: Facing): Tile {
  return { x: tile.x + DELTA[facing].x, y: tile.y + DELTA[facing].y };
}
