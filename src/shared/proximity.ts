import { tileAt, type Office } from './office.ts';
import type { Tile } from './types.ts';
import { stepTile, type Creature, type World } from './world.ts';

const sameTile = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;

/**
 * How the player can reach `creature`: on the next tile, or across a desk in a straight line (a seated creature's
 * desk sits between it and the player standing in front). Null when neither.
 */
function reach(office: Office, player: Tile, creature: Tile): { across: Tile | null } | null {
  const dx = creature.x - player.x;
  const dy = creature.y - player.y;
  const distance = Math.abs(dx) + Math.abs(dy);
  if (distance === 1) return { across: null };
  if (distance !== 2 || (dx !== 0 && dy !== 0)) return null;
  const middle = { x: player.x + dx / 2, y: player.y + dy / 2 };
  return tileAt(office, middle)?.kind === 'desk' ? { across: middle } : null;
}

/**
 * The busy creature the player stands by, for the inspect popup. A creature the player faces wins,
 * then a next-door one over one across a desk, then map order. Idle creatures never qualify.
 */
export function findNearbyWorkingCreature(office: Office, world: World): Creature | null {
  const { tile, facing } = world.player;
  const faced = stepTile(tile, facing);
  let best: { creature: Creature; rank: number } | null = null;
  for (const creature of world.creatures) {
    if (creature.activityState === 'idle') continue;
    const r = reach(office, tile, creature.tile);
    if (!r) continue;
    const facesIt = sameTile(faced, r.across ?? creature.tile);
    const rank = (facesIt ? 0 : 2) + (r.across ? 1 : 0);
    if (!best || rank < best.rank) best = { creature, rank };
  }
  return best?.creature ?? null;
}
