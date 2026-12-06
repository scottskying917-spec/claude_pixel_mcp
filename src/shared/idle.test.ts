import { describe, expect, it } from 'vitest';
import { DEMO_HOME, preToolUse, stop } from '../../fixtures/hook-payloads.ts';
import { IDLE_THRESHOLD_MS, blocksPlayer, createIdle, tickIdle, type Idle, type IdleInput } from './idle.ts';
import { hookPayloadToPixelEvent } from './model-detector.ts';
import { OFFICE_ROWS, parseOffice, tileAt } from './office.ts';
import { applyPixelEvent, buildOfficeSnapshot, createOfficeMachine, fixedInstanceId, tickTimeouts } from './state-machine.ts';
import { MODEL_IDS, VISIT_STATES, type CreatureKey, type IdleMode, type ModelId, type Tile } from './types.ts';
import { callVisitor, tickVisits, type VisitScene, type Visits } from './visits.ts';
import { STEP_MS } from './motion.ts';

const office = parseOffice(OFFICE_ROWS);
const READY = Date.parse('2026-12-06T09:00:00Z');
const t = (x: number, y: number): Tile => ({ x, y });
const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const nextTo = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
const key = (id: ModelId): CreatureKey => fixedInstanceId(id);

/** Always the same pick: below 0.5 dozes, from 0.5 heads for the pantry. */
const DOZE = () => 0.1;
const PANTRY = () => 0.9;

/** Every fixed creature idle and not visiting, but for `over`. */
const inputs = (over: Partial<Record<ModelId, Partial<IdleInput>>> = {}): Map<CreatureKey, IdleInput> =>
  new Map(MODEL_IDS.map((id) => [key(id), { state: 'idle', visiting: false, ...over[id] }]));

/** What the scene would pass: the player, and the creatures that sit (the rule `blocksPlayer` gives). */
const sceneOf = (idle: Idle, player: Tile = office.spawn): VisitScene => ({
  office,
  player,
  seated: [...idle.creatures.values()].filter((c) => blocksPlayer('seated', c.mode)).map((c) => c.tile),
});

const modes = (idle: Idle): IdleMode[] => MODEL_IDS.map((id) => idle.creatures.get(key(id))!.mode);
const of = (idle: Idle, id: ModelId) => idle.creatures.get(key(id))!;

/**
 * Ticks every STEP_MS from `fromMs` to `toMs`, and checks on every tick that no creature stands on the player or on
 * anything solid, and that no two stand on one pantry tile.
 */
function run(idle: Idle, input: Map<CreatureKey, IdleInput>, player: Tile, rng: () => number, fromMs: number, toMs: number): void {
  for (let ms = fromMs; ms <= toMs; ms += STEP_MS) {
    tickIdle(idle, input, sceneOf(idle, player), ms, rng);
    const all = [...idle.creatures.values()];
    for (const c of all) {
      expect(same(c.tile, player), `a creature on the player at ${ms}`).toBe(false);
      expect(tileAt(office, c.tile)?.solid, `a creature on a solid tile at ${ms}`).toBe(false);
    }
    const inPantry = all.filter((c) => c.mode === 'at_pantry').map((c) => `${c.tile.x},${c.tile.y}`);
    expect(new Set(inPantry).size, `two creatures on one pantry tile at ${ms}`).toBe(inPantry.length);
  }
}

describe('createIdle', () => {
  it('has the five fixed creatures at their seats, facing down, doing nothing, their clocks started at window ready', () => {
    const idle = createIdle(office, READY);
    expect(idle.thresholdMs).toBe(IDLE_THRESHOLD_MS);
    expect(IDLE_THRESHOLD_MS).toBe(20_000);
    expect([...idle.creatures.keys()]).toEqual(MODEL_IDS.map(key));
    for (const id of MODEL_IDS) expect(of(idle, id)).toMatchObject({ seat: office.seats[id], tile: office.seats[id], facing: 'down', mode: 'none', pantry: null });
  });
});

describe('the idle clock and the threshold', () => {
  it('nothing happens before the threshold; at it, each idle creature dozes or sets off', () => {
    const idle = createIdle(office, READY);
    tickIdle(idle, inputs(), sceneOf(idle), READY + IDLE_THRESHOLD_MS - 1, DOZE);
    expect(modes(idle)).toEqual(['none', 'none', 'none', 'none', 'none']);
    tickIdle(idle, inputs(), sceneOf(idle), READY + IDLE_THRESHOLD_MS, DOZE);
    expect(modes(idle)).toEqual(['dozing', 'dozing', 'dozing', 'dozing', 'dozing']);
  });

  it('takes the threshold as a parameter', () => {
    const idle = createIdle(office, READY, 1_500);
    tickIdle(idle, inputs(), sceneOf(idle), READY + 1_499, DOZE);
    expect(of(idle, 'opus').mode).toBe('none');
    tickIdle(idle, inputs(), sceneOf(idle), READY + 1_500, DOZE);
    expect(of(idle, 'opus').mode).toBe('dozing');
  });

  it('never idles with an Infinity threshold (isolated mode without PIXEL_OFFICE_IDLE_MS)', () => {
    const idle = createIdle(office, READY, Infinity);
    run(idle, inputs(), office.spawn, PANTRY, READY, READY + 10 * IDLE_THRESHOLD_MS);
    expect(modes(idle)).toEqual(['none', 'none', 'none', 'none', 'none']);
  });

  it('counts from window ready, never from a replayed event: an office whose last work ended hours ago waits the whole threshold', () => {
    const machine = createOfficeMachine();
    const longAgo = new Date(READY - 13 * 3_600_000);
    for (const payload of [preToolUse('Bash', { command: 'npm test' }, 'toolu_idle_1'), stop()]) applyPixelEvent(machine, hookPayloadToPixelEvent(payload, longAgo, DEMO_HOME)!);
    tickTimeouts(machine, READY);
    const replayed = new Map(buildOfficeSnapshot(machine, READY).creatures.map((c) => [c.instanceId as CreatureKey, { state: c.state, visiting: false }]));
    expect([...replayed.values()].every((i) => i.state === 'idle')).toBe(true);
    const idle = createIdle(office, READY);
    tickIdle(idle, replayed, sceneOf(idle), READY, DOZE);
    tickIdle(idle, replayed, sceneOf(idle), READY + IDLE_THRESHOLD_MS - 1, DOZE);
    expect(modes(idle)).toEqual(['none', 'none', 'none', 'none', 'none']);
    tickIdle(idle, replayed, sceneOf(idle), READY + IDLE_THRESHOLD_MS, DOZE);
    expect(of(idle, 'opus').mode).toBe('dozing');
  });

  it('starts again whenever the state changes, as the clock sees it, so a creature back from work waits the whole threshold', () => {
    const idle = createIdle(office, READY);
    tickIdle(idle, inputs({ opus: { state: 'working' } }), sceneOf(idle), READY + 10_000, DOZE);
    tickIdle(idle, inputs(), sceneOf(idle), READY + 15_000, DOZE);
    tickIdle(idle, inputs(), sceneOf(idle), READY + IDLE_THRESHOLD_MS, DOZE);
    expect([of(idle, 'opus').mode, of(idle, 'neon').mode]).toEqual(['none', 'dozing']);
    tickIdle(idle, inputs(), sceneOf(idle), READY + 15_000 + IDLE_THRESHOLD_MS - 1, DOZE);
    expect(of(idle, 'opus').mode).toBe('none');
    tickIdle(idle, inputs(), sceneOf(idle), READY + 15_000 + IDLE_THRESHOLD_MS, DOZE);
    expect(of(idle, 'opus').mode).toBe('dozing');
  });

  it('only an idle creature idles: busy, waiting on the player or out of quota, it stays put', () => {
    const idle = createIdle(office, READY);
    const busy = inputs({ opus: { state: 'working' }, neon: { state: 'waiting_user' }, hydrogen: { state: 'exhausted' }, grok: { state: 'verifying' }, sonnet: { state: 'delegating' } });
    run(idle, busy, office.spawn, PANTRY, READY, READY + 3 * IDLE_THRESHOLD_MS);
    expect(modes(idle)).toEqual(['none', 'none', 'none', 'none', 'none']);
  });
});

describe('dozing or the pantry', () => {
  it('dozes at its seat, facing down, when rng says so', () => {
    const idle = createIdle(office, READY);
    tickIdle(idle, inputs(), sceneOf(idle), READY + IDLE_THRESHOLD_MS, DOZE);
    expect(of(idle, 'neon')).toMatchObject({ mode: 'dozing', tile: office.seats.neon, facing: 'down', pantry: null });
  });

  it('each picks on its own: the rng is asked once per creature, in seat order', () => {
    const picks = [0.9, 0.1, 0.9, 0.1, 0.1];
    const idle = createIdle(office, READY);
    tickIdle(idle, inputs(), sceneOf(idle), READY + IDLE_THRESHOLD_MS, () => picks.shift()!);
    expect(modes(idle)).toEqual(['to_pantry', 'dozing', 'to_pantry', 'dozing', 'dozing']);
    expect(picks).toEqual([]);
  });

  it('walks to a free pantry tile, the row by the counter first, never one another creature holds or walks to', () => {
    const idle = createIdle(office, READY);
    tickIdle(idle, inputs(), sceneOf(idle), READY + IDLE_THRESHOLD_MS, PANTRY);
    expect(MODEL_IDS.map((id) => of(idle, id).pantry)).toEqual([t(1, 2), t(2, 2), t(3, 2), t(4, 2), t(1, 3)]);
  });

  it('takes the next free tile when the player stands on one', () => {
    const idle = createIdle(office, READY, 1_000);
    tickIdle(idle, inputs({ neon: { state: 'working' }, hydrogen: { state: 'working' }, grok: { state: 'working' }, sonnet: { state: 'working' } }), sceneOf(idle, t(1, 2)), READY + 1_000, PANTRY);
    expect(of(idle, 'opus').pantry).toEqual(t(2, 2));
  });

  it('steps one tile per STEP_MS, then stands on its pantry tile facing the counter until new work', () => {
    const idle = createIdle(office, READY);
    const start = READY + IDLE_THRESHOLD_MS;
    tickIdle(idle, inputs(), sceneOf(idle), start, PANTRY);
    const first = { ...of(idle, 'opus').tile };
    expect(nextTo(first, office.seats.opus)).toBe(true);
    tickIdle(idle, inputs(), sceneOf(idle), start + STEP_MS - 1, PANTRY);
    expect(of(idle, 'opus').tile).toEqual(first);
    run(idle, inputs(), office.spawn, PANTRY, start + STEP_MS, start + 40 * STEP_MS);
    for (const [i, id] of MODEL_IDS.entries()) expect(of(idle, id), id).toMatchObject({ mode: 'at_pantry', tile: office.pantry[i], facing: 'up' });
    run(idle, inputs(), office.spawn, PANTRY, start + 41 * STEP_MS, start + 10 * IDLE_THRESHOLD_MS);
    expect(modes(idle)).toEqual(['at_pantry', 'at_pantry', 'at_pantry', 'at_pantry', 'at_pantry']);
  });
});

describe('new work or an exhausted quota', () => {
  /** Opus out on `mode`, everyone else busy at the seat. */
  function opusOut(mode: 'dozing' | 'to_pantry' | 'at_pantry'): { idle: Idle; at: number } {
    const idle = createIdle(office, READY);
    const others = inputs({ neon: { state: 'working' }, hydrogen: { state: 'working' }, grok: { state: 'working' }, sonnet: { state: 'working' } });
    const start = READY + IDLE_THRESHOLD_MS;
    tickIdle(idle, others, sceneOf(idle), start, mode === 'dozing' ? DOZE : PANTRY);
    let at = start;
    // Out on its way: three steps from the seat, so walking back takes more than one tick.
    const away = () => Math.abs(of(idle, 'opus').tile.x - office.seats.opus.x) + Math.abs(of(idle, 'opus').tile.y - office.seats.opus.y);
    while (of(idle, 'opus').mode !== mode || (mode === 'to_pantry' && away() < 3)) tickIdle(idle, others, sceneOf(idle), (at += STEP_MS), PANTRY);
    if (mode === 'to_pantry') expect(of(idle, 'opus').mode).toBe('to_pantry');
    return { idle, at };
  }

  it.each(['working', 'exhausted'] as const)('%s: a dozing creature wakes at once', (state) => {
    const { idle, at } = opusOut('dozing');
    tickIdle(idle, inputs({ opus: { state } }), sceneOf(idle), at + 1, DOZE);
    expect(of(idle, 'opus')).toMatchObject({ mode: 'none', tile: office.seats.opus, facing: 'down' });
  });

  it.each([
    ['working', 'to_pantry'],
    ['working', 'at_pantry'],
    ['exhausted', 'at_pantry'],
  ] as const)('%s: a creature %s walks back to its seat and sits facing down', (state, mode) => {
    const { idle, at } = opusOut(mode);
    expect(same(of(idle, 'opus').tile, office.seats.opus)).toBe(false);
    tickIdle(idle, inputs({ opus: { state } }), sceneOf(idle), at + STEP_MS, DOZE);
    expect(of(idle, 'opus')).toMatchObject({ mode: 'returning', pantry: null });
    run(idle, inputs({ opus: { state } }), office.spawn, DOZE, at + 2 * STEP_MS, at + 20 * STEP_MS);
    expect(of(idle, 'opus')).toMatchObject({ mode: 'none', tile: office.seats.opus, facing: 'down' });
  });

  it('never sits under the player: one still on its seat as it sets off for the pantry, when the player steps on and work starts, sits once the player steps off', () => {
    const idle = createIdle(office, READY);
    const seat = office.seats.opus;
    // Just set off, its first step not due yet: it does not block, so the player can step onto its seat.
    Object.assign(of(idle, 'opus'), { mode: 'to_pantry', pantry: office.pantry[0], nextStepAtMs: Number.POSITIVE_INFINITY });
    const busy = inputs({ opus: { state: 'working' } });
    tickIdle(idle, busy, sceneOf(idle, seat), READY + 1, DOZE);
    expect(of(idle, 'opus').mode).toBe('returning');
    tickIdle(idle, busy, sceneOf(idle, t(9, 8)), READY + 2, DOZE);
    expect(of(idle, 'opus')).toMatchObject({ mode: 'none', tile: seat, facing: 'down' });
  });

  it('waits while the player stands on its seat, and sits once the player steps off', () => {
    const { idle, at } = opusOut('at_pantry');
    const busy = inputs({ opus: { state: 'working' } });
    let ms = at + STEP_MS;
    for (; !nextTo(of(idle, 'opus').tile, office.seats.opus); ms += STEP_MS) run(idle, busy, t(9, 8), DOZE, ms, ms);
    run(idle, busy, office.seats.opus, DOZE, ms, ms + 30 * STEP_MS);
    expect(of(idle, 'opus').mode).toBe('returning');
    expect(nextTo(of(idle, 'opus').tile, office.seats.opus)).toBe(true);
    ms += 31 * STEP_MS;
    run(idle, busy, t(9, 8), DOZE, ms, ms);
    expect(of(idle, 'opus')).toMatchObject({ mode: 'none', tile: office.seats.opus, facing: 'down' });
  });
});

describe('a call wins', () => {
  it('a creature in the pantry walks to the player from where it stands, its idle state reset; its clock starts again once the visit ends', () => {
    const idle = createIdle(office, READY);
    const start = READY + IDLE_THRESHOLD_MS;
    run(idle, inputs(), office.spawn, PANTRY, start, start + 40 * STEP_MS);
    const pantryTile = { ...of(idle, 'opus').tile };
    expect(of(idle, 'opus').mode).toBe('at_pantry');

    // The scene calls with the creature's tile, then ticks the idle state with the visit under way.
    const visits: Visits = new Map();
    const callAt = start + 41 * STEP_MS;
    callVisitor(visits, { id: key('opus'), tier: 1, seat: office.seats.opus, from: pantryTile }, callAt);
    tickIdle(idle, inputs({ opus: { visiting: true } }), sceneOf(idle), callAt, PANTRY);
    expect(of(idle, 'opus')).toMatchObject({ mode: 'none', tile: office.seats.opus, pantry: null });
    tickVisits(visits, { office, player: office.spawn, seated: [] }, callAt);
    expect(nextTo(visits.get(key('opus'))!.tile, pantryTile)).toBe(true);

    // Its pantry tile is free again for the next creature that goes.
    expect([...idle.creatures.values()].some((c) => c.pantry && same(c.pantry, pantryTile))).toBe(false);

    // The visit ends at callAt + 30 s: the threshold counts from there.
    const endAt = callAt + 30_000;
    for (let ms = callAt + STEP_MS; ms < endAt; ms += STEP_MS) tickIdle(idle, inputs({ opus: { visiting: true } }), sceneOf(idle), ms, PANTRY);
    tickIdle(idle, inputs(), sceneOf(idle), endAt, DOZE);
    tickIdle(idle, inputs(), sceneOf(idle), endAt + IDLE_THRESHOLD_MS - STEP_MS, DOZE);
    expect(of(idle, 'opus').mode).toBe('none');
    tickIdle(idle, inputs(), sceneOf(idle), endAt + IDLE_THRESHOLD_MS, DOZE);
    expect(of(idle, 'opus').mode).toBe('dozing');
  });
});

describe('blocksPlayer', () => {
  it('only a creature on its own seat blocks the player, dozing included', () => {
    const blocking = VISIT_STATES.flatMap((visit) => (['none', 'dozing', 'to_pantry', 'at_pantry', 'returning'] as const).filter((mode) => blocksPlayer(visit, mode)).map((mode) => `${visit}/${mode}`));
    expect(blocking).toEqual(['seated/none', 'seated/dozing', 'queued/none', 'queued/dozing']);
  });
});
