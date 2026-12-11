import { describe, expect, it } from 'vitest';
import { DEMO_HOME, permissionRequest, preToolUse, stop, subagentStart, subagentStop } from '../../fixtures/hook-payloads.ts';
import { hookPayloadToPixelEvent } from './model-detector.ts';
import { OFFICE_ROWS, parseOffice } from './office.ts';
import type { QuotaInputs } from './quota-normalizer.ts';
import { applyPixelEvent, buildOfficeSnapshot, createOfficeMachine, fixedInstanceId, setController, setQuotas, tickTimeouts } from './state-machine.ts';
import { inspectPopup } from './proximity.ts';
import { createIdle } from './idle.ts';
import { STEP_MS } from './motion.ts';
import { MODEL_IDS, type ModelId, type ModelMenuDump, type OfficeSnapshot, type PopupDump, type RoomSnapshot, type Tile } from './types.ts';
import { callVisitor, type Visits } from './visits.ts';
import { BUILT_IN_TEMPLATES } from './workflow.ts';
import { answerFindMe, applySnapshot, assignSpots, changesRoom, createWorld, dumpState, enterRoom, isWalkable, stepTarget, tickCreatures, walkFrame, type RoomLayouts, type World } from './world.ts';

const office = parseOffice(OFFICE_ROWS);
const NO_QUOTA_INPUTS: QuotaInputs = { statusline: null, agyUsage: null, stateQuota: null, codexUsage: null };
/** A room's tab as main lists it, quiet unless told otherwise. */
const room = (id: number, name: string | null, fields: Partial<RoomSnapshot> = {}): RoomSnapshot => ({ id, name, color: null, current: false, pinned: false, sessions: 0, busy: 0, findMe: 0, attention: false, ...fields });
/** The machine's snapshot in an office of one room, or of `rooms` when given, as main sends it. */
const snapshotOf = (machine: Parameters<typeof buildOfficeSnapshot>[0], nowMs: number, rooms: RoomSnapshot[] = [room(1, 'demo-office', { current: true })]): OfficeSnapshot => ({ ...buildOfficeSnapshot(machine, nowMs), rooms });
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
    expect(state.player).toEqual({ tile: find('@'), facing: 'down', moving: false, frame: 0, route: null });
    const idle = { state: 'idle', quotaColor: 'gray', remainingPct: null, countdownSec: null, bubble: null, task: null, project: null, subagent: null, visit: 'seated', speech: null, monitorColor: 'off', idle: 'none' };
    expect(state.creatures).toEqual(
      (['opus', 'neon', 'hydrogen', 'grok', 'sonnet'] as const).map((id, i) => ({ instanceId: `model:${id}`, id, look: id, tile: find('onhgs'[i]), seat: find('onhgs'[i]), facing: 'down', ...idle })),
    );
    expect(state.offstageSubagents).toBe(0);
    expect(state.popup).toBeNull();
    expect(state.snapshotSeq).toBe(0);
    expect(state.controller).toBe('claude');
    expect(state.modelMenu).toBeNull();
  });

  it('starts with no call counted, no banner, and the log and the cabinet closed', () => {
    const state = dumpState(createWorld(office));
    expect(state.notifications).toEqual({ tier1: 0, tier2: 0, toast: 0, sound: 0, lastSound: null });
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
      look: 'sonnet',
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
    applySnapshot(world, office, snapshotOf(machine, T0 + 30_000));
    const dump = dumpState(world);
    expect(dump.snapshotSeq).toBe(machine.seq);
    expect(dump.creatures[0]).toMatchObject({ instanceId: 'model:opus', tile: find('o'), facing: 'left', state: 'waiting_user', bubble: '!', task: '等你核准' });
    expect(dump.creatures[3]).toMatchObject({ id: 'grok', state: 'exhausted', quotaColor: 'red', remainingPct: 0, countdownSec: 60 });
  });

  it('keeps Melo at the Sonnet desk as Sonnet itself, and gives each subagent its own creature after the five, keyed subagent:<id>', () => {
    const world = createWorld(office);
    const machine = busyOffice();
    applySnapshot(world, office, snapshotOf(machine, T0 + 3_000));
    tickCreatures(world, office, new Map(), T0 + 3_000, () => 0.9);
    expect(world.creatures.map((c) => c.key)).toEqual(['model:opus', 'model:neon', 'model:hydrogen', 'model:grok', 'model:sonnet', 'subagent:agent-a1', 'subagent:agent-b2']);
    expect(dumpState(world).creatures[4]).toMatchObject({ instanceId: 'model:sonnet', id: 'sonnet', tile: find('s'), seat: find('s'), state: 'idle', subagent: null });
    expect(dumpState(world).creatures[5]).toMatchObject({ instanceId: 'subagent:agent-a1', id: 'sonnet', state: 'working', subagent: { agentId: 'agent-a1', agentType: 'Explore', actualModel: null } });
  });

  it("lights each desk's monitor from the creature there: the tool, a subagent's own state on its guest desk, off when idle or exhausted", () => {
    const world = createWorld(office);
    const machine = busyOffice();
    applyPixelEvent(machine, hook(3, preToolUse('Bash', { command: 'npx vitest run' }, 't1', { agent_id: 'agent-a1', agent_type: 'verifier' })));
    applySnapshot(world, office, snapshotOf(machine, T0 + 4_000));
    tickCreatures(world, office, new Map(), T0 + 4_000, () => 0.9);
    // Opus waits on approval for a Bash call; Melo has nothing to do; Grok's quota is out. The verifying subagent sits
    // at the first guest desk, the other at the second.
    expect(dumpState(world).creatures.map((c) => [c.instanceId, c.monitorColor])).toEqual([
      ['model:opus', 'orange'],
      ['model:neon', 'off'],
      ['model:hydrogen', 'off'],
      ['model:grok', 'off'],
      ['model:sonnet', 'off'],
      ['subagent:agent-a1', 'green'],
      ['subagent:agent-b2', 'white'],
    ]);
  });

  it('keeps the monitor on the desk with its colour while the creature visits the player', () => {
    const world = createWorld(office);
    const machine = busyOffice();
    applySnapshot(world, office, snapshotOf(machine, T0 + 3_000));
    Object.assign(world.creatures[0], { tile: { x: 9, y: 10 }, visit: 'talking', speech: '找你！' });
    applyPixelEvent(machine, hook(4, permissionRequest('Bash', { command: 'rm -rf dist' })));
    applySnapshot(world, office, snapshotOf(machine, T0 + 5_000));
    expect(dumpState(world).creatures[0]).toMatchObject({ visit: 'talking', state: 'waiting_user', monitorColor: 'orange' });
  });

  it('ignores a snapshot older than the one shown', () => {
    const world = createWorld(office);
    const machine = busyOffice();
    const old = snapshotOf(machine, T0 + 3_000);
    applyPixelEvent(machine, hook(4, stop()));
    applySnapshot(world, office, snapshotOf(machine, T0 + 5_000));
    applySnapshot(world, office, old);
    expect(dumpState(world).creatures[0].state).toBe('waiting_user');
  });

  it('carries the controller, and an older snapshot never brings the previous one back', () => {
    const world = createWorld(office);
    const machine = createOfficeMachine();
    const old = snapshotOf(machine, T0);
    setController(machine, 'agy:claude-opus-5-5-high', NO_QUOTA_INPUTS, T0);
    applySnapshot(world, office, snapshotOf(machine, T0 + 1_000));
    expect(dumpState(world).controller).toBe('agy:claude-opus-5-5-high');
    applySnapshot(world, office, old);
    expect(dumpState(world).controller).toBe('agy:claude-opus-5-5-high');
  });

  it('carries the rooms and the current one to the dump, a copy each time, and starts with none (12/10 第 11 點)', () => {
    const world = createWorld(office);
    expect(dumpState(world)).toMatchObject({ rooms: [], currentRoom: null });
    const rooms = [room(1, 'alpha', { pinned: true }), room(2, 'beta', { current: true, sessions: 1, busy: 1 })];
    applySnapshot(world, office, snapshotOf(createOfficeMachine(), T0, rooms));
    const dump = dumpState(world);
    expect(dump.rooms).toEqual(rooms);
    expect(dump.currentRoom).toBe('beta');
    dump.rooms[0].name = 'changed';
    expect(dumpState(world).rooms[0].name).toBe('alpha');
  });
});

describe('entering another room (12/10 第 11 點)', () => {
  const T0 = Date.parse('2026-12-10T01:00:00Z');
  const hook = (sec: number, payload: Record<string, unknown>) => hookPayloadToPixelEvent(payload, new Date(T0 + sec * 1000), DEMO_HOME)!;
  const alpha = [room(1, 'alpha', { current: true }), room(2, 'beta')];
  const beta = [room(1, 'alpha'), room(2, 'beta', { current: true })];

  it('changes room only when a room was shown and the snapshot shows another', () => {
    const world = createWorld(office);
    const machine = createOfficeMachine();
    expect(changesRoom(world, snapshotOf(machine, T0, alpha))).toBe(false);
    applySnapshot(world, office, snapshotOf(machine, T0, alpha));
    expect(changesRoom(world, snapshotOf(machine, T0, alpha))).toBe(false);
    expect(changesRoom(world, snapshotOf(machine, T0, beta))).toBe(true);
  });

  it("seats everyone, drops the visit under way and the card, and draws the new room's subagents on their spots with no walk", () => {
    const world = createWorld(office);
    const visits: Visits = new Map();
    const machine = createOfficeMachine();
    applySnapshot(world, office, snapshotOf(machine, T0, alpha));
    answerFindMe(world, office, visits, { instanceId: 'model:opus', tier: 1, reason: 'opus_stop', look: 'opus' }, T0);
    expect(visits.size).toBe(1);
    // Only that a card is open matters here.
    world.popup = {} as PopupDump;
    const other = createOfficeMachine();
    applyPixelEvent(other, hook(1, subagentStart('agent-b1', 'Explore')));
    const next = snapshotOf(other, T0 + 2_000, beta);
    enterRoom(world, office, visits, next, T0 + 2_000, new Map());
    applySnapshot(world, office, next);
    tickCreatures(world, office, visits, T0 + 2_000, () => 0.9);
    expect(visits.size).toBe(0);
    expect(world.popup).toBeNull();
    const koru = world.creatures.find((c) => c.key === 'model:opus')!;
    expect(koru.tile).toEqual(office.seats.opus);
    const guest = world.creatures.find((c) => c.key === 'subagent:agent-b1')!;
    expect(office.guestSeats).toContainEqual(guest.tile);
    expect(world.room).toBe(2);
  });

  it("keeps the player on its tile, or moves it to the nearest free one when a creature sits there in the new room", () => {
    const world = createWorld(office);
    const machine = createOfficeMachine();
    applySnapshot(world, office, snapshotOf(machine, T0, alpha));
    const floor = find('.');
    world.player.tile = { ...floor };
    enterRoom(world, office, new Map(), snapshotOf(machine, T0, beta), T0, new Map());
    expect(world.player.tile).toEqual(floor);
    // Koru was out visiting in the old room, and the player stepped onto its seat; here Koru sits on it.
    world.player.tile = { ...office.seats.opus };
    enterRoom(world, office, new Map(), snapshotOf(machine, T0, alpha), T0, new Map());
    const { x, y } = world.player.tile;
    expect(Math.abs(x - office.seats.opus.x) + Math.abs(y - office.seats.opus.y)).toBe(1);
    expect(isWalkable(office, world.player.tile, world.creatures.map((c) => c.tile))).toBe(true);
  });

  it("never hands the new room's subagent the guest seat the player stands on", () => {
    const world = createWorld(office);
    const visits: Visits = new Map();
    applySnapshot(world, office, snapshotOf(createOfficeMachine(), T0, alpha));
    world.player.tile = { ...office.guestSeats[0] };
    const other = createOfficeMachine();
    applyPixelEvent(other, hook(1, subagentStart('agent-b1', 'Explore')));
    const next = snapshotOf(other, T0 + 2_000, beta);
    enterRoom(world, office, visits, next, T0 + 2_000, new Map());
    applySnapshot(world, office, next);
    tickCreatures(world, office, visits, T0 + 2_000, () => 0.9);
    expect(world.player.tile).toEqual(office.guestSeats[0]);
    expect(world.creatures.find((c) => c.key === 'subagent:agent-b1')!.tile).toEqual(office.guestSeats[1]);
  });
});

describe('going back to a room shows it as it was (12/11 第 5 點)', () => {
  const T0 = Date.parse('2026-12-11T01:00:00Z');
  const hook = (sec: number, payload: Record<string, unknown>) => hookPayloadToPixelEvent(payload, new Date(T0 + sec * 1000), DEMO_HOME)!;
  const alpha = [room(1, 'alpha', { current: true }), room(2, 'beta')];
  const beta = [room(1, 'alpha'), room(2, 'beta', { current: true })];
  const tiles = (world: World) => world.creatures.map((c) => [c.key, c.tile.x, c.tile.y, c.idle, c.visit].join(' '));

  /** A world in alpha whose idle creatures, ready at T0, have walked off for `ms`, with Koru out visiting the player. */
  function wandered(ms: number) {
    const world = createWorld(office);
    const visits: Visits = new Map();
    const layouts: RoomLayouts = new Map();
    applySnapshot(world, office, snapshotOf(createOfficeMachine(), T0, alpha));
    world.idle = createIdle(office, T0, 1_000);
    for (let t = T0; t <= T0 + ms; t += STEP_MS) tickCreatures(world, office, visits, t, () => 0.9);
    answerFindMe(world, office, visits, { instanceId: 'model:opus', tier: 1, reason: 'opus_stop', look: 'opus' }, T0 + ms);
    for (let t = T0 + ms; t <= T0 + ms + 4 * STEP_MS; t += STEP_MS) tickCreatures(world, office, visits, t, () => 0.9);
    return { world, visits, layouts };
  }

  it('keeps each creature where it stood, its visit and its idle walk, while a room seen for the first time sits everyone down', () => {
    const { world, visits, layouts } = wandered(10_000);
    const before = tiles(world);
    expect(before.some((t) => / (to_pantry|at_pantry|dozing) /.test(t))).toBe(true);
    expect(visits.has('model:opus')).toBe(true);
    const machine = createOfficeMachine();
    enterRoom(world, office, visits, snapshotOf(machine, T0 + 20_000, beta), T0 + 20_000, layouts);
    applySnapshot(world, office, snapshotOf(machine, T0 + 20_000, beta));
    expect(world.creatures.every((c) => c.tile.x === c.seat!.x && c.tile.y === c.seat!.y && c.idle === 'none')).toBe(true);
    expect(visits.size).toBe(0);
    enterRoom(world, office, visits, snapshotOf(machine, T0 + 21_000, alpha), T0 + 21_000, layouts);
    applySnapshot(world, office, snapshotOf(machine, T0 + 21_000, alpha));
    expect(tiles(world)).toEqual(before);
    expect(visits.has('model:opus')).toBe(true);
    // Its walks go on from there.
    tickCreatures(world, office, visits, T0 + 21_000, () => 0.9);
    expect(world.creatures.find((c) => c.key === 'model:opus')!.visit).not.toBe('seated');
  });

  it('back and forth fast, each room keeps its own: alpha as it was, beta as it was', () => {
    const { world, visits, layouts } = wandered(10_000);
    const inAlpha = tiles(world);
    const machine = createOfficeMachine();
    let t = T0 + 20_000;
    enterRoom(world, office, visits, snapshotOf(machine, t, beta), t, layouts);
    applySnapshot(world, office, snapshotOf(machine, t, beta));
    // In beta, Melo gets up for the pantry before the player goes back.
    for (const end = t + 30_000; t <= end; t += STEP_MS) tickCreatures(world, office, visits, t, () => 0.9);
    const inBeta = tiles(world);
    expect(inBeta).not.toEqual(inAlpha);
    for (let i = 0; i < 4; i++) {
      const rooms = i % 2 === 0 ? alpha : beta;
      enterRoom(world, office, visits, snapshotOf(machine, t, rooms), t, layouts);
      applySnapshot(world, office, snapshotOf(machine, t, rooms));
      expect(tiles(world)).toEqual(i % 2 === 0 ? inAlpha : inBeta);
    }
  });

  it('a subagent that finished while the player was away is gone, and one that came meanwhile is on its spot with no walk', () => {
    const world = createWorld(office);
    const visits: Visits = new Map();
    const layouts: RoomLayouts = new Map();
    const machine = createOfficeMachine();
    applyPixelEvent(machine, hook(1, subagentStart('agent-a1', 'Explore')));
    applySnapshot(world, office, snapshotOf(machine, T0 + 1_000, alpha));
    tickCreatures(world, office, visits, T0 + 1_000, () => 0.9);
    expect(world.creatures.find((c) => c.key === 'subagent:agent-a1')).toBeDefined();
    const other = createOfficeMachine();
    enterRoom(world, office, visits, snapshotOf(other, T0 + 2_000, beta), T0 + 2_000, layouts);
    applySnapshot(world, office, snapshotOf(other, T0 + 2_000, beta));
    applyPixelEvent(machine, hook(3, subagentStop('agent-a1', 'Explore')));
    applyPixelEvent(machine, hook(4, subagentStart('agent-a2', 'Plan')));
    const back = snapshotOf(machine, T0 + 5_000, alpha);
    enterRoom(world, office, visits, back, T0 + 5_000, layouts);
    applySnapshot(world, office, back);
    tickCreatures(world, office, visits, T0 + 5_000, () => 0.9);
    expect(world.creatures.find((c) => c.key === 'subagent:agent-a1')).toBeUndefined();
    const a2 = world.creatures.find((c) => c.key === 'subagent:agent-a2')!;
    expect(office.guestSeats).toContainEqual(a2.tile);
    expect(visits.has('subagent:agent-a2')).toBe(false);
  });

  it('forgets a room that closed, and keeps none for the room the player is in', () => {
    const { world, visits, layouts } = wandered(5_000);
    const machine = createOfficeMachine();
    enterRoom(world, office, visits, snapshotOf(machine, T0 + 6_000, beta), T0 + 6_000, layouts);
    applySnapshot(world, office, snapshotOf(machine, T0 + 6_000, beta));
    expect([...layouts.keys()]).toEqual([1]);
    // alpha closed: only beta is listed now.
    enterRoom(world, office, visits, snapshotOf(machine, T0 + 7_000, [room(2, 'beta'), room(3, 'gamma', { current: true })]), T0 + 7_000, layouts);
    expect([...layouts.keys()]).toEqual([2]);
  });
});

describe('dumpState modelMenu', () => {
  it('reports the open menu as a copy the caller cannot change the world through', () => {
    const world = createWorld(office);
    const menu: ModelMenuDump = {
      open: true,
      step: 'conversation',
      homeItem: null,
      detect: 'done',
      selectedIndex: 1,
      models: [{ key: 'claude:opus', efforts: ['low', 'medium'] }, { key: 'agy:claude-opus-5-5', efforts: ['high'] }],
      selectedModel: 'agy:claude-opus-5-5',
      selectedEffort: 'high',
      selectedController: 'agy:claude-opus-5-5-high',
      selectedClaude: null,
      rows: ['new'],
      selectedRow: 'new',
      busy: false,
      error: null,
    };
    world.modelMenu = structuredClone(menu);
    const dump = dumpState(world);
    expect(dump.modelMenu).toEqual(world.modelMenu);
    dump.modelMenu!.models[0].efforts.push('max');
    dump.modelMenu!.rows.push('resume-picker');
    expect(world.modelMenu).toEqual(menu);
  });

  it('reports the setup window (12/9 第 1 點) as a copy, null while closed', () => {
    const world = createWorld(office);
    expect(dumpState(world).setup).toBeNull();
    world.setup = { step: 'items', available: true, row: 'hooks', items: [{ id: 'hooks', status: 'missing', checked: true, installable: true, removable: false }], op: null, files: [], changed: [], backups: [], errors: [], error: null };
    const dump = dumpState(world);
    expect(dump.setup).toEqual(world.setup);
    dump.setup!.items[0].checked = false;
    expect(world.setup.items[0].checked).toBe(true);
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

describe('assignSpots', () => {
  const [g1, g2, g3] = office.guestSeats;
  const W = office.waitingTiles;

  it('gives each newcomer the first free guest seat, left to right, then the first free waiting tile', () => {
    expect(assignSpots([null, null, null, null], office)).toEqual([g1, g2, g3, W[0]]);
  });

  it('draws at most one per spot: past the eight, a subagent has none', () => {
    expect(office.guestSeats.length + office.waitingTiles.length).toBe(8);
    expect(assignSpots(Array(10).fill(null), office)).toEqual([g1, g2, g3, ...W, null, null]);
  });

  it('keeps everyone where they are; a freed guest seat goes to the one that has waited longest, its waiting tile to the next without a spot', () => {
    expect(assignSpots([null, g1], office)).toEqual([g2, g1]);
    expect(assignSpots([g1, g3, W[0], W[1], W[2], W[3], W[4], null, null], office)).toEqual([g1, g3, g2, W[1], W[2], W[3], W[4], W[0], null]);
  });

  it('never hands out a free spot someone still stands on', () => {
    // a4 moves up to g1 but still stands on W[0]: the one offstage waits until a4 has stepped off.
    expect(assignSpots([g2, g3, W[0], W[1], W[2], W[3], W[4], null], office, [W[0]])).toEqual([g2, g3, g1, W[1], W[2], W[3], W[4], null]);
    // The player (or one queued to leave) stands on the free g1: the waiting line stays put for now.
    expect(assignSpots([g2, g3, W[0], null], office, [g1])).toEqual([g2, g3, W[0], W[1]]);
  });
});

describe('subagents come in at a door, sit on their own spot, and leave by a door (M4 D6)', () => {
  const T0 = Date.parse('2026-12-06T10:00:00Z');
  const RNG = () => 0.9;
  const [g1, g2, g3] = office.guestSeats;
  const W = office.waitingTiles;
  const FIXED = MODEL_IDS.map(fixedInstanceId);
  const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
  const nextTo = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
  const isDoor = (tile: Tile) => office.doors.some((d) => same(d, tile));
  const hookAt = (ms: number, payload: Record<string, unknown>) => hookPayloadToPixelEvent(payload, new Date(ms), DEMO_HOME)!;
  const key = (agentId: string) => `subagent:${agentId}`;
  const sub = (world: World, agentId: string) => world.creatures.find((c) => c.key === key(agentId));
  const done = (agentId: string) => ({ instanceId: key(agentId), tier: 2 as const, reason: 'subagent_done' as const, look: 'sonnet' as const });

  /** An office with these subagents started at `ms`, the first snapshot applied, and one tick. */
  function office0(agentIds: string[], ms = T0) {
    const machine = createOfficeMachine();
    for (const id of agentIds) applyPixelEvent(machine, hookAt(ms, subagentStart(id, 'Explore')));
    const world = createWorld(office);
    const visits: Visits = new Map();
    applySnapshot(world, office, snapshotOf(machine, ms));
    tickCreatures(world, office, visits, ms, RNG);
    return { machine, world, visits };
  }
  function start(o: ReturnType<typeof office0>, agentIds: string[], ms: number) {
    for (const id of agentIds) applyPixelEvent(o.machine, hookAt(ms, subagentStart(id, 'Explore')));
    applySnapshot(o.world, office, snapshotOf(o.machine, ms));
  }
  function stopped(o: ReturnType<typeof office0>, agentId: string, ms: number) {
    applyPixelEvent(o.machine, hookAt(ms, subagentStop(agentId, 'Explore')));
  }
  /** Ticks every STEP_MS, checks nobody ever stands on the player, and records each tick's creatures. */
  function run(o: ReturnType<typeof office0>, fromMs: number, toMs: number, trace: ReturnType<typeof dumpState>[] = []) {
    for (let ms = fromMs; ms <= toMs; ms += STEP_MS) {
      tickCreatures(o.world, office, o.visits, ms, RNG);
      const dump = dumpState(o.world);
      for (const c of dump.creatures) expect(same(c.tile, dump.player.tile), `${c.instanceId} on the player at ${ms}`).toBe(false);
      trace.push(dump);
    }
    return trace;
  }
  /** What `agentId` did, tick by tick, repeats dropped: `visit@x,y`, or `gone`. */
  const pathOf = (trace: ReturnType<typeof dumpState>[], agentId: string) =>
    trace
      .map((s) => s.creatures.find((c) => c.instanceId === key(agentId)))
      .map((c) => (c ? `${c.visit}@${c.tile.x},${c.tile.y}` : 'gone'))
      .filter((p, i, all) => i === 0 || p !== all[i - 1]);

  it('the first snapshot: subagents already running sit on their spots at once, with no walk', () => {
    const { world, visits } = office0(['a1', 'a2']);
    expect(world.creatures.map((c) => c.key)).toEqual([...FIXED, key('a1'), key('a2')]);
    expect(sub(world, 'a1')).toMatchObject({ tile: g1, seat: g1, visit: 'seated', id: 'sonnet', state: 'working' });
    expect(sub(world, 'a2')).toMatchObject({ tile: g2, seat: g2, visit: 'seated' });
    expect(visits.size).toBe(0);
  });

  it('a later one appears on a door, stands there a moment, and walks to the first free spot: guest seats, then a waiting tile', () => {
    const o = office0(['a1', 'a2']);
    start(o, ['a3', 'a4'], T0 + 1_000);
    tickCreatures(o.world, office, o.visits, T0 + 1_000, RNG);
    for (const [id, spot] of [['a3', g3], ['a4', W[0]]] as const) {
      expect(sub(o.world, id), id).toMatchObject({ seat: spot, visit: 'returning' });
      expect(isDoor(sub(o.world, id)!.tile), `${id} on a door`).toBe(true);
    }
    run(o, T0 + 1_000 + STEP_MS, T0 + 1_000 + 40 * STEP_MS);
    expect(sub(o.world, 'a3')).toMatchObject({ tile: g3, visit: 'seated' });
    expect(sub(o.world, 'a4')).toMatchObject({ tile: W[0], visit: 'seated' });
    expect(o.world.creatures.map((c) => c.key)).toEqual([...FIXED, key('a1'), key('a2'), key('a3'), key('a4')]);
    expect(o.world.creatures[4]).toMatchObject({ key: 'model:sonnet', tile: office.seats.sonnet, state: 'idle', subagent: null });
  });

  it('draws at most eight; the rest are kept, counted in the dump, and walk in from a door once a spot frees up', () => {
    const ids = Array.from({ length: 10 }, (_, i) => `a${i + 1}`);
    const o = office0(ids);
    expect(o.world.creatures.map((c) => c.key)).toEqual([...FIXED, ...ids.slice(0, 8).map(key)]);
    expect(dumpState(o.world).offstageSubagents).toBe(2);
    // a1 leaves its guest seat: a4, first in the waiting line, moves up to it; a9 takes a4's waiting tile.
    stopped(o, 'a1', T0 + 1_000);
    applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 1_000));
    const trace = run(o, T0 + 1_000, T0 + 1_000 + 60 * STEP_MS);
    expect(sub(o.world, 'a1')).toBeUndefined();
    expect(sub(o.world, 'a4')).toMatchObject({ seat: g1, tile: g1, visit: 'seated' });
    expect(sub(o.world, 'a9')).toMatchObject({ seat: W[0], tile: W[0], visit: 'seated' });
    // a9 waits offstage until a4 has stepped off W[0], then appears on a door.
    expect(pathOf(trace, 'a9').find((p) => p !== 'gone')).toMatch(/^returning@(9|10),13$/);
    expect(dumpState(o.world).offstageSubagents).toBe(1);
    expect(o.world.creatures.map((c) => c.key)).toEqual([...FIXED, ...['a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9'].map(key)]);
  });

  for (const order of ['the find-me push first', 'the snapshot first'] as const) {
    it(`finishing, ${order}: it walks to the player, reports, walks to a door and is removed; its seat is free at once`, () => {
      const o = office0(['a1', 'a2', 'a3', 'a4']);
      const trace: ReturnType<typeof dumpState>[] = [];
      stopped(o, 'a1', T0 + 1_000);
      const dropped = () => applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 1_000));
      if (order === 'the snapshot first') {
        dropped();
        run(o, T0 + 1_000, T0 + 1_000 + 2 * STEP_MS, trace);
      }
      answerFindMe(o.world, office, o.visits, done('a1'), T0 + 1_000 + 2 * STEP_MS);
      expect(sub(o.world, 'a1')!.seat).toBeNull();
      if (order === 'the find-me push first') dropped();
      run(o, T0 + 1_000 + 3 * STEP_MS, T0 + 1_000 + 120 * STEP_MS, trace);
      const path = pathOf(trace, 'a1');
      expect(path.at(-1)).toBe('gone');
      const talked = path.findIndex((p) => p.startsWith('talking@'));
      expect(talked, path.join(' ')).toBeGreaterThan(0);
      const talkingAt = trace.find((s) => s.creatures.some((c) => c.instanceId === key('a1') && c.visit === 'talking'))!;
      expect(nextTo(talkingAt.creatures.find((c) => c.instanceId === key('a1'))!.tile, talkingAt.player.tile)).toBe(true);
      // Never removed while visiting: the last place it stood is a door, reached walking out.
      expect(path.at(-2)).toMatch(/^returning@(9|10),13$/);
      // It never sits back on its guest seat; a4 moved up to it.
      expect(path.slice(talked).some((p) => p === `seated@${g1.x},${g1.y}`)).toBe(false);
      expect(sub(o.world, 'a4')).toMatchObject({ seat: g1, tile: g1 });
      expect(o.world.creatures.some((c) => c.key === key('a1'))).toBe(false);
    });
  }

  it('a dropped subagent shows nothing more to do: idle, no task, no tool, no monitor', () => {
    const o = office0(['a1']);
    stopped(o, 'a1', T0 + 1_000);
    applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 1_000));
    expect(sub(o.world, 'a1')).toMatchObject({ state: 'idle', activityState: 'idle', task: null, toolName: null, seat: null, monitorColor: null });
  });

  it('ending by timeout, with no find-me push: it walks straight to a door and is removed, never visiting the player', () => {
    const o = office0(['a1']);
    tickTimeouts(o.machine, T0 + 700_000);
    applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 700_000));
    const path = pathOf(run(o, T0 + 700_000, T0 + 700_000 + 60 * STEP_MS), 'a1');
    expect(path.at(-1)).toBe('gone');
    expect(path.some((p) => p.startsWith('going@') || p.startsWith('talking@') || p.startsWith('queued@'))).toBe(false);
    expect(path.at(-2)).toMatch(/^returning@(9|10),13$/);
  });

  it('a Tier 1 call walks the subagent itself, which goes back to its own spot; finishing while out sends it out by a door', () => {
    const back = office0(['a1', 'a2']);
    answerFindMe(back.world, office, back.visits, { instanceId: key('a2'), tier: 1, reason: 'waiting_user', look: 'sonnet' }, T0);
    expect([...back.visits.keys()]).toEqual([key('a2')]);
    const round = pathOf(run(back, T0, T0 + 120 * STEP_MS), 'a2');
    expect(round.some((p) => p.startsWith('talking@'))).toBe(true);
    expect(round.at(-1)).toBe(`seated@${g2.x},${g2.y}`);

    const out = office0(['a1', 'a2']);
    answerFindMe(out.world, office, out.visits, { instanceId: key('a2'), tier: 1, reason: 'waiting_user', look: 'sonnet' }, T0);
    const trace = run(out, T0, T0 + 4 * STEP_MS);
    stopped(out, 'a2', T0 + 5 * STEP_MS);
    answerFindMe(out.world, office, out.visits, done('a2'), T0 + 5 * STEP_MS);
    applySnapshot(out.world, office, snapshotOf(out.machine, T0 + 5 * STEP_MS));
    const path = pathOf(run(out, T0 + 5 * STEP_MS, T0 + 150 * STEP_MS, trace), 'a2');
    expect(path.at(-1)).toBe('gone');
    expect(path.at(-2)).toMatch(/@(9|10),13$/);
    const talked = path.findIndex((p) => p.startsWith('talking@'));
    expect(path.slice(talked).some((p) => p === `seated@${g2.x},${g2.y}`)).toBe(false);
  });

  it('a subagent not drawn (past the eight spots) does not walk for a find-me push, and leaves the count when it ends', () => {
    const ids = Array.from({ length: 9 }, (_, i) => `a${i + 1}`);
    const o = office0(ids);
    answerFindMe(o.world, office, o.visits, done('a9'), T0 + 1_000);
    expect(o.visits.size).toBe(0);
    stopped(o, 'a9', T0 + 1_000);
    applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 1_000));
    expect(dumpState(o.world).offstageSubagents).toBe(0);
  });

  it('blocks the player while it sits on a guest seat or a waiting tile, never while it walks', () => {
    const o = office0(['a1', 'a2', 'a3', 'a4']);
    const world = o.world;
    world.player.tile = { x: g1.x + 1, y: g1.y };
    expect(stepTarget(office, world, 'left')).toBeNull();
    world.player.tile = { x: W[0].x, y: W[0].y + 1 };
    expect(stepTarget(office, world, 'up')).toBeNull();
    start(o, ['a5'], T0 + 1_000);
    world.player.tile = { x: 9, y: 11 };
    tickCreatures(world, office, o.visits, T0 + 1_000, RNG);
    run(o, T0 + 1_000 + STEP_MS, T0 + 1_000 + 3 * STEP_MS);
    const walking = sub(world, 'a5')!;
    expect(walking.visit).toBe('returning');
    const sides = [[{ x: -1, y: 0 }, 'right'], [{ x: 1, y: 0 }, 'left'], [{ x: 0, y: 1 }, 'up'], [{ x: 0, y: -1 }, 'down']] as const;
    const beside = (d: Tile) => ({ x: walking.tile.x + d.x, y: walking.tile.y + d.y });
    const [d, facing] = sides.find(([side]) => isWalkable(office, beside(side), []))!;
    world.player.tile = beside(d);
    expect(stepTarget(office, world, facing)).toEqual(walking.tile);
  });

  it("lights its guest desk's monitor by its own tool; a waiting one has none; Melo keeps its own", () => {
    const o = office0(['a1', 'a2', 'a3', 'a4']);
    applyPixelEvent(o.machine, hookAt(T0 + 1_000, preToolUse('Bash', { command: 'ls' }, 't1', { agent_id: 'a1', agent_type: 'Explore' })));
    applyPixelEvent(o.machine, hookAt(T0 + 1_000, preToolUse('Edit', { file_path: 'a.ts' }, 't2', { agent_id: 'a4', agent_type: 'Explore' })));
    applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 1_000));
    expect(sub(o.world, 'a1')!.monitorColor).toBe('orange');
    expect(sub(o.world, 'a4')).toMatchObject({ tile: W[0], monitorColor: null, toolName: 'Edit' });
    expect(o.world.creatures[4]).toMatchObject({ key: 'model:sonnet', monitorColor: 'off' });
  });

  it('a guest desk stays dark until its subagent sits there: walking in from a door, and moving up from a waiting tile (D2)', () => {
    const tool = (agentId: string, name: string, input: Record<string, unknown>, ms: number) =>
      applyPixelEvent(o.machine, hookAt(ms, preToolUse(name, input, `t-${agentId}`, { agent_id: agentId, agent_type: 'Explore' })));
    const o = office0(['a1', 'a2']);
    start(o, ['a3'], T0 + 1_000);
    tool('a3', 'Bash', { command: 'ls' }, T0 + 1_000);
    applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 1_000));
    tickCreatures(o.world, office, o.visits, T0 + 1_000, RNG);
    expect(sub(o.world, 'a3')).toMatchObject({ seat: g3, visit: 'returning', monitorColor: null });
    const walkingIn = run(o, T0 + 1_000 + STEP_MS, T0 + 1_000 + 40 * STEP_MS);
    for (const s of walkingIn) {
      const a3 = s.creatures.find((c) => c.instanceId === key('a3'))!;
      expect(a3.monitorColor, `a3 at ${a3.tile.x},${a3.tile.y}`).toBe(same(a3.tile, g3) && a3.visit === 'seated' ? 'orange' : null);
    }
    expect(sub(o.world, 'a3')).toMatchObject({ tile: g3, visit: 'seated', monitorColor: 'orange' });

    // a4 waits on W[0] with its Edit; a1 leaves g1, so a4 moves up to it, and g1 stays dark until it sits.
    const t = T0 + 1_000 + 41 * STEP_MS;
    start(o, ['a4'], t);
    tool('a4', 'Edit', { file_path: 'a.ts' }, t);
    applySnapshot(o.world, office, snapshotOf(o.machine, t));
    run(o, t, t + 40 * STEP_MS);
    expect(sub(o.world, 'a4')).toMatchObject({ tile: W[0], monitorColor: null });
    const u = t + 41 * STEP_MS;
    stopped(o, 'a1', u);
    applySnapshot(o.world, office, snapshotOf(o.machine, u));
    const movingUp = run(o, u, u + 40 * STEP_MS);
    for (const s of movingUp) {
      const a4 = s.creatures.find((c) => c.instanceId === key('a4'))!;
      expect(a4.monitorColor, `a4 at ${a4.tile.x},${a4.tile.y}`).toBe(same(a4.tile, g1) && a4.visit === 'seated' ? 'blue' : null);
    }
    expect(sub(o.world, 'a4')).toMatchObject({ tile: g1, seat: g1, visit: 'seated', monitorColor: 'blue' });
  });

  it("the card for a subagent shows its own task, history and project, never Melo's", () => {
    const o = office0(['a0']);
    stopped(o, 'a0', T0 + 500);
    start(o, ['a1'], T0 + 1_000);
    run(o, T0 + 1_000, T0 + 1_000 + 40 * STEP_MS);
    expect(o.world.creatures[4].history).toHaveLength(1);
    const a1 = sub(o.world, 'a1')!;
    // a0 still stood on g1 as a1 came in, so a1 took the next empty guest seat.
    expect(a1.tile).toEqual(g2);
    // In front of the guest desk, facing it.
    Object.assign(o.world.player, { tile: { x: g2.x, y: g2.y + 2 }, facing: 'up' });
    const card = inspectPopup(office, o.world, T0 + 2_000)!;
    expect(card).toMatchObject({ instanceId: key('a1'), task: a1.task, history: [], subagent: { agentId: 'a1' } });
  });

  it('never comes in or goes out through the door the player stands on: it takes the other one', () => {
    const [left, right] = office.doors;
    const o = office0(['a1', 'a2']);
    // g3's nearest door is the right one, and the player stands on it.
    o.world.player.tile = { ...right };
    start(o, ['a3'], T0 + 1_000);
    const trace = run(o, T0 + 1_000, T0 + 1_000 + 40 * STEP_MS);
    expect(pathOf(trace, 'a3')[0]).toBe(`returning@${left.x},${left.y}`);
    expect(sub(o.world, 'a3')).toMatchObject({ tile: g3, visit: 'seated' });
    // a1 on g1 would leave by the left door, and the player now stands there.
    o.world.player.tile = { ...left };
    stopped(o, 'a1', T0 + 20_000);
    answerFindMe(o.world, office, o.visits, done('a1'), T0 + 20_000);
    applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 20_000));
    const out = pathOf(run(o, T0 + 20_000, T0 + 20_000 + 150 * STEP_MS), 'a1');
    expect(out.at(-1)).toBe('gone');
    expect(out.at(-2)).toBe(`returning@${right.x},${right.y}`);
  });

  it('on the door for its last step it is still walking out: it blocks no one', () => {
    const o = office0(['a1']);
    tickTimeouts(o.machine, T0 + 700_000);
    applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 700_000));
    let ms = T0 + 700_000;
    for (; ms < T0 + 700_000 + 80 * STEP_MS && sub(o.world, 'a1')!.leftAtMs === null; ms += STEP_MS) tickCreatures(o.world, office, o.visits, ms, RNG);
    const a1 = sub(o.world, 'a1')!;
    expect(isDoor(a1.tile)).toBe(true);
    expect(dumpState(o.world).creatures.find((c) => c.instanceId === key('a1'))!.visit).toBe('returning');
    o.world.player.tile = { x: a1.tile.x, y: a1.tile.y - 1 };
    expect(stepTarget(office, o.world, 'down')).toEqual(a1.tile);
  });

  it('resumed under its id while it walks out, it stays: it takes a free spot again and is never removed', () => {
    for (const late of [false, true]) {
      const o = office0(['a1']);
      stopped(o, 'a1', T0 + 1_000);
      answerFindMe(o.world, office, o.visits, done('a1'), T0 + 1_000);
      applySnapshot(o.world, office, snapshotOf(o.machine, T0 + 1_000));
      // Early: on its way to the player. Late: on the door, its last step under way.
      let ms = T0 + 1_000;
      const trace = run(o, ms, (ms += 10 * STEP_MS));
      while (late && sub(o.world, 'a1')!.leftAtMs === null) run(o, (ms += STEP_MS), ms, trace);
      expect(sub(o.world, 'a1')!.seat).toBeNull();
      start(o, ['a1'], ms);
      run(o, ms + STEP_MS, ms + 150 * STEP_MS, trace);
      expect(pathOf(trace, 'a1'), `late: ${late}`).not.toContain('gone');
      expect(sub(o.world, 'a1'), `late: ${late}`).toMatchObject({ seat: g1, tile: g1, visit: 'seated', state: 'working' });
    }
  });

  it('dumps where each creature sits and how many subagents are not drawn', () => {
    const o = office0(Array.from({ length: 9 }, (_, i) => `a${i + 1}`));
    const dump = dumpState(o.world);
    expect(dump.creatures.find((c) => c.instanceId === key('a4'))!.seat).toEqual(W[0]);
    expect(dump.creatures[0].seat).toEqual(office.seats.opus);
    expect(dump.offstageSubagents).toBe(1);
  });
});

describe('answerFindMe for the fixed creatures', () => {
  const call = (instanceId: string, tier: 1 | 2 = 1) => ({ instanceId, tier, reason: 'notify' as const, look: 'opus' as const });

  it('walks the creature the call names, keyed by its instanceId, from its own seat and back to it', () => {
    const world = createWorld(office);
    const visits: Visits = new Map();
    answerFindMe(world, office, visits, call('model:opus'), 0);
    answerFindMe(world, office, visits, call('model:grok', 2), 0);
    expect([...visits.keys()]).toEqual(['model:opus', 'model:grok']);
    expect(visits.get('model:opus')).toMatchObject({ tier: 1, seat: office.seats.opus, tile: office.seats.opus, home: office.seats.opus, state: 'queued' });
    expect(visits.get('model:grok')).toMatchObject({ tier: 2, seat: office.seats.grok, home: office.seats.grok });
  });

  it('starts where the creature stands: one in the pantry walks to the player from there, and its way back ends at its seat', () => {
    const world = createWorld(office);
    const pantry = office.pantry[0];
    world.creatures[0].tile = { ...pantry };
    const visits: Visits = new Map();
    answerFindMe(world, office, visits, call('model:opus'), 0);
    expect(visits.get('model:opus')).toMatchObject({ state: 'going', tile: pantry, seat: office.seats.opus, home: office.seats.opus });
  });

  it('walks over in the look its call names and takes its own look again once back at its seat', () => {
    // Carbon's work on Prizu's desk has ended, so the snapshot already says Neon; the call (and its toast) says Cinda.
    const world = createWorld(office);
    const visits: Visits = new Map();
    answerFindMe(world, office, visits, { instanceId: 'model:neon', tier: 2, reason: 'delegate_done', look: 'carbon' }, 0);
    const prizu = () => dumpState(world).creatures.find((c) => c.instanceId === 'model:neon')!;
    let t = 0;
    const looks: string[] = [];
    while (visits.has('model:neon') && t < 400 * STEP_MS) {
      tickCreatures(world, office, visits, t, () => 0.99);
      looks.push(`${prizu().visit}:${prizu().look}`);
      t += STEP_MS;
    }
    expect(looks).toContain('talking:carbon');
    expect(looks.filter((l) => !l.startsWith('seated')).every((l) => l.endsWith(':carbon')), looks.join(' ')).toBe(true);
    tickCreatures(world, office, visits, t, () => 0.99);
    expect(prizu()).toMatchObject({ visit: 'seated', look: 'neon' });
  });

  it("a subagent's call walks that subagent, never Melo", () => {
    const world = createWorld(office);
    const visits: Visits = new Map();
    answerFindMe(world, office, visits, { instanceId: 'subagent:not-here', tier: 2, reason: 'subagent_done', look: 'sonnet' }, 0);
    expect(visits.size).toBe(0);
  });
});

describe('the update box blocks the player only while an update shows it', () => {
  const box = office.updateBox;
  const at = (tile: Tile) => {
    const world = createWorld(office);
    world.player.tile = { ...tile };
    return world;
  };

  it('with no update the box tile is plain floor: the player walks onto it', () => {
    expect(stepTarget(office, at({ x: box.x + 1, y: box.y }), 'left')).toEqual(box);
  });

  it('with an update the player cannot walk onto it, from any side', () => {
    for (const [from, facing] of [[{ x: box.x + 1, y: box.y }, 'left'], [{ x: box.x - 1, y: box.y }, 'right'], [{ x: box.x, y: box.y - 1 }, 'down']] as const) {
      const world = at(from);
      world.update = { phase: 'available', version: '0.2.1', bannerShown: true };
      expect(stepTarget(office, world, facing), JSON.stringify(from)).toBeNull();
    }
  });

  it('a player it showed up under walks off freely', () => {
    const world = at(box);
    world.update = { phase: 'downloading', version: '0.2.1', percent: 10, bannerShown: true };
    expect(stepTarget(office, world, 'right')).toEqual({ x: box.x + 1, y: box.y });
  });

  it('the dump reports the update and whether its banner shows, as a copy', () => {
    const world = createWorld(office);
    expect(dumpState(world).update).toEqual({ phase: 'none', bannerShown: false });
    world.update = { phase: 'failed', version: '0.2.1', message: '網路連不上', bannerShown: false };
    const dump = dumpState(world);
    expect(dump.update).toEqual({ phase: 'failed', version: '0.2.1', message: '網路連不上', bannerShown: false });
    expect(dump.update).not.toBe(world.update);
  });
});

describe('desk labels in the dump (12/9 第 3 點)', () => {
  it('labels the desks from the workflow written last, and from the standard one while none is written or it is turned off', () => {
    const world = createWorld(office);
    const standard = { opus: '主控：Google', neon: '分析、審查、高風險、讀檔', hydrogen: '', grok: 'X', sonnet: '' };
    expect(dumpState(world).deskLabels).toEqual(standard);
    const claudeOnly = BUILT_IN_TEMPLATES.find((t) => t.id === 'claude-only')!;
    world.workflow = { active: { assignment: claudeOnly.assignment, templateId: 'claude-only', expiry: { kind: 'none' }, appliedAtMs: 0 }, templateName: claudeOnly.name };
    expect(dumpState(world).deskLabels).toMatchObject({ opus: '主控：分析、Google', neon: '', sonnet: '審查(Sonnet)、高風險(Fable)、讀檔(Haiku)' });
    world.workflow = { active: null, templateName: null };
    expect(dumpState(world).deskLabels).toEqual(standard);
  });
});
