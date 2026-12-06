import { describe, expect, it } from 'vitest';
import { DEMO_HOME, permissionRequest, preToolUse, stop, subagentStart, subagentStop } from '../../fixtures/hook-payloads.ts';
import { hookPayloadToPixelEvent } from './model-detector.ts';
import { OFFICE_ROWS, parseOffice } from './office.ts';
import type { QuotaInputs } from './quota-normalizer.ts';
import { applyPixelEvent, buildOfficeSnapshot, createOfficeMachine, fixedInstanceId, setController, setQuotas } from './state-machine.ts';
import { createIdle } from './idle.ts';
import { STEP_MS } from './motion.ts';
import { MODEL_IDS, type ModelId, type Tile } from './types.ts';
import { callVisitor, type Visits } from './visits.ts';
import { applySnapshot, createWorld, dumpState, isWalkable, stepTarget, tickCreatures, walkFrame, type World } from './world.ts';

const office = parseOffice(OFFICE_ROWS);
const NO_QUOTA_INPUTS: QuotaInputs = { statusline: null, agyUsage: null, stateQuota: null };
const find = (ch: string): Tile => {
  const y = OFFICE_ROWS.findIndex((row) => row.includes(ch));
  return { x: OFFICE_ROWS[y].indexOf(ch), y };
};

describe('isWalkable', () => {
  it('allows floor, spawn, door, pantry floor, and an empty seat', () => {
    for (const ch of ['.', '@', 'd', ',', 'o']) expect(isWalkable(office, find(ch), []), ch).toBe(true);
  });

  it('blocks walls, desks, the pantry counter, the cabinet, the file icon, and the terminal', () => {
    for (const ch of ['#', 'D', 'K', 'C', 'f', 'T']) expect(isWalkable(office, find(ch), []), ch).toBe(false);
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
  it('puts the player at spawn and the five creatures at their seats, idle, seated and facing down', () => {
    const state = dumpState(createWorld(office));
    expect(state.player).toEqual({ tile: find('@'), facing: 'down', moving: false, frame: 0 });
    const idle = { state: 'idle', quotaColor: 'gray', remainingPct: null, countdownSec: null, bubble: null, task: null, project: null, subagent: null, visit: 'seated', speech: null, monitorColor: 'off', idle: 'none' };
    expect(state.creatures).toEqual([
      { instanceId: 'model:opus', id: 'opus', tile: find('o'), facing: 'down', ...idle },
      { instanceId: 'model:neon', id: 'neon', tile: find('n'), facing: 'down', ...idle },
      { instanceId: 'model:hydrogen', id: 'hydrogen', tile: find('h'), facing: 'down', ...idle },
      { instanceId: 'model:grok', id: 'grok', tile: find('g'), facing: 'down', ...idle },
      { instanceId: 'model:sonnet', id: 'sonnet', tile: find('s'), facing: 'down', ...idle },
    ]);
    expect(state.popup).toBeNull();
    expect(state.snapshotSeq).toBe(0);
    expect(state.controller).toBe('claude');
    expect(state.modelMenu).toBeNull();
  });

  it('starts with no call counted, no banner, and the log and the cabinet closed', () => {
    const state = dumpState(createWorld(office));
    expect(state.notifications).toEqual({ tier1: 0, tier2: 0, toast: 0, sound: 0 });
    expect([state.banner, state.logView, state.cabinet]).toEqual([null, null, null]);
  });
});

describe('applySnapshot', () => {
  const T0 = Date.parse('2026-12-04T01:00:00Z');
  const at = (sec: number) => new Date(T0 + sec * 1000);
  const hook = (sec: number, payload: Record<string, unknown>) => hookPayloadToPixelEvent(payload, at(sec), DEMO_HOME)!;

  function busyOffice() {
    const machine = createOfficeMachine();
    setQuotas(machine, { ...machine.quotas, grok: { status: 'exhausted', remainingPct: 0, bottleneckWindow: 'state_md', resetsAtEpochMs: T0 + 90_000 } }, T0);
    applyPixelEvent(machine, hook(0, permissionRequest('Bash', { command: 'rm -rf build' })));
    applyPixelEvent(machine, hook(1, subagentStart('agent-a1', 'Explore')));
    applyPixelEvent(machine, hook(2, subagentStart('agent-b2', 'Plan')));
    return machine;
  }

  it('dumps a copy of the card, so changing a dump cannot change the world', () => {
    const world = createWorld(office);
    world.popup = {
      instanceId: 'subagent:agent-1',
      id: 'sonnet',
      state: 'working',
      task: '審查解析器',
      elapsedSec: null,
      remainingPct: null,
      subagent: { agentId: 'agent-1', agentType: 'code-reviewer', actualModel: null },
      project: null,
      history: [{ ts: '2026-12-04T00:50:00Z', summary: 'kept', outcome: 'done' }],
    };
    const dump = dumpState(world);
    dump.popup!.history[0].summary = 'changed';
    dump.popup!.subagent!.agentId = 'changed';
    expect(world.popup.history[0].summary).toBe('kept');
    expect(world.popup.subagent!.agentId).toBe('agent-1');
  });

  it('copies state onto the seats and keeps tiles and facing', () => {
    const world = createWorld(office);
    world.creatures[0].facing = 'left';
    const machine = busyOffice();
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 30_000));
    const dump = dumpState(world);
    expect(dump.snapshotSeq).toBe(machine.seq);
    expect(dump.creatures[0]).toMatchObject({ instanceId: 'model:opus', tile: find('o'), facing: 'left', state: 'waiting_user', bubble: '!', task: '等你核准' });
    expect(dump.creatures[3]).toMatchObject({ id: 'grok', state: 'exhausted', quotaColor: 'red', remainingPct: 0, countdownSec: 60 });
  });

  it('seats the longest-running subagent at the Sonnet desk, and the idle Sonnet once all leave', () => {
    const world = createWorld(office);
    const machine = busyOffice();
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 3_000));
    expect(dumpState(world).creatures[4]).toMatchObject({
      instanceId: 'subagent:agent-a1',
      id: 'sonnet',
      tile: find('s'),
      state: 'working',
      subagent: { agentId: 'agent-a1', agentType: 'Explore', actualModel: null },
    });
    applyPixelEvent(machine, hook(4, subagentStop('agent-a1', 'Explore')));
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 5_000));
    expect(dumpState(world).creatures[4].instanceId).toBe('subagent:agent-b2');
    applyPixelEvent(machine, hook(6, subagentStop('agent-b2', 'Plan')));
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 7_000));
    expect(dumpState(world).creatures[4]).toMatchObject({ instanceId: 'model:sonnet', state: 'idle', subagent: null });
    expect(world.creatures).toHaveLength(5);
  });

  it('keeps each creature keyed model:<id> while the Sonnet seat switches the subagent it shows', () => {
    const world = createWorld(office);
    const keys = () => world.creatures.map((c) => c.key);
    const fixed = ['model:opus', 'model:neon', 'model:hydrogen', 'model:grok', 'model:sonnet'];
    expect(keys()).toEqual(fixed);
    const machine = busyOffice();
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 3_000));
    expect([world.creatures[4].instanceId, keys()]).toEqual(['subagent:agent-a1', fixed]);
    applyPixelEvent(machine, hook(4, subagentStop('agent-a1', 'Explore')));
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 5_000));
    expect([world.creatures[4].instanceId, keys()]).toEqual(['subagent:agent-b2', fixed]);
  });

  it("lights each desk's monitor from the creature shown there: the tool, a subagent's own state, off when idle or exhausted", () => {
    const world = createWorld(office);
    const machine = busyOffice();
    applyPixelEvent(machine, hook(3, preToolUse('Bash', { command: 'npx vitest run' }, 't1', { agent_id: 'agent-a1', agent_type: 'verifier' })));
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 4_000));
    // Opus waits on approval for a Bash call; the Sonnet desk shows the verifying subagent; Grok's quota is out.
    expect(dumpState(world).creatures.map((c) => [c.id, c.monitorColor])).toEqual([
      ['opus', 'orange'],
      ['neon', 'off'],
      ['hydrogen', 'off'],
      ['grok', 'off'],
      ['sonnet', 'green'],
    ]);
  });

  it('keeps the monitor on the desk with its colour while the creature visits the player', () => {
    const world = createWorld(office);
    const machine = busyOffice();
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 3_000));
    Object.assign(world.creatures[0], { tile: { x: 9, y: 10 }, visit: 'talking', speech: '找你！' });
    applyPixelEvent(machine, hook(4, permissionRequest('Bash', { command: 'rm -rf dist' })));
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 5_000));
    expect(dumpState(world).creatures[0]).toMatchObject({ visit: 'talking', state: 'waiting_user', monitorColor: 'orange' });
  });

  it('ignores a snapshot older than the one shown', () => {
    const world = createWorld(office);
    const machine = busyOffice();
    const old = buildOfficeSnapshot(machine, T0 + 3_000);
    applyPixelEvent(machine, hook(4, stop()));
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 5_000));
    applySnapshot(world, old);
    expect(dumpState(world).creatures[0].state).toBe('idle');
  });

  it('carries the controller, and an older snapshot never brings the previous one back', () => {
    const world = createWorld(office);
    const machine = createOfficeMachine();
    const old = buildOfficeSnapshot(machine, T0);
    setController(machine, 'agy:claude-opus-5-5-high', NO_QUOTA_INPUTS, T0);
    applySnapshot(world, buildOfficeSnapshot(machine, T0 + 1_000));
    expect(dumpState(world).controller).toBe('agy:claude-opus-5-5-high');
    applySnapshot(world, old);
    expect(dumpState(world).controller).toBe('agy:claude-opus-5-5-high');
  });
});

describe('dumpState modelMenu', () => {
  it('reports the open menu as a copy the caller cannot change the world through', () => {
    const world = createWorld(office);
    world.modelMenu = { open: true, selectedIndex: 1, selectedController: 'agy:claude-opus-5-5-high', options: ['claude', 'agy:claude-opus-5-5-high'], busy: false, error: null };
    const dump = dumpState(world);
    expect(dump.modelMenu).toEqual(world.modelMenu);
    dump.modelMenu!.options.push('claude');
    expect(world.modelMenu.options).toHaveLength(2);
  });
});

describe('stepTarget', () => {
  it('walks through a creature visiting the player, but not through one queued at its seat', () => {
    const world = createWorld(office);
    const neon = world.creatures.find((c) => c.id === 'neon')!;
    world.player.tile = { x: 9, y: 8 };
    neon.tile = { x: 9, y: 7 };
    for (const visit of ['going', 'talking', 'returning'] as const) {
      neon.visit = visit;
      expect(stepTarget(office, world, 'up'), visit).toEqual({ x: 9, y: 7 });
    }
    neon.visit = 'queued';
    expect(stepTarget(office, world, 'up')).toBeNull();
  });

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

describe('stepTarget and idle creatures', () => {
  it('walks through a creature out of its seat, in the pantry or on its way, but not through a dozing one', () => {
    const world = createWorld(office);
    const neon = world.creatures.find((c) => c.id === 'neon')!;
    const seat = find('n');
    const above = { x: seat.x, y: seat.y - 1 };
    world.player.tile = { x: seat.x + 1, y: above.y };
    for (const idle of ['to_pantry', 'at_pantry', 'returning'] as const) {
      Object.assign(neon, { idle, tile: above });
      expect(stepTarget(office, world, 'left'), idle).toEqual(above);
    }
    world.player.tile = { x: seat.x + 1, y: seat.y };
    Object.assign(neon, { idle: 'dozing', tile: seat });
    expect(stepTarget(office, world, 'left')).toBeNull();
  });
});

describe('tickCreatures', () => {
  const READY = Date.parse('2026-12-06T09:00:00Z');
  const THRESHOLD = 1_000;
  const DOZE = () => 0.1;
  const PANTRY = () => 0.9;
  const creature = (world: World, id: ModelId) => world.creatures.find((c) => c.id === id)!;
  const idleWorld = () => {
    const world = createWorld(office);
    world.idle = createIdle(office, READY, THRESHOLD);
    return world;
  };
  /** Ticks every STEP_MS from `fromMs` up to `toMs`. */
  const run = (world: World, visits: Visits, rng: () => number, fromMs: number, toMs: number) => {
    for (let ms = fromMs; ms <= toMs; ms += STEP_MS) tickCreatures(world, office, visits, ms, rng);
  };

  it('keeps everyone at their seat before the window is ready, when there is no idle state yet', () => {
    const world = createWorld(office);
    run(world, new Map(), PANTRY, READY, READY + 60_000);
    for (const c of world.creatures) expect(c).toMatchObject({ tile: office.seats[c.id], facing: 'down', visit: 'seated', idle: 'none' });
  });

  it('puts a creature where its idle state has it: dozing on its seat, or on the way to and in the pantry, facing the counter', () => {
    const dozing = idleWorld();
    run(dozing, new Map(), DOZE, READY, READY + THRESHOLD);
    for (const c of dozing.creatures) expect(c).toMatchObject({ tile: office.seats[c.id], facing: 'down', visit: 'seated', idle: 'dozing' });

    const world = idleWorld();
    tickCreatures(world, office, new Map(), READY + THRESHOLD, PANTRY);
    const opus = creature(world, 'opus');
    const own = world.idle!.creatures.get('model:opus')!;
    expect(opus.idle).toBe('to_pantry');
    expect(opus.tile).not.toEqual(office.seats.opus);
    expect([opus.tile, opus.facing]).toEqual([own.tile, own.facing]);
    run(world, new Map(), PANTRY, READY + THRESHOLD + STEP_MS, READY + THRESHOLD + 40 * STEP_MS);
    expect(opus).toMatchObject({ idle: 'at_pantry', facing: 'up', visit: 'seated' });
    expect(office.pantry).toContainEqual(opus.tile);
  });

  it('tells the idle state what each creature does: new work walks a pantry creature back and wakes a dozer', () => {
    const world = idleWorld();
    const picks = [0.9, 0.1, 0.9, 0.9, 0.9];
    run(world, new Map(), () => picks.shift() ?? 0.9, READY, READY + THRESHOLD + 40 * STEP_MS);
    expect([creature(world, 'opus').idle, creature(world, 'neon').idle]).toEqual(['at_pantry', 'dozing']);
    creature(world, 'opus').state = 'working';
    creature(world, 'neon').state = 'working';
    const now = READY + THRESHOLD + 41 * STEP_MS;
    tickCreatures(world, office, new Map(), now, PANTRY);
    expect([creature(world, 'opus').idle, creature(world, 'neon').idle]).toEqual(['returning', 'none']);
    run(world, new Map(), PANTRY, now + STEP_MS, now + 40 * STEP_MS);
    expect(creature(world, 'opus')).toMatchObject({ tile: office.seats.opus, facing: 'down', idle: 'none' });
  });

  it('a visit wins: a creature called from the pantry stands where its visit has it, and its idle mode is none', () => {
    const world = idleWorld();
    const visits: Visits = new Map();
    run(world, visits, PANTRY, READY, READY + THRESHOLD + 40 * STEP_MS);
    const opus = creature(world, 'opus');
    const inPantry = { ...opus.tile };
    expect(opus.idle).toBe('at_pantry');
    const now = READY + THRESHOLD + 41 * STEP_MS;
    callVisitor(visits, { id: 'model:opus', tier: 1, seat: office.seats.opus, from: inPantry }, now);
    tickCreatures(world, office, visits, now, PANTRY);
    const visit = visits.get('model:opus')!;
    expect(opus).toMatchObject({ visit: 'going', idle: 'none', tile: visit.tile, facing: visit.facing });
    expect(Math.abs(opus.tile.x - inPantry.x) + Math.abs(opus.tile.y - inPantry.y)).toBe(1);
  });

  it("the seated list follows blocksPlayer: a visitor may stand on the seat of a creature in the pantry, never on a dozing one's", () => {
    // The player between Opus's and Neon's seats: Hydrogen, called, reaches Neon's seat first unless Neon sits there.
    const endsOn = (rng: () => number) => {
      const world = idleWorld();
      const visits: Visits = new Map();
      world.player.tile = { x: 7, y: 4 };
      // Only Neon idles: the others' clocks start a minute later.
      for (const id of MODEL_IDS) if (id !== 'neon') world.idle!.creatures.get(fixedInstanceId(id))!.sinceMs = READY + 60_000;
      run(world, visits, rng, READY, READY + THRESHOLD + 40 * STEP_MS);
      const now = READY + THRESHOLD + 41 * STEP_MS;
      callVisitor(visits, { id: 'model:hydrogen', tier: 2, seat: office.seats.hydrogen }, now);
      run(world, visits, rng, now, now + 20 * STEP_MS);
      expect(creature(world, 'hydrogen').visit).toBe('talking');
      return [creature(world, 'neon').idle, creature(world, 'hydrogen').tile];
    };
    expect(endsOn(PANTRY)).toEqual(['at_pantry', office.seats.neon]);
    const [idle, tile] = endsOn(DOZE);
    expect(idle).toBe('dozing');
    expect(tile).not.toEqual(office.seats.neon);
  });
});

describe('dumpState idle', () => {
  it("reports each creature's idle mode, and the threshold the renderer runs with: null for never", () => {
    const world = createWorld(office);
    expect(dumpState(world).idleThresholdMs).toBeNull();
    world.idle = createIdle(office, 0, Infinity);
    expect(dumpState(world).idleThresholdMs).toBeNull();
    world.idle = createIdle(office, 0, 1_500);
    expect(dumpState(world).idleThresholdMs).toBe(1_500);
    world.creatures[1].idle = 'dozing';
    expect(dumpState(world).creatures.map((c) => c.idle)).toEqual(['none', 'dozing', 'none', 'none', 'none']);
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
