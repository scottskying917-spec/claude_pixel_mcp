/**
 * AI 找我 visits (M3 D5): a creature that calls the player walks to a free tile next to them, talks, then walks back
 * to its seat. Pure and driven by the clock: the renderer ticks it and tweens each step. M4: a visit can start where
 * the creature stands (an idle one in the pantry), and end at a door instead of the seat (a subagent that leaves).
 */
import { tileAt, type Office } from './office.ts';
import type { Facing, FindMeTier, Tile, VisitState } from './types.ts';
import { STEP_MS, stepTile } from './motion.ts';

export const VISIT_TALK_MS = 5_000;
/** A visit that has not reached the player this long after its call goes back to its seat. */
export const VISIT_GIVE_UP_MS = 15_000;

/** The four tiles around a tile, in the order the path search tries them. */
const AROUND: readonly Facing[] = ['up', 'left', 'right', 'down'];
/**
 * Where a visitor stands, between equally near tiles: beside the player first. The tile above is where the player's
 * head is drawn, so a visitor standing there looks like it stands on the player.
 */
const SPOT_ORDER: readonly Facing[] = ['left', 'right', 'down', 'up'];

export interface Visit {
  /** The creature on screen; the caller picks the key. */
  id: string;
  /** Decides what it says; a second call while visiting keeps the stronger tier. */
  tier: FindMeTier;
  /** Where it sits: it queues here while no tile next to the player is free. */
  seat: Tile;
  /** Where the way back ends: the seat, where it sits down, or a door, where it leaves the office. */
  home: Tile;
  tile: Tile;
  facing: Facing;
  /** `queued` waits at the seat for a free tile next to the player; one called away from its seat waits `going`. */
  state: Exclude<VisitState, 'seated'>;
  calledAtMs: number;
  /** When it may take its next step. */
  nextStepAtMs: number;
  /** While talking: when it heads back. */
  talkUntilMs: number;
}

/** Visits under way, in call order. A creature with none sits at its seat, facing down. */
export type Visits = Map<string, Visit>;

export interface VisitScene {
  office: Office;
  player: Tile;
  /** The tiles of creatures with no visit under way: nobody walks through them. */
  seated: readonly Tile[];
}

const key = ({ x, y }: Tile) => `${x},${y}`;
const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
/** The way a creature faces stepping from one tile to the next. */
export const facingOf = (from: Tile, to: Tile): Facing => (to.x > from.x ? 'right' : to.x < from.x ? 'left' : to.y < from.y ? 'up' : 'down');

/** 4-way BFS over non-solid tiles from `from`, never entering `avoid`: each reached tile's previous tile. */
function explore(office: Office, from: Tile, avoid: readonly Tile[]): Map<string, Tile | null> {
  const blocked = new Set(avoid.map(key));
  const previous = new Map<string, Tile | null>([[key(from), null]]);
  const queue = [from];
  for (let i = 0; i < queue.length; i++) {
    for (const facing of AROUND) {
      const next = stepTile(queue[i], facing);
      if (previous.has(key(next)) || blocked.has(key(next)) || tileAt(office, next)?.solid !== false) continue;
      previous.set(key(next), queue[i]);
      queue.push(next);
    }
  }
  return previous;
}

/** The tiles after the start up to `to`, or null when `to` was not reached. */
function pathIn(previous: Map<string, Tile | null>, to: Tile): Tile[] | null {
  if (!previous.has(key(to))) return null;
  const path: Tile[] = [];
  for (let tile: Tile | null = to; previous.get(key(tile)) !== null; tile = previous.get(key(tile))!) path.unshift(tile);
  return path;
}

/** The shortest 4-way path over non-solid tiles, never through `avoid`: the tiles after `from`, or null when there is none. */
export const findPath = (office: Office, from: Tile, to: Tile, avoid: readonly Tile[]): Tile[] | null => pathIn(explore(office, from, avoid), to);

/**
 * The shortest path to the nearest of `goals`, the first in `goals` order among equally near ones, from one search:
 * the tiles after `from` (none when `from` is a goal), or null when no goal can be reached.
 */
export function findPathToAny(office: Office, from: Tile, goals: readonly Tile[], avoid: readonly Tile[]): Tile[] | null {
  const reached = explore(office, from, avoid);
  let best: Tile[] | null = null;
  for (const goal of goals) {
    const path = pathIn(reached, goal);
    if (path && (!best || path.length < best.length)) best = path;
  }
  return best;
}

export interface VisitCall {
  id: string;
  tier: FindMeTier;
  seat: Tile;
  /** Where the creature stands when called; its seat by default. */
  from?: Tile;
  /** Where its way back ends; its seat by default. */
  home?: Tile;
}

/**
 * Someone calls the player. A visitor walking back turns around; one already on its way keeps going. `from` only
 * shapes a new visit; a `home` given later replaces the old one, so a subagent out on a call that then finishes
 * leaves by the door.
 */
export function callVisitor(visits: Visits, call: VisitCall, nowMs: number): void {
  const v = visits.get(call.id);
  if (!v) {
    const { id, tier, seat, from = seat, home = seat } = call;
    const state = same(from, seat) ? 'queued' : 'going';
    visits.set(id, { id, tier, seat: { ...seat }, home: { ...home }, tile: { ...from }, facing: 'down', state, calledAtMs: nowMs, nextStepAtMs: nowMs, talkUntilMs: 0 });
    return;
  }
  v.tier = Math.min(v.tier, call.tier) as FindMeTier;
  if (call.home) v.home = { ...call.home };
  // A new call is a new errand: one on its way starts its give-up clock again, one talking talks again.
  if (v.state === 'talking') v.talkUntilMs = nowMs + VISIT_TALK_MS;
  else {
    if (v.state === 'returning') v.state = 'going';
    v.calledAtMs = nowMs;
  }
}

/**
 * The creature starts new work: back to its seat at once. One still queued at a seat that is its home sits straight
 * away (a queued visitor blocks the player, so its seat is free); any other walks home, and sits only once the player
 * is off its seat.
 */
export function sendHome(visits: Visits, id: string): void {
  const v = visits.get(id);
  if (!v) return;
  if (v.state === 'queued' && same(v.tile, v.home)) visits.delete(id);
  else v.state = 'returning';
}

/**
 * A creature walks to `home` from `from` with no call to the player (M4 D6): a subagent coming in at a door, moving up
 * to a guest seat, or leaving. It stands where it is for a step's time first, so one coming in is seen on the door.
 * One already on a visit keeps it, and ends it at `home` instead. `seat` is where it sits: its home, unless it walks out
 * to a door, where `seat` is the spot it got up from, so `tickVisits` reports it gone once it gets there.
 */
export function walkTo(visits: Visits, id: string, from: Tile, home: Tile, nowMs: number, seat: Tile = home): void {
  const v = visits.get(id);
  if (v) Object.assign(v, { home: { ...home }, seat: { ...seat } });
  else visits.set(id, { id, tier: 2, seat: { ...seat }, home: { ...home }, tile: { ...from }, facing: 'down', state: 'returning', calledAtMs: nowMs, nextStepAtMs: nowMs + STEP_MS, talkUntilMs: 0 });
}

export const visitStateOf =(visits: Visits, id: string): VisitState => visits.get(id)?.state ?? 'seated';

function step(v: Visit, to: Tile, nowMs: number): void {
  v.facing = facingOf(v.tile, to);
  v.tile = to;
  v.nextStepAtMs = nowMs + STEP_MS;
}

function talk(v: Visit, player: Tile, nowMs: number): void {
  v.state = 'talking';
  v.facing = facingOf(v.tile, player);
  v.talkUntilMs = nowMs + VISIT_TALK_MS;
}

/**
 * Moves every visit on by at most one step. Visitors walk through each other but never onto the player or a seated
 * creature, and each one ends on its own tile next to the player: the nearest by path among the free ones, taken in
 * call order. With no free tile, a visitor still at its seat queues there, and one on its way waits where it is.
 * Returns the visitors that reached a home other than their seat this tick, in call order: they left the office.
 */
export function tickVisits(visits: Visits, { office, player, seated }: VisitScene, nowMs: number): string[] {
  for (const v of visits.values()) {
    if (v.state === 'talking' && nowMs >= v.talkUntilMs) v.state = 'returning';
    if ((v.state === 'going' || v.state === 'queued') && nowMs - v.calledAtMs >= VISIT_GIVE_UP_MS) v.state = 'returning';
  }
  const all = [...visits.values()];
  /** The player, the seated, and every other visitor waiting at its seat. */
  const avoidFor = (v: Visit) => [player, ...seated, ...all.filter((o) => o !== v && o.state === 'queued').map((o) => o.seat)];
  const spots = SPOT_ORDER.map((f) => stepTile(player, f)).filter((s) => tileAt(office, s)?.solid === false && !seated.some((o) => same(o, s)));
  // The tile above is a last resort: a visitor stops there only when it can reach no tile beside or below the player,
  // so one walking past it on the way to the side keeps going.
  const above = stepTile(player, 'up');
  const beside = spots.filter((s) => !same(s, above));
  const overhead = spots.filter((s) => same(s, above));
  const claimed = new Set(all.filter((v) => v.state === 'talking').map((v) => key(v.tile)));
  const seekers = all.filter((v) => v.state === 'going' || v.state === 'queued');

  for (const v of seekers) {
    if (!claimed.has(key(v.tile)) && beside.some((s) => same(s, v.tile))) {
      claimed.add(key(v.tile));
      talk(v, player, nowMs);
    }
  }
  for (const v of seekers.filter((s) => s.state !== 'talking')) {
    const reached = explore(office, v.tile, avoidFor(v));
    const nearest = (candidates: readonly Tile[]) => {
      let best: Tile[] | null = null;
      for (const spot of candidates) {
        const path = claimed.has(key(spot)) ? null : pathIn(reached, spot);
        if (path && (!best || path.length < best.length)) best = path;
      }
      return best;
    };
    const best = nearest(beside) ?? nearest(overhead);
    if (!best) {
      if (same(v.tile, v.seat)) v.state = 'queued';
      continue;
    }
    if (best.length === 0) {
      // Already on the tile above, and nothing beside or below can be reached.
      claimed.add(key(v.tile));
      talk(v, player, nowMs);
      continue;
    }
    const spot = best.at(-1)!;
    claimed.add(key(spot));
    v.state = 'going';
    if (nowMs < v.nextStepAtMs) continue;
    step(v, best[0], nowMs);
    if (same(v.tile, spot)) talk(v, player, nowMs);
  }
  const left: string[] = [];
  for (const v of all.filter((r) => r.state === 'returning')) {
    if (!same(v.tile, v.home) && nowMs >= v.nextStepAtMs) {
      const path = findPath(office, v.tile, v.home, avoidFor(v));
      if (path) step(v, path[0], nowMs);
    }
    // Never sit down under the player, who may have stepped onto the seat while the visitor was out.
    if (!same(v.tile, v.home) || same(v.tile, player)) continue;
    visits.delete(v.id);
    if (!same(v.home, v.seat)) left.push(v.id);
  }
  return left;
}
