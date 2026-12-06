/** What one 「AI 找我」 push does in the renderer, as pure functions: who walks over, what it says, what is counted. */
import type { Office } from '../shared/office.ts';
import { FIND_ME_SPEECH } from '../shared/plain-text.ts';
import { fixedInstanceId } from '../shared/state-machine.ts';
import type { ActivityState, CreatureKey, FindMeEvent, FindMeTier, NotifyCounters, Tile } from '../shared/types.ts';
import type { Visit } from '../shared/visits.ts';

/** How long the in-window banner shows a toast-worthy call (D6). */
export const BANNER_MS = 5_000;

/**
 * The visit a call starts, keyed by the creature on screen. A subagent's call comes from model `sonnet`, so it walks
 * the Sonnet seat's creature, `model:sonnet`, until U4 gives every subagent its own.
 */
export const visitCall = (event: Pick<FindMeEvent, 'model' | 'tier'>, office: Office): { id: CreatureKey; tier: FindMeTier; seat: Tile } => ({
  id: fixedInstanceId(event.model),
  tier: event.tier,
  seat: office.seats[event.model],
});

/** The counters after one push. `sound` is counted apart, once the sound really plays. */
export const countFindMe = (c: NotifyCounters, e: Pick<FindMeEvent, 'tier' | 'toast'>): NotifyCounters => ({
  ...c,
  tier1: c.tier1 + Number(e.tier === 1),
  tier2: c.tier2 + Number(e.tier === 2),
  toast: c.toast + Number(e.toast),
});

/** The speech bubble: only while the visitor talks to the player. */
export const speechOf = (visit: Visit | undefined): string | null => (visit?.state === 'talking' ? FIND_ME_SPEECH[visit.tier] : null);

const NEW_WORK: ReadonlySet<ActivityState> = new Set(['working', 'delegating', 'verifying']);

/** What the scene last saw a creature doing. */
export interface SeenActivity {
  state: ActivityState;
  startedAtEpochMs: number | null;
}

/**
 * Whether a creature has started new work since `before`, so a visitor heads back to its seat. A busy state that
 * starts again counts too: snapshots are throttled, so a Stop and the next tool can land between two of them and the
 * idle in between is never seen.
 */
export const startsNewWork = (before: SeenActivity | undefined, now: SeenActivity): boolean =>
  NEW_WORK.has(now.state) && (before?.state !== now.state || before.startedAtEpochMs !== now.startedAtEpochMs);
