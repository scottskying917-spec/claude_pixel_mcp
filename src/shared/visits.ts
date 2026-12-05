/**
 * AI 找我 visits (M3 D5): a creature that calls the player walks to a free tile next to them, talks, then walks back
 * to its seat. Pure and driven by the clock: the renderer ticks it and tweens each step.
 */
import { tileAt, type Office } from './office.ts';
import type { Facing, FindMeTier, Tile, VisitState } from './types.ts';
import { STEP_MS, stepTile } from './world.ts';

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
  seat: Tile;
  tile: Tile;
  facing: Facing;
  /** `queued` waits at the seat for a free tile next to the player. */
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
const facingOf = (from: Tile, to: Tile): Facing => (to.x > from.x ? 'right' : to.x < from.x ? 'left' : to.y < from.y ? 'up' : 'down');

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

/** Someone calls the player. A visitor walking back turns around; one already on its way keeps going. */
export function callVisitor(visits: Visits, call: { id: string; tier: FindMeTier; seat: Tile }, nowMs: number): void {
  const v = visits.get(call.id);
  if (!v) {
    const { id, tier, seat } = call;
    visits.set(id, { id, tier, seat: { ...seat }, tile: { ...seat }, facing: 'down', state: 'queued', calledAtMs: nowMs, nextStepAtMs: nowMs, talkUntilMs: 0 });
    return;
  }
  v.tier = Math.min(v.tier, call.tier) as FindMeTier;
  // A new call is a new errand: one on its way starts its give-up clock again, one talking talks again.
  if (v.state === 'talking') v.talkUntilMs = nowMs + VISIT_TALK_MS;
  else {
    if (v.state === 'returning') v.state = 'going';
    v.calledAtMs = nowMs;
  }
}

/**
 * The creature starts new work: back to its seat at once. One still queued sits straight away (a queued visitor
 * blocks the player, so its seat is free); any other walks back, and sits only once the player is off its seat.
 */
export function sendHome(visits: Visits, id: string): void {
  const v = visits.get(id);
  if (!v) return;
  if (v.state === 'queued') visits.delete(id);
  else v.state = 'returning';
}

export const visitStateOf = (visits: Visits, id: string): VisitState => visits.get(id)?.state ?? 'seated';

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
 */
export function tickVisits(visits: Visits, { office, player, seated }: VisitScene, nowMs: number): void {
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
  for (const v of all.filter((r) => r.state === 'returning')) {
    if (!same(v.tile, v.seat) && nowMs >= v.nextStepAtMs) {
      const path = findPath(office, v.tile, v.seat, avoidFor(v));
      if (path) step(v, path[0], nowMs);
    }
    // Never sit down under the player, who may have stepped onto the seat while the visitor was out.
    if (same(v.tile, v.seat) && !same(v.tile, player)) visits.delete(v.id);
  }
}
