/**
 * What one 「AI 找我」 push does in the renderer, as pure functions: what the visitor says, and what is counted. Who walks
 * over is `answerFindMe` in world.ts.
 */
import { FIND_ME_SPEECH } from '../shared/plain-text.ts';
import type { ActivityState, FindMeEvent, NotifyCounters } from '../shared/types.ts';
import type { Visit } from '../shared/visits.ts';

/** How long the in-window banner shows a toast-worthy call (D6). */
export const BANNER_MS = 5_000;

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

/**
 * Whether a visitor heads back to its seat for new work. Not on the scene's first sight of a creature: a subagent just
 * drawn walks in already working, and a push may have it on its way to the player. Never one on its way out
 * (`hasSeat` false): it has no seat to head back to.
 */
export const headsBackForNewWork = (before: SeenActivity | undefined, now: SeenActivity, hasSeat: boolean): boolean =>
  before !== undefined && hasSeat && startsNewWork(before, now);
