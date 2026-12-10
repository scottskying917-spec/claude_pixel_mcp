import { describe, expect, it } from 'vitest';
import { OFFICE_HEIGHT, OFFICE_ROWS, OFFICE_WIDTH, parseOffice, tileAt } from './office.ts';
import { findInspectedCreature, inspectPopup, isAdjacentToBoard, isAdjacentToCabinet, isAdjacentToConsole, isAdjacentToFile, isAdjacentToTerminal, isByUpdateBox, noteSeenWaits } from './proximity.ts';
import type { ActivityState, Facing, ModelId, Tile } from './types.ts';
import { createWorld, dumpState, shownBubble, type World } from './world.ts';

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
const nearby = (world: World) => findInspectedCreature(office, world)?.id ?? null;

describe('findInspectedCreature', () => {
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

  it('shows an idle creature only while the player faces it (D6), so walking past its desk opens nothing', () => {
    expect(nearby(standAt({ x: seat.neon.x, y: seat.neon.y + 2 }, 'up', {}))).toBe('neon');
    expect(nearby(standAt({ x: seat.neon.x + 1, y: seat.neon.y }, 'left', {}))).toBe('neon');
    for (const facing of ['left', 'right', 'down'] as const) expect(nearby(standAt({ x: seat.neon.x, y: seat.neon.y + 2 }, facing, {})), facing).toBeNull();
    expect(nearby(standAt({ x: seat.neon.x + 1, y: seat.neon.y }, 'up', {}))).toBeNull();
  });

  it('prefers a faced idle creature over a busy one beside the player', () => {
    // In front of Neon's desk, facing it, with busy Hydrogen standing on the next tile to the right.
    const front = { x: seat.neon.x, y: seat.neon.y + 2 };
    const world = standAt(front, 'up', { hydrogen: 'working' });
    world.creatures.find((c) => c.id === 'hydrogen')!.tile = { x: front.x + 1, y: front.y };
    expect(nearby(world)).toBe('neon');
    world.player.facing = 'down';
    expect(nearby(world)).toBe('hydrogen');
  });

  it('ignores diagonals, and two tiles away without a desk between', () => {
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

  it('describes the busy creature in front of the player, with its elapsed time, quota, project and history newest first', () => {
    const world = standAt(front, 'up', { sonnet: 'verifying' });
    Object.assign(world.creatures.find((c) => c.id === 'sonnet')!, {
      instanceId: 'subagent:agent-1',
      task: '審查解析器',
      project: 'demo-office',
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
      look: 'sonnet',
      state: 'verifying',
      task: '審查解析器',
      elapsedSec: 65,
      remainingPct: 7.5,
      subagent: { agentId: 'agent-1', agentType: 'code-reviewer', actualModel: 'claude-sonnet-5' },
      project: 'demo-office',
      history: [
        { ts: '2026-12-04T00:55:00Z', summary: 'newest', outcome: 'timed_out' },
        { ts: '2026-12-04T00:50:00Z', summary: 'older', outcome: 'done' },
      ],
    });
  });

  it('copies the history, so changing a card cannot change the creature', () => {
    const world = standAt(front, 'up', { sonnet: 'working' });
    const creature = world.creatures.find((c) => c.id === 'sonnet')!;
    Object.assign(creature, { history: [{ ts: '2026-12-04T00:50:00Z', summary: 'kept', outcome: 'done' }] });
    const popup = inspectPopup(office, world, T0)!;
    popup.history[0].summary = 'changed';
    expect(creature.history[0].summary).toBe('kept');
  });

  it('describes an idle creature the player faces as idle, with no task', () => {
    expect(inspectPopup(office, standAt(front, 'up', {}), T0)).toMatchObject({ id: 'sonnet', state: 'idle', task: null, elapsedSec: null });
  });

  it('is null away from busy creatures, and has no elapsed time, project or history before any', () => {
    expect(inspectPopup(office, standAt(front, 'down', {}), T0)).toBeNull();
    expect(inspectPopup(office, standAt(front, 'up', { sonnet: 'working' }), T0)).toMatchObject({ elapsedSec: null, project: null, history: [] });
  });

  it('hands over a copy: the card cannot change the creature it describes', () => {
    const world = standAt(front, 'up', { sonnet: 'working' });
    const sonnet = world.creatures.find((c) => c.id === 'sonnet')!;
    sonnet.history = [{ ts: '2026-12-04T00:55:00Z', summary: 'only', outcome: 'done' }];
    inspectPopup(office, world, T0)!.history.pop();
    expect(sonnet.history).toHaveLength(1);
  });
});

describe('noteSeenWaits (12/10 第 3 點)', () => {
  const beside = { x: seat.neon.x + 1, y: seat.neon.y };
  const away = { x: seat.neon.x + 3, y: seat.neon.y + 3 };

  /** Room 1, the player at `tile`, Neon and Hydrogen waiting at their seats since `startedAt`. */
  function waiting(tile: Tile, startedAt = 1_000): World {
    const world = standAt(tile, 'down', {});
    world.room = 1;
    for (const c of world.creatures.filter((x) => x.id === 'neon' || x.id === 'hydrogen')) {
      Object.assign(c, { state: 'waiting_user', activityState: 'waiting_user', bubble: '!', startedAtEpochMs: startedAt });
    }
    return world;
  }
  const bubbleOf = (world: World, id: ModelId) => shownBubble(world, world.creatures.find((c) => c.id === id)!);
  /** One frame with the player on `tile`. */
  const frame = (world: World, tile: Tile) => {
    world.player.tile = tile;
    noteSeenWaits(office, world);
  };

  it("keeps the 「!」 while the player stands by, and takes it away once the player leaves; nobody else's goes", () => {
    const world = waiting(away);
    frame(world, beside);
    expect(bubbleOf(world, 'neon')).toBe('!');
    frame(world, beside);
    expect(bubbleOf(world, 'neon')).toBe('!');
    frame(world, away);
    expect(bubbleOf(world, 'neon')).toBeNull();
    expect(bubbleOf(world, 'hydrogen')).toBe('!');
    expect(dumpState(world).creatures.find((c) => c.id === 'neon')!.bubble).toBeNull();
  });

  it('counts the tile in front of the desk too', () => {
    const world = waiting(away);
    frame(world, { x: seat.neon.x, y: seat.neon.y + 2 });
    frame(world, away);
    expect(bubbleOf(world, 'neon')).toBeNull();
  });

  it('shows the 「!」 again for its next wait, which starts later', () => {
    const world = waiting(away);
    frame(world, beside);
    frame(world, away);
    const neon = world.creatures.find((c) => c.id === 'neon')!;
    Object.assign(neon, { state: 'working', activityState: 'working', bubble: null, startedAtEpochMs: 2_000 });
    frame(world, away);
    Object.assign(neon, { state: 'waiting_user', activityState: 'waiting_user', bubble: '!', startedAtEpochMs: 3_000 });
    frame(world, away);
    expect(bubbleOf(world, 'neon')).toBe('!');
  });

  it('a wait that ends while the player stands by leaves the next one alone', () => {
    const world = waiting(away);
    frame(world, beside);
    Object.assign(world.creatures.find((c) => c.id === 'neon')!, { startedAtEpochMs: 3_000 });
    frame(world, beside);
    expect(bubbleOf(world, 'neon')).toBe('!');
  });

  it('sees nothing on a visit: a creature that walked over to the player is not at its seat', () => {
    const world = waiting(away);
    const neon = world.creatures.find((c) => c.id === 'neon')!;
    Object.assign(neon, { visit: 'talking', tile: { x: away.x - 1, y: away.y } });
    frame(world, away);
    Object.assign(neon, { visit: 'seated', tile: { ...seat.neon } });
    frame(world, away);
    expect(bubbleOf(world, 'neon')).toBe('!');
  });

  it('a visit that starts while the player stands by the seat sees nothing; walking off once it is back does', () => {
    const world = waiting(away);
    frame(world, beside);
    const neon = world.creatures.find((c) => c.id === 'neon')!;
    Object.assign(neon, { visit: 'going', tile: { x: beside.x, y: beside.y - 1 } });
    frame(world, beside);
    Object.assign(neon, { visit: 'talking' });
    frame(world, beside);
    Object.assign(neon, { visit: 'seated', tile: { ...seat.neon } });
    frame(world, beside);
    expect(bubbleOf(world, 'neon')).toBe('!');
    frame(world, away);
    expect(bubbleOf(world, 'neon')).toBeNull();
  });

  it('a quota running out while the player stands by hides nothing for good: back from 0, the 「!」 is up again', () => {
    const world = waiting(away);
    frame(world, beside);
    const neon = world.creatures.find((c) => c.id === 'neon')!;
    Object.assign(neon, { state: 'exhausted', bubble: null });
    frame(world, beside);
    Object.assign(neon, { state: 'waiting_user', bubble: '!' });
    frame(world, beside);
    expect(bubbleOf(world, 'neon')).toBe('!');
  });

  it("forgets the current room's seen waits that ended and those of creatures gone, never another room's", () => {
    const world = waiting(away);
    world.seenWaits.set('2|model:neon', 1_000);
    frame(world, beside);
    frame(world, away);
    expect([...world.seenWaits.keys()].sort()).toEqual(['1|model:neon', '2|model:neon']);
    Object.assign(world.creatures.find((c) => c.id === 'neon')!, { state: 'working', activityState: 'working', bubble: null, startedAtEpochMs: 2_000 });
    world.seenWaits.set('1|subagent:gone', 500);
    frame(world, away);
    expect([...world.seenWaits.keys()]).toEqual(['2|model:neon']);
  });

  it('keeps each room apart: a room left while the player stood by is seen there only', () => {
    const world = waiting(away);
    frame(world, beside);
    world.room = 2;
    frame(world, away);
    expect(bubbleOf(world, 'neon')).toBe('!');
    world.room = 1;
    expect(bubbleOf(world, 'neon')).toBeNull();
  });
});

describe('isByUpdateBox', () => {
  const { x, y } = office.updateBox;

  it('is true next to the box, and on it (the box can show up under a player standing there)', () => {
    for (const tile of [{ x, y: y - 1 }, { x: x - 1, y }, { x: x + 1, y }, { x, y }]) expect(isByUpdateBox(office, tile), JSON.stringify(tile)).toBe(true);
  });

  it('is false diagonally, two tiles away, and at spawn', () => {
    for (const tile of [{ x: x - 1, y: y - 1 }, { x: x + 1, y: y - 1 }, { x, y: y - 2 }, { x: x + 2, y }, office.spawn]) expect(isByUpdateBox(office, tile), JSON.stringify(tile)).toBe(false);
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

describe('isAdjacentToConsole (12/9 第 4 點)', () => {
  const { x, y } = office.console;

  it('is true beside the control panel only, never diagonally, on it, or beside the terminal', () => {
    for (const tile of [{ x, y: y - 1 }, { x: x - 1, y }, { x: x + 1, y }]) expect(isAdjacentToConsole(office, tile), JSON.stringify(tile)).toBe(true);
    for (const tile of [{ x: x - 1, y: y - 1 }, { x, y }, { x: x - 2, y }, { x: office.terminal.x + 1, y: office.terminal.y }, office.spawn]) {
      expect(isAdjacentToConsole(office, tile), JSON.stringify(tile)).toBe(false);
    }
  });
});

describe('isAdjacentToFile and isAdjacentToCabinet', () => {
  const t = (x: number, y: number) => ({ x, y });

  it('the file icon opens from its two floor neighbours only', () => {
    for (const tile of [t(14, 1), t(15, 2)]) expect(isAdjacentToFile(office, tile), JSON.stringify(tile)).toBe(true);
    for (const tile of [t(13, 1), t(14, 2), t(16, 2), t(15, 1), office.spawn]) expect(isAdjacentToFile(office, tile), JSON.stringify(tile)).toBe(false);
  });

  it('the cabinet opens from the floor below either drawer and from its right', () => {
    for (const tile of [t(16, 2), t(17, 2), t(18, 1)]) expect(isAdjacentToCabinet(office, tile), JSON.stringify(tile)).toBe(true);
    for (const tile of [t(15, 2), t(14, 1), t(18, 2), office.spawn]) expect(isAdjacentToCabinet(office, tile), JSON.stringify(tile)).toBe(false);
  });

  it('no tile the player can stand on opens both', () => {
    for (let y = 0; y < OFFICE_HEIGHT; y++) {
      for (let x = 0; x < OFFICE_WIDTH; x++) {
        if (tileAt(office, t(x, y))?.solid) continue;
        expect(isAdjacentToFile(office, t(x, y)) && isAdjacentToCabinet(office, t(x, y)), `${x},${y}`).toBe(false);
      }
    }
  });
});

describe('isAdjacentToBoard (M8)', () => {
  const t = (x: number, y: number) => ({ x, y });

  it('the board opens from the floor below either half and from its sides, never from the file icon or cabinet', () => {
    for (const tile of [t(9, 2), t(10, 2), t(8, 1), t(11, 1)]) expect(isAdjacentToBoard(office, tile), JSON.stringify(tile)).toBe(true);
    for (const tile of [t(8, 2), t(11, 2), t(9, 3), office.spawn]) expect(isAdjacentToBoard(office, tile), JSON.stringify(tile)).toBe(false);
    for (let y = 0; y < OFFICE_HEIGHT; y++) {
      for (let x = 0; x < OFFICE_WIDTH; x++) {
        if (!isAdjacentToBoard(office, t(x, y))) continue;
        expect(isAdjacentToFile(office, t(x, y)) || isAdjacentToCabinet(office, t(x, y)) || isAdjacentToTerminal(office, t(x, y)), `${x},${y}`).toBe(false);
      }
    }
  });
});
