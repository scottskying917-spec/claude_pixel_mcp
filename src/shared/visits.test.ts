import { describe, expect, it } from 'vitest';
import { OFFICE_ROWS, parseOffice, tileAt } from './office.ts';
import type { ModelId, Tile } from './types.ts';
import { VISIT_GIVE_UP_MS, VISIT_TALK_MS, callVisitor, findPath, sendHome, tickVisits, visitStateOf, type VisitScene, type Visits } from './visits.ts';
import { STEP_MS } from './world.ts';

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
