/**
 * Codex's quota (12/9 第 4 點 L7). Codex documents none: what the community reads is the newest `token_count` event in
 * its session logs (`~/.codex/sessions/**\/rollout-*.jsonl`), whose `rate_limits.primary` and `secondary` carry
 * `used_percent`, `window_minutes` and the reset. Which window is which depends on the plan (12/10 第 6 點): a paid plan
 * has a 5-hour primary and a weekly secondary, the free plan only a monthly primary. The format may change: anything
 * that does not read is no reading, never a guess. Pure: main finds the files.
 */

export interface CodexWindow {
  /** Percent already used, 0..100. */
  usedPercent: number;
  /** UTC epoch ms of the reset; null when the line did not say. */
  resetsAtMs: number | null;
  /** `window_minutes`: 300, 10080 or 43200; null on older lines that did not say. */
  minutes: number | null;
}

/** How long a Codex window runs: a short one (5 hours), a week, or a month. */
export type CodexSpan = '5h' | '7d' | 'month';

/** The longest window, in minutes, that still counts as short (a day), and as a week (two weeks). */
const SHORT_MAX_MIN = 24 * 60;
const WEEK_MAX_MIN = 14 * 24 * 60;

/** A window's span from its minutes; a line with none keeps the old reading: primary 5 hours, secondary a week. */
export function codexSpan(w: CodexWindow, slot: 'primary' | 'secondary'): CodexSpan {
  if (w.minutes === null) return slot === 'primary' ? '5h' : '7d';
  return w.minutes <= SHORT_MAX_MIN ? '5h' : w.minutes <= WEEK_MAX_MIN ? '7d' : 'month';
}

export interface CodexSpanWindow {
  span: CodexSpan;
  window: CodexWindow;
}

/** The windows a reading holds, each with its span. */
export function codexWindows(usage: CodexUsage): CodexSpanWindow[] {
  return (['primary', 'secondary'] as const).flatMap((slot) => {
    const window = usage[slot];
    return window === null ? [] : [{ span: codexSpan(window, slot), window }];
  });
}

const SPAN_RANK: Readonly<Record<CodexSpan, number>> = { '5h': 0, '7d': 1, month: 2 };

/**
 * The long window the workflow board shows and a temporary workflow can wait for: the weekly or monthly one, the
 * longer when there are both. Null when the reading has only a short window.
 */
export function codexLongWindow(usage: CodexUsage | null): (CodexSpanWindow & { span: '7d' | 'month' }) | null {
  const long = (usage === null ? [] : codexWindows(usage)).filter((w): w is CodexSpanWindow & { span: '7d' | 'month' } => w.span !== '5h');
  if (long.length === 0) return null;
  return long.reduce((a, b) => (SPAN_RANK[b.span] > SPAN_RANK[a.span] || (b.span === a.span && (b.window.minutes ?? 0) > (a.window.minutes ?? 0)) ? b : a));
}

export interface CodexUsage {
  /** When Codex wrote the reading. */
  atMs: number;
  primary: CodexWindow | null;
  secondary: CodexWindow | null;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A reset as Codex has written it: epoch seconds (or ms), an ISO time, or seconds from the reading. */
function resetOf(raw: Json, atMs: number): number | null {
  const at = raw.resets_at;
  if (isNumber(at)) return at > 1e12 ? at : at * 1000;
  if (typeof at === 'string' && !Number.isNaN(Date.parse(at))) return Date.parse(at);
  return isNumber(raw.resets_in_seconds) ? atMs + raw.resets_in_seconds * 1000 : null;
}

function windowOf(raw: unknown, atMs: number): CodexWindow | null {
  if (!isObject(raw) || !isNumber(raw.used_percent)) return null;
  const minutes = isNumber(raw.window_minutes) && raw.window_minutes > 0 ? raw.window_minutes : null;
  return { usedPercent: Math.min(100, Math.max(0, raw.used_percent)), resetsAtMs: resetOf(raw, atMs), minutes };
}

/** One rollout line's quota reading, or null: not a `token_count` event, no rate limits (`codex exec` writes null), or not JSON. */
export function codexUsageOfLine(line: string, fallbackMs: number): CodexUsage | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(raw)) return null;
  const payload = isObject(raw.payload) ? raw.payload : raw;
  if (payload.type !== 'token_count') return null;
  const limits = isObject(payload.rate_limits) ? payload.rate_limits : isObject(payload.info) && isObject(payload.info.rate_limits) ? payload.info.rate_limits : null;
  if (limits === null) return null;
  const stamp = typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : Number.NaN;
  const atMs = Number.isNaN(stamp) ? fallbackMs : stamp;
  const primary = windowOf(limits.primary, atMs);
  const secondary = windowOf(limits.secondary, atMs);
  return primary === null && secondary === null ? null : { atMs, primary, secondary };
}

/** The newest reading in one rollout file's text, read from its end; `fallbackMs` (the file's mtime) dates a line with no timestamp. */
export function latestCodexUsage(text: string, fallbackMs: number): CodexUsage | null {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const usage = lines[i].trim() === '' ? null : codexUsageOfLine(lines[i], fallbackMs);
    if (usage !== null) return usage;
  }
  return null;
}
