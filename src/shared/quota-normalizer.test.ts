import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAgyUsage, parseStateQuota, parseStatusline, type AgyUsage, type StatuslineState } from './formats.ts';
import {
  AGY_STALE_MS,
  STATUSLINE_STALE_MS,
  countdownSec,
  normalizeAllQuotas,
  normalizeClaudeQuota,
  normalizeGeminiQuota,
  normalizeGrokQuota,
} from './quota-normalizer.ts';
import { QUOTA_COLOR } from './types.ts';

const demo = (name: string) => readFileSync(new URL(`../../fixtures/demo-data/${name}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-04T01:00:00Z');
const inSec = (ms: number) => Math.floor(ms / 1000);

function statusline(fiveHourUsed: number, sevenDayUsed: number, updatedAt = new Date(NOW).toISOString()): StatuslineState {
  return {
    updated_at: updatedAt,
    rate_limits: {
      five_hour: { used_percentage: fiveHourUsed, resets_at: inSec(NOW + 3_600_000) },
      seven_day: { used_percentage: sevenDayUsed, resets_at: inSec(NOW + 86_400_000) },
    },
  };
}

function agy(fiveHour: number, weekly: number, fiveHourReset = '2026-12-04T03:30:00Z'): AgyUsage {
  return {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Claude and GPT models',
            description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5, GPT-6',
            buckets: [{ id: 'c-5h', window: '5h', remaining_fraction: 0, reset_time: '2026-12-04T02:00:00Z' }],
          },
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen',
            buckets: [
              { id: 'g-weekly', window: 'weekly', remaining_fraction: weekly, reset_time: '2026-12-09T02:00:00Z' },
              { id: 'g-5h', window: '5h', remaining_fraction: fiveHour, reset_time: fiveHourReset },
            ],
          },
        ],
      },
    },
  };
}

describe('normalizeClaudeQuota', () => {
  it('turns percent used into percent left and takes the tighter window', () => {
    expect(normalizeClaudeQuota(statusline(40, 55), NOW)).toEqual({
      status: 'ok',
      remainingPct: 45,
      bottleneckWindow: '7d',
      resetsAtEpochMs: inSec(NOW + 86_400_000) * 1000,
    });
    expect(normalizeClaudeQuota(statusline(95, 10), NOW)).toMatchObject({ status: 'low', remainingPct: 5, bottleneckWindow: '5h' });
  });

  it('reads Unix-second reset times as epoch ms', () => {
    const q = normalizeClaudeQuota(statusline(100, 10), NOW);
    expect(q).toMatchObject({ status: 'exhausted', remainingPct: 0 });
    expect(q.resetsAtEpochMs).toBe(inSec(NOW + 3_600_000) * 1000);
    expect(countdownSec(q, NOW)).toBe(3600);
  });

  it('goes gray once the statusline is older than 10 minutes, and when it is missing', () => {
    const stale = new Date(NOW - STATUSLINE_STALE_MS - 1).toISOString();
    expect(normalizeClaudeQuota(statusline(100, 100, stale), NOW).status).toBe('unknown');
    expect(normalizeClaudeQuota(statusline(100, 100, new Date(NOW - STATUSLINE_STALE_MS).toISOString()), NOW).status).toBe('exhausted');
    expect(normalizeClaudeQuota(null, NOW).status).toBe('unknown');
  });

  it('reads the demo fixture', () => {
    const s = parseStatusline(demo('statusline-state.json'));
    expect(normalizeClaudeQuota(s, Date.parse(s.updated_at)).remainingPct).toBe(45);
  });
});

describe('normalizeGeminiQuota', () => {
  it('reads remaining_fraction as the share left and takes the tighter window', () => {
    expect(normalizeGeminiQuota({ data: agy(0.08, 0.6), fetchedAtMs: NOW }, NOW)).toEqual({
      status: 'low',
      remainingPct: 8,
      bottleneckWindow: '5h',
      resetsAtEpochMs: Date.parse('2026-12-04T03:30:00Z'),
    });
    expect(normalizeGeminiQuota({ data: agy(0.9, 0.3), fetchedAtMs: NOW }, NOW)).toMatchObject({ status: 'ok', remainingPct: 30, bottleneckWindow: 'weekly' });
  });

  it('never reads the Claude and GPT group, even when that one is empty', () => {
    expect(normalizeGeminiQuota({ data: agy(0.5, 0.5), fetchedAtMs: NOW }, NOW).status).toBe('ok');
  });

  it('treats a 1970 reset as no data, not 100%', () => {
    const unused = agy(1, 1, '1970-01-01T00:00:00Z');
    unused.command.data.groups[1].buckets[0].reset_time = '1970-01-01T00:00:00Z';
    expect(normalizeGeminiQuota({ data: unused, fetchedAtMs: NOW }, NOW).status).toBe('unknown');
    // One window never used, the other real: the real one decides.
    expect(normalizeGeminiQuota({ data: agy(1, 0.6, '1970-01-01T00:00:00Z'), fetchedAtMs: NOW }, NOW)).toMatchObject({ remainingPct: 60, bottleneckWindow: 'weekly' });
  });

  it('goes gray after 5 minutes without a fresh read, and with no read at all', () => {
    expect(normalizeGeminiQuota({ data: agy(0.5, 0.5), fetchedAtMs: NOW - AGY_STALE_MS - 1 }, NOW).status).toBe('unknown');
    expect(normalizeGeminiQuota({ data: agy(0.5, 0.5), fetchedAtMs: NOW - AGY_STALE_MS }, NOW).status).toBe('ok');
    expect(normalizeGeminiQuota(null, NOW).status).toBe('unknown');
  });

  it('reads the demo fixture as Neon/Hydrogen 8%', () => {
    expect(normalizeGeminiQuota({ data: parseAgyUsage(demo('agy-usage.json')), fetchedAtMs: NOW }, NOW).remainingPct).toBe(8);
  });
});

describe('normalizeGrokQuota', () => {
  const lines = parseStateQuota(demo('STATE.md'));
  const resetsAt = Date.parse('2026-12-04T10:10:00+08:00');

  it('is exhausted with a countdown until the STATE.md reset time', () => {
    const q = normalizeGrokQuota(lines, resetsAt - 90_000);
    expect(q).toEqual({ status: 'exhausted', remainingPct: 0, bottleneckWindow: 'state_md', resetsAtEpochMs: resetsAt });
    expect(QUOTA_COLOR[q.status]).toBe('red');
    expect(countdownSec(q, resetsAt - 90_000)).toBe(90);
  });

  it('recovers once the reset time passes, without a fake percentage', () => {
    const q = normalizeGrokQuota(lines, resetsAt);
    expect(q).toEqual({ status: 'unmeasured', remainingPct: null, bottleneckWindow: null, resetsAtEpochMs: null });
    expect(QUOTA_COLOR[q.status]).toBe('normal');
    expect(normalizeGrokQuota([], NOW).status).toBe('unmeasured');
  });

  it('ignores other models in the block', () => {
    expect(normalizeGrokQuota([{ modelId: 'gemini-4-neon', exhaustedAt: '2026-12-04T00:00Z', resetsAt: '2026-12-05T00:00Z' }], NOW).status).toBe('unmeasured');
  });

  it('goes gray when STATE.md is missing', () => {
    expect(QUOTA_COLOR[normalizeGrokQuota(null, NOW).status]).toBe('gray');
  });
});

describe('normalizeAllQuotas', () => {
  it('gives Neon and Hydrogen one shared quota, and Opus and Sonnet another', () => {
    const all = normalizeAllQuotas({ statusline: statusline(20, 30), agyUsage: { data: agy(0, 0.5), fetchedAtMs: NOW }, stateQuota: [] }, NOW);
    expect(all.neon).toBe(all.hydrogen);
    expect(all.neon.status).toBe('exhausted');
    expect(all.opus).toBe(all.sonnet);
    expect(all.opus.remainingPct).toBe(70);
    expect(all.grok.status).toBe('unmeasured');
  });
});

describe('QUOTA_COLOR', () => {
  it('maps each level to its color', () => {
    const color = (fiveHourUsed: number) => QUOTA_COLOR[normalizeClaudeQuota(statusline(fiveHourUsed, 0), NOW).status];
    expect([color(0), color(90), color(91), color(100)]).toEqual(['normal', 'normal', 'yellow', 'red']);
  });
});

describe('review fixes (M2-U1)', () => {
  it('decides the status from the unrounded share, the same way for Claude and Gemini', () => {
    expect(normalizeGeminiQuota({ data: agy(0.004, 0.6), fetchedAtMs: NOW }, NOW)).toMatchObject({ status: 'low', remainingPct: 0.4 });
    expect(normalizeGeminiQuota({ data: agy(0.096, 0.6), fetchedAtMs: NOW }, NOW)).toMatchObject({ status: 'low', remainingPct: 9.6 });
    expect(normalizeClaudeQuota(statusline(99.6, 10), NOW).status).toBe('low');
    expect(normalizeClaudeQuota(statusline(90.4, 10), NOW)).toMatchObject({ status: 'low', remainingPct: 100 - 90.4 });
  });

  it('on a tie, reports the window that resets later', () => {
    expect(normalizeClaudeQuota(statusline(100, 100), NOW)).toMatchObject({ status: 'exhausted', bottleneckWindow: '7d', resetsAtEpochMs: inSec(NOW + 86_400_000) * 1000 });
    const flipped = agy(0, 0);
    flipped.command.data.groups[1].buckets.reverse();
    for (const data of [agy(0, 0), flipped]) {
      expect(normalizeGeminiQuota({ data, fetchedAtMs: NOW }, NOW)).toMatchObject({ status: 'exhausted', bottleneckWindow: 'weekly', resetsAtEpochMs: Date.parse('2026-12-09T02:00:00Z') });
    }
  });
});
