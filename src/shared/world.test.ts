import { describe, expect, it } from 'vitest';
import { OFFICE_ROWS, parseOffice } from './office.ts';
import type { Tile } from './types.ts';
import { createWorld, dumpState, isWalkable, stepTarget, walkFrame } from './world.ts';

const office = parseOffice(OFFICE_ROWS);
const find = (ch: string): Tile => {
  const y = OFFICE_ROWS.findIndex((row) => row.includes(ch));
  return { x: OFFICE_ROWS[y].indexOf(ch), y };
};

describe('isWalkable', () => {
  it('allows floor, spawn, door, pantry floor, and an empty seat', () => {
    for (const ch of ['.', '@', 'd', ',', 'o']) expect(isWalkable(office, find(ch), []), ch).toBe(true);
  });

  it('blocks walls, desks, the pantry counter, the cabinet, and the file icon', () => {
    for (const ch of ['#', 'D', 'K', 'C', 'f']) expect(isWalkable(office, find(ch), []), ch).toBe(false);
  });

  it('blocks tiles outside the map', () => {
    for (const tile of [{ x: -1, y: 5 }, { x: 20, y: 5 }, { x: 5, y: -1 }, { x: 9, y: 14 }]) {
      expect(isWalkable(office, tile, [])).toBe(false);
    }
  });

  it('blocks an occupied floor tile and frees it once nobody stands there', () => {
    const floor = find('.');
    expect(isWalkable(office, floor, [{ ...floor }])).toBe(false);
    expect(isWalkable(office, floor, [{ x: floor.x + 1, y: floor.y }])).toBe(true);
  });
});

describe('createWorld', () => {
  it('puts the player at spawn and the five creatures at their seats, idle and facing down', () => {
    const state = dumpState(createWorld(office));
    expect(state.player).toEqual({ tile: find('@'), facing: 'down', moving: false, frame: 0 });
    expect(state.creatures).toEqual([
      { id: 'opus', tile: find('o'), facing: 'down', state: 'idle' },
      { id: 'neon', tile: find('n'), facing: 'down', state: 'idle' },
      { id: 'hydrogen', tile: find('h'), facing: 'down', state: 'idle' },
      { id: 'grok', tile: find('g'), facing: 'down', state: 'idle' },
      { id: 'sonnet', tile: find('s'), facing: 'down', state: 'idle' },
    ]);
  });
});

describe('stepTarget', () => {
  it('returns the next tile when it is free', () => {
    const world = createWorld(office);
    expect(stepTarget(office, world, 'up')).toEqual({ x: world.player.tile.x, y: world.player.tile.y - 1 });
  });

  it('returns null against a wall', () => {
    const world = createWorld(office);
    world.player.tile = { x: 1, y: 8 };
    expect(stepTarget(office, world, 'left')).toBeNull();
  });

  it('returns null against a creature sitting on its seat', () => {
    const world = createWorld(office);
    const seat = find('n');
    world.player.tile = { x: seat.x + 1, y: seat.y };
    expect(stepTarget(office, world, 'left')).toBeNull();
  });
});

describe('walkFrame', () => {
  it('cycles 0,1,0,2 at 8 fps, starting on step_a', () => {
    const frames = [0, 125, 250, 375, 500, 625].map(walkFrame);
    expect(frames).toEqual([1, 0, 2, 0, 1, 0]);
  });

  it('reports the idle frame when the player is not moving', () => {
    const world = createWorld(office);
    world.player.walkMs = 10;
    expect(dumpState(world).player.frame).toBe(0);
    world.player.moving = true;
    expect(dumpState(world).player.frame).toBe(1);
  });
});
