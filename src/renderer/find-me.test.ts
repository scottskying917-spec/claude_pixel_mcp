import { describe, expect, it } from 'vitest';
import { OFFICE_ROWS, parseOffice } from '../shared/office.ts';
import type { ActivityState, FindMeEvent, NotifyCounters } from '../shared/types.ts';
import { callVisitor, tickVisits, type Visits } from '../shared/visits.ts';
import { countFindMe, headsBackForNewWork, speechOf, startsNewWork, type SeenActivity } from './find-me.ts';

const office = parseOffice(OFFICE_ROWS);

const event = (over: Partial<FindMeEvent>): FindMeEvent => ({
  v: 1,
  id: 'opus_stop:model:opus:s1:2026-12-06T00:00:00.000Z',
  ts: '2026-12-06T00:00:00.000Z',
  model: 'opus',
  look: 'opus',
  instanceId: 'model:opus',
  tier: 1,
  reason: 'opus_stop',
  project: 'demo',
  room: null,
  summary: '這輪做完了',
  toast: true,
  ...over,
});

const ZERO: NotifyCounters = { tier1: 0, tier2: 0, toast: 0, sound: 0, lastSound: null };

describe('countFindMe', () => {
  it('counts a toast-worthy Tier 1 call as tier1 and toast, and never the sound', () => {
    expect(countFindMe(ZERO, event({}))).toEqual({ tier1: 1, tier2: 0, toast: 1, sound: 0, lastSound: null });
  });

  it('counts a Tier 2 call as tier2 only', () => {
    expect(countFindMe(ZERO, event({ model: 'grok', tier: 2, toast: false }))).toEqual({ tier1: 0, tier2: 1, toast: 0, sound: 0, lastSound: null });
  });

  it('adds to what is there and leaves the counters it was given alone', () => {
    const before: NotifyCounters = { tier1: 2, tier2: 3, toast: 2, sound: 1, lastSound: 'default' };
    expect(countFindMe(before, event({}))).toEqual({ tier1: 3, tier2: 3, toast: 3, sound: 1, lastSound: 'default' });
    expect(before).toEqual({ tier1: 2, tier2: 3, toast: 2, sound: 1, lastSound: 'default' });
  });
});

describe('speechOf', () => {
  /** A visit called at 0 by `tier`, walked until it talks. */
  function talking(tier: 1 | 2): Visits {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'opus', tier, seat: office.seats.opus }, 0);
    for (let now = 0; visits.get('opus')!.state !== 'talking'; now += 50) tickVisits(visits, { office, player: office.spawn, seated: [] }, now);
    return visits;
  }

  it('says 找你！ for Tier 1 and 做完了！ for Tier 2 while talking', () => {
    expect(speechOf(talking(1).get('opus'))).toBe('找你！');
    expect(speechOf(talking(2).get('opus'))).toBe('做完了！');
  });

  it('says nothing while walking, queued, returning or seated', () => {
    const visits: Visits = new Map();
    callVisitor(visits, { id: 'opus', tier: 1, seat: office.seats.opus }, 0);
    expect(speechOf(visits.get('opus'))).toBeNull(); // queued
    tickVisits(visits, { office, player: office.spawn, seated: [] }, 0);
    expect(visits.get('opus')!.state).toBe('going');
    expect(speechOf(visits.get('opus'))).toBeNull();
    const done = talking(1);
    tickVisits(done, { office, player: office.spawn, seated: [] }, done.get('opus')!.talkUntilMs);
    expect(done.get('opus')!.state).toBe('returning');
    expect(speechOf(done.get('opus'))).toBeNull();
    expect(speechOf(undefined)).toBeNull();
  });
});

describe('startsNewWork', () => {
  const seen = (state: ActivityState, startedAtEpochMs: number | null = 1000): SeenActivity => ({ state, startedAtEpochMs });

  it('is new work when a creature starts working, delegating or verifying', () => {
    expect(startsNewWork(seen('idle', null), seen('working'))).toBe(true);
    expect(startsNewWork(seen('waiting_user'), seen('delegating', 2000))).toBe(true);
    expect(startsNewWork(undefined, seen('verifying'))).toBe(true);
  });

  it('is new work when the same busy state starts again: a Stop and the next tool can land between two snapshots', () => {
    expect(startsNewWork(seen('working', 1000), seen('working', 5000))).toBe(true);
  });

  it('is not new work while the same task goes on, or when the creature stops or waits', () => {
    expect(startsNewWork(seen('working', 1000), seen('working', 1000))).toBe(false);
    expect(startsNewWork(seen('working'), seen('idle', null))).toBe(false);
    expect(startsNewWork(seen('working'), seen('waiting_user', 2000))).toBe(false);
  });
});

describe('headsBackForNewWork', () => {
  const seen = (state: ActivityState, startedAtEpochMs: number | null = 1000): SeenActivity => ({ state, startedAtEpochMs });

  it('a visitor heads back when it starts new work, as startsNewWork says', () => {
    expect(headsBackForNewWork(seen('idle', null), seen('working'), true)).toBe(true);
    expect(headsBackForNewWork(seen('working', 1000), seen('working', 1000), true)).toBe(false);
  });

  it('not on the first sight: a subagent just drawn walks in working, and a 「做完了！」 push may already have it on its way to the player', () => {
    expect(headsBackForNewWork(undefined, seen('working'), true)).toBe(false);
  });

  it('never one on its way out: it has no seat to head back to', () => {
    expect(headsBackForNewWork(seen('idle', null), seen('working', 2000), false)).toBe(false);
  });
});
