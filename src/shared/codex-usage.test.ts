import { describe, expect, it } from 'vitest';
import { codexLongWindow, codexSpan, codexUsageOfLine, latestCodexUsage } from './codex-usage.ts';
import { CODEX_STALE_MS, normalizeAllQuotas, normalizeCodexQuota } from './quota-normalizer.ts';

const AT = Date.parse('2026-12-10T08:00:00Z');
const RESET_5H = Date.parse('2026-12-10T10:00:00Z');
const RESET_7D = Date.parse('2026-12-14T00:00:00Z');
/** A `token_count` event as Codex's rollout files write it (the shape the community reads; not documented). */
const tokenCount = (limits: unknown, timestamp: string | null = '2026-12-10T08:00:00Z') =>
  JSON.stringify({ ...(timestamp === null ? {} : { timestamp }), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: {} }, rate_limits: limits } });
const LIMITS = {
  primary: { used_percent: 30, window_minutes: 300, resets_at: RESET_5H / 1000 },
  secondary: { used_percent: 82.5, window_minutes: 10080, resets_at: RESET_7D / 1000 },
};

describe('codexUsageOfLine', () => {
  it('reads both windows, their used percent and resets, dated by the line', () => {
    expect(codexUsageOfLine(tokenCount(LIMITS), 0)).toEqual({ atMs: AT, primary: { usedPercent: 30, resetsAtMs: RESET_5H, minutes: 300 }, secondary: { usedPercent: 82.5, resetsAtMs: RESET_7D, minutes: 10080 } });
  });

  it('takes a reset in ms, as an ISO time, or in seconds from the reading; rate_limits under info; the file time with no timestamp', () => {
    const line = JSON.stringify({
      type: 'event_msg',
      payload: { type: 'token_count', info: { rate_limits: { primary: { used_percent: 5, resets_in_seconds: 60 }, secondary: { used_percent: 120, resets_at: '2026-12-14T00:00:00Z' } } } },
    });
    expect(codexUsageOfLine(line, AT)).toEqual({ atMs: AT, primary: { usedPercent: 5, resetsAtMs: AT + 60_000, minutes: null }, secondary: { usedPercent: 100, resetsAtMs: RESET_7D, minutes: null } });
    expect(codexUsageOfLine(tokenCount({ primary: { used_percent: 1, resets_at: RESET_5H } }), 0)!.primary!.resetsAtMs).toBe(RESET_5H);
  });

  it('is no reading for anything else: other events, null limits (codex exec), no windows, bad JSON', () => {
    for (const line of [
      'not json',
      '[]',
      JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'hi' } }),
      tokenCount(null),
      tokenCount({ primary: { window_minutes: 300 } }),
      tokenCount({ primary: { used_percent: 'lots' } }),
    ]) {
      expect(codexUsageOfLine(line, AT)).toBeNull();
    }
  });
});

it('latestCodexUsage reads from the end and skips lines with no reading', () => {
  const older = tokenCount({ primary: { used_percent: 10, resets_at: RESET_5H / 1000 } }, '2026-12-10T07:00:00Z');
  const text = [older, tokenCount(LIMITS), tokenCount(null), '{"type":"event_msg","payload":{"type":"agent_message"}}', ''].join('\r\n');
  expect(latestCodexUsage(text, 0)!.primary!.usedPercent).toBe(30);
  expect(latestCodexUsage('', 0)).toBeNull();
});

describe('which window is which (12/10 第 6 點)', () => {
  const window = (minutes: number | null) => ({ usedPercent: 0, resetsAtMs: RESET_7D, minutes });

  it('goes by window_minutes: up to a day is short, up to two weeks a week, longer a month', () => {
    expect([300, 1440, 1441, 10080, 20160, 20161, 43200].map((m) => codexSpan(window(m), 'secondary'))).toEqual(['5h', '5h', '7d', '7d', '7d', 'month', 'month']);
  });

  it('a line with no minutes keeps the old reading: primary 5 hours, secondary a week', () => {
    expect([codexSpan(window(null), 'primary'), codexSpan(window(null), 'secondary')]).toEqual(['5h', '7d']);
  });

  it('the long window is the weekly or monthly one, the longer of two; none with only a short one', () => {
    const usage = (primary: number | null, secondary: number | null) => ({ atMs: AT, primary: primary === null ? null : window(primary), secondary: secondary === null ? null : window(secondary) });
    expect(codexLongWindow(usage(300, 10080))).toMatchObject({ span: '7d', window: { minutes: 10080 } });
    expect(codexLongWindow(usage(43200, null))).toMatchObject({ span: 'month', window: { minutes: 43200 } });
    expect(codexLongWindow(usage(10080, 43200))).toMatchObject({ span: 'month' });
    expect(codexLongWindow(usage(300, null))).toBeNull();
    expect(codexLongWindow(null)).toBeNull();
  });
});

describe('normalizeCodexQuota (L7)', () => {
  const usage = codexUsageOfLine(tokenCount(LIMITS), 0)!;

  it('shows the tighter window: the weekly one at 17.5% left', () => {
    expect(normalizeCodexQuota(usage, AT + 60_000)).toMatchObject({ remainingPct: 17.5, bottleneckWindow: '7d', resetsAtEpochMs: RESET_7D });
  });

  it('the free plan, a monthly primary alone, is a month window with all of it left', () => {
    const reset = Date.parse('2027-01-09T00:00:00Z');
    const free = codexUsageOfLine(tokenCount({ primary: { used_percent: 0, window_minutes: 43200, resets_at: reset / 1000 }, secondary: null, plan_type: 'free' }), 0)!;
    expect(normalizeCodexQuota(free, AT)).toEqual({ status: 'ok', remainingPct: 100, bottleneckWindow: 'month', resetsAtEpochMs: reset });
  });

  it('a window whose reset has passed counts as full again', () => {
    const later = RESET_5H + 1;
    const fiveHourFull = normalizeCodexQuota({ ...usage, secondary: null, atMs: later - 1000 }, later);
    expect(fiveHourFull).toMatchObject({ remainingPct: 100, bottleneckWindow: '5h' });
  });

  it('nothing read, or a reading older than a day, is unknown', () => {
    expect(normalizeCodexQuota(null, AT).status).toBe('unknown');
    expect(normalizeCodexQuota(usage, AT + CODEX_STALE_MS + 1).status).toBe('unknown');
    expect(normalizeCodexQuota(usage, AT + CODEX_STALE_MS).status).not.toBe('unknown');
  });

  it('the controller seat reads Codex only while Codex is the controller', () => {
    const inputs = { statusline: null, agyUsage: null, stateQuota: null, codexUsage: usage };
    expect(normalizeAllQuotas(inputs, AT, 'codex').opus).toMatchObject({ remainingPct: 17.5 });
    expect(normalizeAllQuotas(inputs, AT, 'claude').opus.status).toBe('unknown');
  });
});
