import { describe, expect, it } from 'vitest';
import { OFFICE_ROWS, parseOffice } from './office.ts';
import { findNearbyWorkingCreature } from './proximity.ts';
import type { ActivityState, Facing, ModelId, Tile } from './types.ts';
import { createWorld, type World } from './world.ts';

const office = parseOffice(OFFICE_ROWS);

/** A world with the player at `tile`, facing `facing`, and the named creatures busy. */
function standAt(tile: Tile, facing: Facing, busy: Partial<Record<ModelId, ActivityState>>): World {
  const world = createWorld(office);
  world.player.tile = tile;
  world.player.facing = facing;
  for (const c of world.creatures) {
    const state = busy[c.id];
    if (state) Object.assign(c, { state, activityState: state });
  }
  return world;
}

const seat = office.seats;
const nearby = (world: World) => findNearbyWorkingCreature(office, world)?.id ?? null;

describe('findNearbyWorkingCreature', () => {
  it('finds a working creature on the next tile', () => {
    expect(nearby(standAt({ x: seat.neon.x + 1, y: seat.neon.y }, 'left', { neon: 'working' }))).toBe('neon');
    expect(nearby(standAt({ x: seat.neon.x, y: seat.neon.y - 1 }, 'down', { neon: 'verifying' }))).toBe('neon');
  });

  it('finds it from the tile in front of its desk', () => {
    const front = { x: seat.neon.x, y: seat.neon.y + 2 };
    expect(office.rows[seat.neon.y + 1][seat.neon.x]).toBe('D');
    expect(nearby(standAt(front, 'up', { neon: 'working' }))).toBe('neon');
    expect(nearby(standAt(front, 'down', { neon: 'waiting_user' }))).toBe('neon');
  });

  it('ignores idle creatures, diagonals, and two tiles away without a desk between', () => {
    expect(nearby(standAt({ x: seat.neon.x, y: seat.neon.y + 2 }, 'up', {}))).toBeNull();
    expect(nearby(standAt({ x: seat.neon.x + 1, y: seat.neon.y + 1 }, 'left', { neon: 'working' }))).toBeNull();
    expect(nearby(standAt({ x: seat.neon.x + 2, y: seat.neon.y }, 'left', { neon: 'working' }))).toBeNull();
    expect(nearby(standAt({ x: seat.neon.x, y: seat.neon.y + 3 }, 'up', { neon: 'working' }))).toBeNull();
  });

  it('prefers the creature the player faces, then the one next door over the one across a desk', () => {
    // Player in front of Neon's desk, Hydrogen standing on the next tile to the right.
    const front = { x: seat.neon.x, y: seat.neon.y + 2 };
    const withHydrogenBeside = (facing: Facing) => {
      const world = standAt(front, facing, { neon: 'working', hydrogen: 'working' });
      world.creatures.find((c) => c.id === 'hydrogen')!.tile = { x: front.x + 1, y: front.y };
      return nearby(world);
    };
    expect(withHydrogenBeside('up')).toBe('neon');
    expect(withHydrogenBeside('right')).toBe('hydrogen');
    expect(withHydrogenBeside('down')).toBe('hydrogen');
  });

  it('counts a busy creature whose quota is exhausted, by its activity', () => {
    const world = standAt({ x: seat.grok.x, y: seat.grok.y + 2 }, 'up', { grok: 'working' });
    world.creatures.find((c) => c.id === 'grok')!.state = 'exhausted';
    expect(nearby(world)).toBe('grok');
  });
});
