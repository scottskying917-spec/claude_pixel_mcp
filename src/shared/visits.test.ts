import { describe, expect, it } from 'vitest';
import { OFFICE_ROWS, parseOffice, tileAt } from './office.ts';
import type { ModelId, Tile } from './types.ts';
import { VISIT_GIVE_UP_MS, VISIT_TALK_MS, callVisitor, findPath, findPathToAny, sendHome, tickVisits, visitStateOf, walkTo, type VisitScene, type Visits } from './visits.ts';
import { STEP_MS } from './motion.ts';

const office = parseOffice(OFFICE_ROWS);
const t = (x: number, y: number): Tile => ({ x, y });
const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const nextTo = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
/** The seats of every creature but these: they sit, so nobody walks through them. */
const seatedBut = (...away: ModelId[]) => Object.entries(office.seats).filter(([id]) => !away.includes(id as ModelId)).map(([, seat]) => seat);
const scene = (player: Tile, seated: readonly Tile[]): VisitScene => ({ office, player, seated });

/** Ticks every STEP_MS from `fromMs` to `toMs`, and checks on every tick that no visitor stands on the player or on anything solid. */
function run(visits: Visits, sceneAt: VisitScene | ((ms: number) => VisitScene), fromMs: number, toMs: number): void {
  for (let ms = fromMs; ms <= toMs; ms += STEP_MS) {
    const s = typeof sceneAt === 'function' ? sceneAt(ms) : sceneAt;
    tickVisits(visits, s, ms);
    for (const v of visits.values()) {
      expect(same(v.tile, s.player), `${v.id} on the player at ${ms}`).toBe(false);
      expect(tileAt(office, v.tile)?.solid, `${v.id} on a solid tile at ${ms}`).toBe(false);
    }
  }
}

describe('findPath', () => {
  const walk = (from: Tile, to: Tile, avoid: Tile[] = []) => {
    const path = findPath(office, from, to, avoid);
    expect(path, 'a path').not.toBeNull();
    for (const tile of path!) expect(tileAt(office, tile)?.solid, JSON.stringify(tile)).toBe(false);
    path!.forEach((tile, i) => expect(nextTo(tile, i === 0 ? from : path![i - 1])).toBe(true));
    expect(path!.at(-1)).toEqual(to);
    return path!;
  };

  it('goes around a desk', () => {
    expect(walk(office.seats.opus, t(5, 6))).toHaveLength(4);
  });

  it('goes around the terminal', () => {
    expect(walk(t(11, 12), t(13, 12))).toHaveLength(4);
  });

  it('goes around the file icon and the cabinet', () => {
    expect(walk(t(14, 1), t(18, 1))).toHaveLength(6);
  });

  it('crosses the office in the fewest steps, around the walls and the desks', () => {
    expect(walk(office.spawn, t(16, 2))).toHaveLength(16);
  });

  it('never goes through a tile it must avoid, such as the player', () => {
    const path = walk(t(9, 6), t(9, 8), [t(9, 7)]);
    expect(path.some((tile) => same(tile, t(9, 7)))).toBe(false);
    expect(path).toHaveLength(4);
  });

  it('is null when nothing reaches the goal', () => {
    expect(findPath(office, t(9, 8), t(18, 1), [t(18, 2)])).toBeNull();
    expect(findPath(office, t(9, 8), t(16, 1), [])).toBeNull();
  });
});

describe('findPathToAny', () => {
  it('walks to the nearest goal, around what it must avoid', () => {
    // From the spawn the tile below the board is 9 steps up; the one right of the cabinet is much further.
    expect(findPathToAny(office, office.spawn, [t(18, 1), t(9, 2)], [])?.at(-1)).toEqual(t(9, 2));
    const around = findPathToAny(office, t(9, 6), [t(9, 8)], [t(9, 7)])!;
    expect(around.some((tile) => same(tile, t(9, 7)))).toBe(false);
    expect(around).toHaveLength(4);
  });

  it('takes the first in goal order between two equally near goals', () => {
    expect(findPathToAny(office, office.spawn, [t(12, 11), t(11, 12)], [])?.at(-1)).toEqual(t(12, 11));
    expect(findPathToAny(office, office.spawn, [t(11, 12), t(12, 11)], [])?.at(-1)).toEqual(t(11, 12));
  });

  it('is empty on a goal, and null when no goal can be reached', () => {
    expect(findPathToAny(office, office.spawn, [t(3, 3), office.spawn], [])).toEqual([]);
    expect(findPathToAny(office, t(9, 8), [t(16, 1), t(18, 1)], [t(18, 2)])).toBeNull();
    expect(findPathToAny(office, office.spawn, [], [])).toBeNull();
  });
});

describe('a visit', () => {
  it('walks to the nearest free tile next to the player, talks facing them, then walks back and sits', () => {
    const visits: Visits = new Map();
    const s = scene(t(10, 5), seatedBut('neon'));
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    run(visits, s, 0, STEP_MS);
    expect(visits.get('neon')).toMatchObject({ state: 'talking', tile: t(9, 5), facing: 'right', tier: 2 });
    run(visits, s, 2 * STEP_MS, STEP_MS + VISIT_TALK_MS - STEP_MS);
    expect(visitStateOf(visits, 'neon')).toBe('talking');
    run(visits, s, STEP_MS + VISIT_TALK_MS, STEP_MS + VISIT_TALK_MS);
    expect(visitStateOf(visits, 'neon')).toBe('returning');
    run(visits, s, 2 * STEP_MS + VISIT_TALK_MS, 3 * STEP_MS + VISIT_TALK_MS);
    expect(visitStateOf(visits, 'neon')).toBe('seated');
    expect(visits.has('neon')).toBe(false);
  });

  it('stands beside or below the player, not on the tile above where its head is drawn, even when that is nearer', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    run(visits, scene(t(9, 8), seatedBut('neon')), 0, 12 * STEP_MS);
    const neon = visits.get('neon')!;
    expect(neon.state).toBe('talking');
    expect(nextTo(neon.tile, t(9, 8)) && neon.tile.y >= 8).toBe(true);
  });

  it('stands above the player only when no other tile next to them is free', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    run(visits, scene(t(9, 8), [...seatedBut('neon'), t(8, 8), t(10, 8), t(9, 9)]), 0, 12 * STEP_MS);
    expect(visits.get('neon')).toMatchObject({ state: 'talking', tile: t(9, 7) });
  });

  it('never sits down under the player: a visitor that talked at its seat waits until the player steps off', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'opus', tier: 1, seat: office.seats.opus }, 0);
    tickVisits(visits, scene(t(4, 4), seatedBut('opus')), 0);
    const onSeat = scene(office.seats.opus, seatedBut('opus'));
    tickVisits(visits, onSeat, VISIT_TALK_MS);
    expect(visitStateOf(visits, 'opus')).toBe('returning');
    sendHome(visits, 'opus');
    tickVisits(visits, onSeat, VISIT_TALK_MS + STEP_MS);
    expect(visitStateOf(visits, 'opus')).toBe('returning');
    tickVisits(visits, scene(t(4, 4), seatedBut('opus')), VISIT_TALK_MS + 2 * STEP_MS);
    expect(visitStateOf(visits, 'opus')).toBe('seated');
  });

  it('sendHome never seats a visitor under the player either', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'opus', tier: 1, seat: office.seats.opus }, 0);
    tickVisits(visits, scene(t(4, 4), seatedBut('opus')), 0);
    sendHome(visits, 'opus');
    expect(visitStateOf(visits, 'opus')).toBe('returning');
    tickVisits(visits, scene(office.seats.opus, seatedBut('opus')), STEP_MS);
    expect(visitStateOf(visits, 'opus')).toBe('returning');
  });

  it('a new call restarts the give-up clock of a visitor still on its way', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    callVisitor(visits, { id: 'neon', tier: 1, seat: office.seats.neon }, VISIT_GIVE_UP_MS - STEP_MS);
    tickVisits(visits, scene(t(9, 8), seatedBut('neon')), VISIT_GIVE_UP_MS);
    expect(visits.get('neon')).toMatchObject({ state: 'going', tier: 1 });
  });

  it('talks at once from its seat when the player stands next to it', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'opus', tier: 1, seat: office.seats.opus }, 0);
    run(visits, scene(t(4, 4), seatedBut('opus')), 0, 0);
    expect(visits.get('opus')).toMatchObject({ state: 'talking', tile: office.seats.opus, facing: 'left' });
  });

  // Beside the player first: the tile above is where the player's head is drawn, so a visitor there stands on it.
  it.each([
    ['left over up', t(7, 6), t(8, 8)],
    ['right over up', t(11, 6), t(10, 8)],
    ['left over down', t(7, 10), t(8, 8)],
    ['right over down', t(11, 10), t(10, 8)],
  ])('breaks a tie between equally near tiles %s', (_, seat, expected) => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'x', tier: 2, seat }, 0);
    run(visits, scene(t(9, 8), []), 0, 10 * STEP_MS);
    expect(visits.get('x')).toMatchObject({ state: 'talking', tile: expected });
  });

  it('gives two visitors two different tiles', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    callVisitor(visits, { id: 'hydrogen', tier: 2, seat: office.seats.hydrogen }, 0);
    run(visits, scene(t(9, 8), seatedBut('neon', 'hydrogen')), 0, 10 * STEP_MS);
    const [neon, hydrogen] = [visits.get('neon')!, visits.get('hydrogen')!];
    expect([neon.state, hydrogen.state]).toEqual(['talking', 'talking']);
    expect(neon.tile).toEqual(t(8, 8));
    expect(hydrogen.tile).toEqual(t(10, 8));
  });

  it('queues at its seat while no tile next to the player is free, and sets off once one is', () => {
    const visits: Visits = new Map();
    const s = scene(t(18, 1), seatedBut('grok', 'sonnet'));
    callVisitor(visits, { id: 'grok', tier: 2, seat: office.seats.grok }, 0);
    callVisitor(visits, { id: 'sonnet', tier: 2, seat: office.seats.sonnet }, 0);
    run(visits, s, 0, 0);
    expect(visits.get('sonnet')).toMatchObject({ state: 'queued', tile: office.seats.sonnet });
    run(visits, s, STEP_MS, 5 * STEP_MS);
    expect(visits.get('grok')).toMatchObject({ state: 'talking', tile: t(18, 2) });
    run(visits, s, 6 * STEP_MS, 5 * STEP_MS + VISIT_TALK_MS - STEP_MS);
    expect(visitStateOf(visits, 'sonnet')).toBe('queued');
    run(visits, s, 5 * STEP_MS + VISIT_TALK_MS, 5 * STEP_MS + VISIT_TALK_MS);
    expect([visitStateOf(visits, 'grok'), visitStateOf(visits, 'sonnet')]).toEqual(['returning', 'going']);
    run(visits, s, 6 * STEP_MS + VISIT_TALK_MS, 10 * STEP_MS + VISIT_TALK_MS);
    expect(visits.get('sonnet')).toMatchObject({ state: 'talking', tile: t(18, 2) });
  });

  it('re-targets when the player moves', () => {
    const visits: Visits = new Map();
    const seated = seatedBut('neon');
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    run(visits, (ms) => scene(ms < 2 * STEP_MS ? t(9, 8) : t(12, 8), seated), 0, 12 * STEP_MS);
    const neon = visits.get('neon')!;
    expect(neon.state).toBe('talking');
    expect([nextTo(neon.tile, t(12, 8)), nextTo(neon.tile, t(9, 8))]).toEqual([true, false]);
  });

  it('gives up queueing after 15 s', () => {
    const visits: Visits = new Map();
    const s = scene(t(18, 1), [...seatedBut('neon'), t(18, 2)]);
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    run(visits, s, 0, VISIT_GIVE_UP_MS - STEP_MS);
    expect(visitStateOf(visits, 'neon')).toBe('queued');
    run(visits, s, VISIT_GIVE_UP_MS, VISIT_GIVE_UP_MS);
    expect(visitStateOf(visits, 'neon')).toBe('seated');
  });

  it('gives up walking after 15 s when it cannot reach the player, and walks back', () => {
    const visits: Visits = new Map();
    const seated = seatedBut('neon');
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    const sceneAt = (ms: number) => (ms < 2 * STEP_MS ? scene(t(9, 8), seated) : scene(t(18, 1), [...seated, t(18, 2)]));
    run(visits, sceneAt, 0, VISIT_GIVE_UP_MS - STEP_MS);
    const away = visits.get('neon')!;
    expect(away.state).toBe('going');
    expect(same(away.tile, office.seats.neon)).toBe(false);
    run(visits, sceneAt, VISIT_GIVE_UP_MS, VISIT_GIVE_UP_MS);
    expect(visitStateOf(visits, 'neon')).toBe('returning');
    run(visits, sceneAt, VISIT_GIVE_UP_MS + STEP_MS, VISIT_GIVE_UP_MS + 3 * STEP_MS);
    expect(visitStateOf(visits, 'neon')).toBe('seated');
  });

  it('walks back at once when new work starts', () => {
    const visits: Visits = new Map();
    const s = scene(t(9, 8), seatedBut('neon'));
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    run(visits, s, 0, STEP_MS);
    sendHome(visits, 'neon');
    expect(visitStateOf(visits, 'neon')).toBe('returning');
    run(visits, s, 2 * STEP_MS, 3 * STEP_MS);
    expect(visitStateOf(visits, 'neon')).toBe('seated');
  });

  it('a queued visitor sent home simply stays seated', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    sendHome(visits, 'neon');
    expect(visitStateOf(visits, 'neon')).toBe('seated');
  });

  it('a new call while walking back turns it around, the stronger tier kept', () => {
    const visits: Visits = new Map();
    const s = scene(t(9, 8), seatedBut('neon'));
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    run(visits, s, 0, STEP_MS);
    sendHome(visits, 'neon');
    callVisitor(visits, { id: 'neon', tier: 1, seat: office.seats.neon }, 2 * STEP_MS);
    expect(visits.get('neon')).toMatchObject({ state: 'going', tier: 1 });
    run(visits, s, 2 * STEP_MS, 10 * STEP_MS);
    const neon = visits.get('neon')!;
    expect(neon.state).toBe('talking');
    expect(nextTo(neon.tile, t(9, 8)) && neon.tile.y >= 8).toBe(true);
  });
});

describe('a visit that starts away from the seat (M4: an idle creature in the pantry)', () => {
  const pantry = t(2, 2);

  it('walks to the player from where it stands, not from its seat, then back to its seat and sits', () => {
    const visits: Visits = new Map();
    const s = scene(t(9, 8), seatedBut('opus'));
    callVisitor(visits, { id: 'opus', tier: 1, seat: office.seats.opus, from: pantry }, 0);
    expect(visits.get('opus')).toMatchObject({ state: 'going', tile: pantry });
    run(visits, s, 0, 0);
    expect(nextTo(visits.get('opus')!.tile, pantry)).toBe(true);
    run(visits, s, STEP_MS, 20 * STEP_MS);
    const opus = visits.get('opus')!;
    expect(opus.state).toBe('talking');
    expect(nextTo(opus.tile, t(9, 8))).toBe(true);
    run(visits, s, opus.talkUntilMs, opus.talkUntilMs + 20 * STEP_MS);
    expect(visitStateOf(visits, 'opus')).toBe('seated');
  });

  it('with no free tile next to the player, waits where it stands without queueing, then gives up and walks to its seat', () => {
    const visits: Visits = new Map();
    const s = scene(t(18, 1), [...seatedBut('opus'), t(18, 2)]);
    callVisitor(visits, { id: 'opus', tier: 1, seat: office.seats.opus, from: pantry }, 0);
    run(visits, s, 0, VISIT_GIVE_UP_MS - STEP_MS);
    expect(visits.get('opus')).toMatchObject({ state: 'going', tile: pantry });
    run(visits, s, VISIT_GIVE_UP_MS, VISIT_GIVE_UP_MS + 10 * STEP_MS);
    expect(visitStateOf(visits, 'opus')).toBe('seated');
  });

  it('new work sends it to its seat, never seating it where it stood', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'opus', tier: 1, seat: office.seats.opus, from: pantry }, 0);
    sendHome(visits, 'opus');
    expect(visits.get('opus')).toMatchObject({ state: 'returning', tile: pantry });
    run(visits, scene(t(9, 8), seatedBut('opus')), 0, 10 * STEP_MS);
    expect(visitStateOf(visits, 'opus')).toBe('seated');
  });
});

describe('a visit that ends at a door (M4: a subagent that leaves)', () => {
  const guestSeat = office.guestSeats[1];
  const door = office.doors[0];

  /** Ticks every STEP_MS and collects what each tick reports as gone, with the time. */
  function leaving(visits: Visits, s: VisitScene, fromMs: number, toMs: number): [string, number][] {
    const left: [string, number][] = [];
    for (let ms = fromMs; ms <= toMs; ms += STEP_MS) {
      for (const id of tickVisits(visits, s, ms)) left.push([id, ms]);
      for (const v of visits.values()) expect(same(v.tile, s.player), `${v.id} on the player at ${ms}`).toBe(false);
    }
    return left;
  }

  it('talks, walks to the door, and is reported gone once, on the tick it gets there', () => {
    const visits: Visits = new Map();
    const s = scene(t(9, 8), seatedBut());
    callVisitor(visits, { id: 'subagent:a1', tier: 2, seat: guestSeat, home: door }, 0);
    expect(leaving(visits, s, 0, 10 * STEP_MS)).toEqual([]);
    const v = visits.get('subagent:a1')!;
    expect(v.state).toBe('talking');
    const gone = leaving(visits, s, v.talkUntilMs, v.talkUntilMs + 20 * STEP_MS);
    expect(gone).toHaveLength(1);
    expect(gone[0][0]).toBe('subagent:a1');
    expect(visits.has('subagent:a1')).toBe(false);
  });

  it('a later call that names a new home takes it: a subagent out on a Tier 1 call that then finishes leaves by the door', () => {
    const visits: Visits = new Map();
    const s = scene(t(9, 8), seatedBut());
    callVisitor(visits, { id: 'subagent:a1', tier: 1, seat: guestSeat }, 0);
    leaving(visits, s, 0, 2 * STEP_MS);
    callVisitor(visits, { id: 'subagent:a1', tier: 2, seat: guestSeat, home: door }, 3 * STEP_MS);
    expect(leaving(visits, s, 3 * STEP_MS, 15 * STEP_MS)).toEqual([]);
    const v = visits.get('subagent:a1')!;
    expect(v).toMatchObject({ state: 'talking', tier: 1, home: door });
    expect(leaving(visits, s, v.talkUntilMs, v.talkUntilMs + 30 * STEP_MS).map(([id]) => id)).toEqual(['subagent:a1']);
  });

  it('steps onto the door last: the tick before it is reported, it stands next to the door', () => {
    const visits: Visits = new Map();
    const s = scene(t(9, 8), seatedBut());
    callVisitor(visits, { id: 'subagent:a1', tier: 2, seat: guestSeat, home: door }, 0);
    leaving(visits, s, 0, 10 * STEP_MS);
    const v = visits.get('subagent:a1')!;
    let last = v.tile;
    for (let ms = v.talkUntilMs; visits.has('subagent:a1'); ms += STEP_MS) {
      last = visits.get('subagent:a1')!.tile;
      tickVisits(visits, s, ms);
    }
    expect(nextTo(last, door)).toBe(true);
  });

  it('a visitor that sits back at its seat is never reported gone', () => {
    const visits: Visits = new Map();
    const s = scene(t(9, 8), seatedBut('neon'));
    callVisitor(visits, { id: 'neon', tier: 2, seat: office.seats.neon }, 0);
    expect(leaving(visits, s, 0, VISIT_TALK_MS + 20 * STEP_MS)).toEqual([]);
    expect(visitStateOf(visits, 'neon')).toBe('seated');
  });

  it('waits while the player stands on its door, and leaves once the player steps off', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'subagent:a1', tier: 2, seat: guestSeat, home: door }, 0);
    sendHome(visits, 'subagent:a1');
    const away = scene(t(5, 10), seatedBut());
    let ms = 0;
    for (; !nextTo(visits.get('subagent:a1')!.tile, door); ms += STEP_MS) expect(leaving(visits, away, ms, ms)).toEqual([]);
    expect(leaving(visits, scene(door, seatedBut()), ms, ms + 30 * STEP_MS)).toEqual([]);
    expect(visits.get('subagent:a1')!.state).toBe('returning');
    ms += 31 * STEP_MS;
    expect(leaving(visits, away, ms, ms)).toEqual([['subagent:a1', ms]]);
  });

  it('a leaving visitor that gives up walks out too, and one queued at its seat that is sent home walks out rather than vanishing', () => {
    const blocked = scene(t(18, 1), [...seatedBut(), t(18, 2)]);
    const gaveUp: Visits = new Map();
    callVisitor(gaveUp, { id: 'subagent:a1', tier: 2, seat: guestSeat, home: door }, 0);
    expect(leaving(gaveUp, blocked, 0, VISIT_GIVE_UP_MS - STEP_MS)).toEqual([]);
    expect(gaveUp.get('subagent:a1')).toMatchObject({ state: 'queued', tile: guestSeat });
    expect(leaving(gaveUp, blocked, VISIT_GIVE_UP_MS, VISIT_GIVE_UP_MS + 20 * STEP_MS).map(([id]) => id)).toEqual(['subagent:a1']);

    const sent: Visits = new Map();
    callVisitor(sent, { id: 'subagent:a2', tier: 2, seat: guestSeat, home: door }, 0);
    sendHome(sent, 'subagent:a2');
    expect(sent.get('subagent:a2')).toMatchObject({ state: 'returning', tile: guestSeat });
    expect(leaving(sent, blocked, 0, 20 * STEP_MS).map(([id]) => id)).toEqual(['subagent:a2']);
  });
});

describe('a walk with no call to the player (M4 D6: a subagent coming in, moving up, or leaving)', () => {
  const door = office.doors[0];
  const guestSeat = office.guestSeats[0];

  it("stands on the door a step's time, walks to its home and stays there, never talking and never reported gone", () => {
    const visits: Visits = new Map();
    const s = scene(t(9, 11), seatedBut());
    walkTo(visits, 'subagent:a1', door, guestSeat, 0);
    expect(visits.get('subagent:a1')).toMatchObject({ state: 'returning', tile: door, home: guestSeat });
    // It stands on the door for a step's time first, so one coming in is seen there.
    tickVisits(visits, s, STEP_MS - 1);
    expect(visits.get('subagent:a1')!.tile).toEqual(door);
    for (let ms = STEP_MS; ms <= 40 * STEP_MS; ms += STEP_MS) {
      expect(tickVisits(visits, s, ms)).toEqual([]);
      expect(visits.get('subagent:a1')?.state ?? 'seated', `at ${ms}`).not.toBe('talking');
    }
    expect(visits.has('subagent:a1')).toBe(false);
  });

  it('a creature already on a visit keeps it and ends it at the new home: one called while walking in sits down where it was going', () => {
    const visits: Visits = new Map();
    const s = scene(t(9, 8), seatedBut());
    callVisitor(visits, { id: 'subagent:a1', tier: 1, seat: office.waitingTiles[0] }, 0);
    walkTo(visits, 'subagent:a1', t(1, 1), guestSeat, 0);
    expect(visits.get('subagent:a1')).toMatchObject({ state: 'queued', tile: office.waitingTiles[0], seat: guestSeat, home: guestSeat });
    run(visits, s, 0, 10 * STEP_MS);
    const v = visits.get('subagent:a1')!;
    expect(v.state).toBe('talking');
    // It moved up, it did not leave: never reported gone.
    for (let ms = v.talkUntilMs; ms <= v.talkUntilMs + 30 * STEP_MS; ms += STEP_MS) expect(tickVisits(visits, s, ms)).toEqual([]);
    expect(visits.has('subagent:a1')).toBe(false);
    expect(v.tile).toEqual(guestSeat);
  });

  it('one walking from its spot out to a door is reported gone on the tick it gets there; sent out while on a visit, it keeps that seat', () => {
    const s = scene(t(9, 11), seatedBut());
    const left = (visits: Visits) => {
      const gone: string[] = [];
      for (let ms = STEP_MS; ms <= 80 * STEP_MS; ms += STEP_MS) gone.push(...tickVisits(visits, s, ms));
      return gone;
    };
    const walking: Visits = new Map();
    walkTo(walking, 'subagent:a1', guestSeat, door, 0, guestSeat);
    expect(walking.get('subagent:a1')).toMatchObject({ seat: guestSeat, home: door });
    expect(left(walking)).toEqual(['subagent:a1']);
    const visiting: Visits = new Map();
    callVisitor(visiting, { id: 'subagent:a1', tier: 1, seat: guestSeat }, 0);
    walkTo(visiting, 'subagent:a1', guestSeat, door, 0, guestSeat);
    expect(visiting.get('subagent:a1')).toMatchObject({ seat: guestSeat, home: door });
    expect(left(visiting)).toEqual(['subagent:a1']);
  });

  it('never sits on the player: it waits while the player stands on its home, and sits once the player steps off', () => {
    const visits: Visits = new Map();
    walkTo(visits, 'subagent:a1', door, guestSeat, 0);
    run(visits, scene(guestSeat, seatedBut()), 0, 40 * STEP_MS);
    expect(visits.get('subagent:a1')).toMatchObject({ state: 'returning' });
    run(visits, scene(t(9, 11), seatedBut()), 41 * STEP_MS, 80 * STEP_MS);
    expect(visits.has('subagent:a1')).toBe(false);
  });
});
