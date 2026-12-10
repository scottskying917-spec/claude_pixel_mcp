/**
 * Codex's quota (12/9 第 4 點 L7). Codex documents none: what the community reads is the newest `token_count` event in
 * its session logs (`~/.codex/sessions/**\/rollout-*.jsonl`), whose `rate_limits.primary` (the 5-hour window) and
 * `secondary` (the weekly one) carry `used_percent`, `window_minutes` and the reset. The format may change: anything
 * that does not read is no reading, never a guess. Pure: main finds the files.
 */

export interface CodexWindow {
  /** Percent already used, 0..100. */
  usedPercent: number;
  /** UTC epoch ms of the reset; null when the line did not say. */
  resetsAtMs: number | null;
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
  return { usedPercent: Math.min(100, Math.max(0, raw.used_percent)), resetsAtMs: resetOf(raw, atMs) };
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
