/**
 * Idle fixed creatures (M4 D5): past a threshold with nothing to do, each one dozes at its seat or walks to a free
 * pantry tile and stays there until new work. Pure and driven by the clock and an injected rng: the renderer ticks it
 * (U3) and tweens each step, as it does for visits.
 */
import type { Office } from './office.ts';
import { fixedInstanceId } from './state-machine.ts';
import { MODEL_IDS, type AgentState, type CreatureKey, type Facing, type IdleMode, type Tile, type VisitState } from './types.ts';
import { facingOf, findPath, type VisitScene } from './visits.ts';
import { STEP_MS } from './motion.ts';

/** How long a creature has nothing to do before it dozes or heads for the pantry, in normal mode. */
export const IDLE_THRESHOLD_MS = 20_000;

export interface IdleCreature {
  seat: Tile;
  /** Where it stands while no visit moves it. */
  tile: Tile;
  facing: Facing;
  mode: IdleMode;
  /**
   * When its idle clock started: window ready, then each time its state changed or a visit began or ended, all read off
   * the clock that ticks it. A replayed event's own time never gets here.
   */
  sinceMs: number;
  /** What it did on the last tick, to see a change. */
  state: AgentState;
  visiting: boolean;
  /** The pantry tile it walks to or stands on; null in every other mode. */
  pantry: Tile | null;
  /** When it may take its next step. */
  nextStepAtMs: number;
}

export interface Idle {
  /** `Infinity` never idles: isolated mode without `PIXEL_OFFICE_IDLE_MS`. */
  thresholdMs: number;
  /** The five fixed creatures, in seat order: subagents never idle. */
  creatures: Map<CreatureKey, IdleCreature>;
}

/** What the scene tells the idle state about a creature each tick. */
export interface IdleInput {
  state: AgentState;
  /** A visit to the player is under way: the visit moves the creature, and its idle clock waits. */
  visiting: boolean;
}

/** Every fixed creature at its seat with nothing to do, its idle clock started at `readyAtMs`, when the window is ready. */
export function createIdle(office: Office, readyAtMs: number, thresholdMs = IDLE_THRESHOLD_MS): Idle {
  const creatures = new Map(
    MODEL_IDS.map((id): [CreatureKey, IdleCreature] => {
      const seat = office.seats[id];
      return [fixedInstanceId(id), { seat, tile: { ...seat }, facing: 'down', mode: 'none', sinceMs: readyAtMs, state: 'idle', visiting: false, pantry: null, nextStepAtMs: readyAtMs }];
    }),
  );
  return { thresholdMs, creatures };
}

/** The modes a creature spends on its own seat. */
const ON_SEAT: ReadonlySet<IdleMode> = new Set(['none', 'dozing']);
/** No visit, or one queued at the seat. */
const AT_SEAT: ReadonlySet<VisitState> = new Set(['seated', 'queued']);

/** Only a creature on its own seat blocks the player, dozing included; one out on a visit or an idle walk never does. */
export const blocksPlayer = (visit: VisitState, mode: IdleMode): boolean => AT_SEAT.has(visit) && ON_SEAT.has(mode);

const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;

function sitDown(c: IdleCreature): void {
  c.mode = 'none';
  c.tile = { ...c.seat };
  c.facing = 'down';
  c.pantry = null;
}

/** The first pantry tile nobody stands on or walks to, or null when every one is taken. */
function freePantry(idle: Idle, office: Office, player: Tile): Tile | null {
  const taken = [player, ...[...idle.creatures.values()].flatMap((c) => (c.pantry ? [c.pantry] : []))];
  return office.pantry.find((tile) => !taken.some((o) => same(o, tile))) ?? null;
}

/**
 * Moves every fixed creature's idle state on by a tick and a step at most. A creature on a visit sits out until
 * it is back on its seat; new work or an exhausted quota wakes a dozing one and sends one that is out back to its seat; an idle creature
 * past the threshold asks `rng` once: below 0.5 it dozes, otherwise it heads for a free pantry tile (or dozes when there
 * is none). Walkers never step onto the player or a seated creature, and find their path only when they step.
 */
export function tickIdle(idle: Idle, inputs: ReadonlyMap<CreatureKey, IdleInput>, { office, player, seated }: VisitScene, nowMs: number, rng: () => number): void {
  for (const [key, c] of idle.creatures) {
    const input = inputs.get(key);
    if (!input) continue;
    if (input.state !== c.state || input.visiting !== c.visiting) {
      c.state = input.state;
      c.visiting = input.visiting;
      c.sinceMs = nowMs;
    }
    if (input.visiting) {
      // A call wins: the visit takes it from where it stood and brings it back to its seat.
      sitDown(c);
      continue;
    }
    if (input.state !== 'idle') {
      if (c.mode === 'dozing') c.mode = 'none';
      if (c.mode === 'to_pantry' || c.mode === 'at_pantry') {
        c.mode = 'returning';
        c.pantry = null;
      }
    } else if (c.mode === 'none' && nowMs - c.sinceMs >= idle.thresholdMs) {
      const pantry = rng() < 0.5 ? null : freePantry(idle, office, player);
      c.mode = pantry ? 'to_pantry' : 'dozing';
      c.pantry = pantry;
    }
    if (c.mode !== 'to_pantry' && c.mode !== 'returning') continue;
    const goal = c.pantry ?? c.seat;
    if (!same(c.tile, goal) && nowMs >= c.nextStepAtMs) {
      const path = findPath(office, c.tile, goal, [player, ...seated]);
      if (path) {
        c.facing = facingOf(c.tile, path[0]);
        c.tile = path[0];
        c.nextStepAtMs = nowMs + STEP_MS;
      }
    }
    if (!same(c.tile, goal)) continue;
    if (c.mode === 'returning') {
      // Never sits under the player, who may have stepped onto the seat while it was setting off.
      if (!same(c.tile, player)) sitDown(c);
    } else {
      c.mode = 'at_pantry';
      c.facing = 'up';
    }
  }
}
