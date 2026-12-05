import { describe, expect, it } from 'vitest';
import { OFFICE_ROWS, parseOffice } from './office.ts';
import { findNearbyWorkingCreature, inspectPopup, isAdjacentToTerminal } from './proximity.ts';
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

describe('inspectPopup', () => {
  const T0 = Date.parse('2026-12-04T01:00:00Z');
  const front = { x: seat.sonnet.x, y: seat.sonnet.y + 2 };

  it('describes the busy creature in front of the player, with its elapsed time, quota and newest result', () => {
    const world = standAt(front, 'up', { sonnet: 'verifying' });
    Object.assign(world.creatures.find((c) => c.id === 'sonnet')!, {
      instanceId: 'subagent:agent-1',
      commandPreview: 'npm test',
      toolName: 'Bash',
      task: 'Review the parser',
      startedAtEpochMs: T0,
      quota: { status: 'low', remainingPct: 7.5, bottleneckWindow: '5h', resetsAtEpochMs: null },
      history: [
        { ts: '2026-12-04T00:50:00Z', summary: 'older', outcome: 'done' },
        { ts: '2026-12-04T00:55:00Z', summary: 'newest', outcome: 'timed_out' },
      ],
      subagent: { agentId: 'agent-1', agentType: 'code-reviewer', actualModel: 'claude-sonnet-5' },
    });
    expect(inspectPopup(office, world, T0 + 65_400)).toEqual({
      instanceId: 'subagent:agent-1',
      id: 'sonnet',
      state: 'verifying',
      commandPreview: 'npm test',
      toolName: 'Bash',
      task: 'Review the parser',
      elapsedSec: 65,
      remainingPct: 7.5,
      subagent: { agentId: 'agent-1', agentType: 'code-reviewer', actualModel: 'claude-sonnet-5' },
      lastResult: { ts: '2026-12-04T00:55:00Z', summary: 'newest', outcome: 'timed_out' },
    });
  });

  it('is null away from busy creatures, and has no elapsed time or result before any', () => {
    expect(inspectPopup(office, standAt(front, 'up', {}), T0)).toBeNull();
    expect(inspectPopup(office, standAt(front, 'up', { sonnet: 'working' }), T0)).toMatchObject({ elapsedSec: null, lastResult: null });
  });
});

describe('isAdjacentToTerminal', () => {
  const { x, y } = office.terminal;

  it('is true on each of the four tiles next to the terminal', () => {
    for (const tile of [{ x, y: y - 1 }, { x: x - 1, y }, { x: x + 1, y }, { x, y: y + 1 }]) {
      expect(isAdjacentToTerminal(office, tile), JSON.stringify(tile)).toBe(true);
    }
  });

  it('is false diagonally, two tiles away, on the terminal itself, and at spawn', () => {
    for (const tile of [{ x: x - 1, y: y - 1 }, { x: x + 1, y: y - 1 }, { x, y: y - 2 }, { x: x - 2, y }, { x, y }, office.spawn]) {
      expect(isAdjacentToTerminal(office, tile), JSON.stringify(tile)).toBe(false);
    }
  });
});
