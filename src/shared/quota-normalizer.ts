/**
 * Turns the quota sources into one shape per creature (plan 4.5).
 * Claude and Codex report percent used, agy reports the fraction left, Grok only says "exhausted until".
 */
import type { CodexUsage } from './codex-usage.ts';
import { findAgyGroup, type AgyUsage, type QuotaLine, type StatuslineState } from './formats.ts';
import { agyModelOf } from './model-switch.ts';
import type { ControllerId, ModelId, NormalizedQuota, QuotaStatus, QuotaWindow } from './types.ts';

/** Older Claude statusline data is gray, never reused (plan 4.5). */
export const STATUSLINE_STALE_MS = 10 * 60_000;
/** agy usage not refreshed for this long is gray. */
export const AGY_STALE_MS = 5 * 60_000;
/** A Codex reading older than a day is gray (第 4 點 L7): Codex writes one only while it runs. */
export const CODEX_STALE_MS = 24 * 60 * 60_000;
/** Below this percent a creature turns yellow. */
export const LOW_QUOTA_PCT = 10;

export const UNKNOWN_QUOTA: NormalizedQuota = Object.freeze({ status: 'unknown', remainingPct: null, bottleneckWindow: null, resetsAtEpochMs: null });

export interface QuotaInputs {
  statusline: StatuslineState | null;
  /** `fetchedAtMs`: when this usage was read from agy (the file's mtime or the poll time). */
  agyUsage: { data: AgyUsage; fetchedAtMs: number } | null;
  /** The STATE.md 額度 lines, or null when STATE.md is missing or unreadable. */
  stateQuota: QuotaLine[] | null;
  /** The newest reading in Codex's session logs; null when none reads. */
  codexUsage: CodexUsage | null;
}

interface WindowReading {
  window: QuotaWindow;
  remainingPct: number;
  resetsAtEpochMs: number;
}

const statusOf = (remainingPct: number): QuotaStatus => (remainingPct <= 0 ? 'exhausted' : remainingPct < LOW_QUOTA_PCT ? 'low' : 'ok');

/** Tighter means less left; on a tie, the later reset, since that one blocks longer. */
const tighter = (a: WindowReading, b: WindowReading) =>
  b.remainingPct < a.remainingPct || (b.remainingPct === a.remainingPct && b.resetsAtEpochMs > a.resetsAtEpochMs) ? b : a;

/** The tightest window decides the color and the countdown. Percentages stay unrounded; only display rounds. */
function tightest(readings: readonly WindowReading[]): NormalizedQuota {
  if (readings.length === 0) return UNKNOWN_QUOTA;
  const worst = readings.reduce(tighter);
  return { status: statusOf(worst.remainingPct), remainingPct: worst.remainingPct, bottleneckWindow: worst.window, resetsAtEpochMs: worst.resetsAtEpochMs };
}

const clampPct = (n: number) => Math.min(100, Math.max(0, n));

/** Opus and every Claude subagent: `100 - used_percentage`, `resets_at` in Unix seconds. */
export function normalizeClaudeQuota(statusline: StatuslineState | null, nowMs: number): NormalizedQuota {
  if (!statusline || nowMs - Date.parse(statusline.updated_at) > STATUSLINE_STALE_MS) return UNKNOWN_QUOTA;
  const { five_hour, seven_day } = statusline.rate_limits;
  const readings: WindowReading[] = [];
  for (const [window, w] of [['5h', five_hour], ['7d', seven_day]] as const) {
    if (w) readings.push({ window, remainingPct: clampPct(100 - w.used_percentage), resetsAtEpochMs: w.resets_at * 1000 });
  }
  return tightest(readings);
}

/** A 1970 reset means agy has never used that window: no data, not 100%. */
const neverUsed = (iso: string) => new Date(iso).getUTCFullYear() === 1970;

/**
 * The first agy group whose description names one of `models`, found by description and never by name.
 * `remaining_fraction` is already the share left.
 */
function normalizeAgyGroup(usage: QuotaInputs['agyUsage'], models: readonly string[], nowMs: number): NormalizedQuota {
  if (!usage || nowMs - usage.fetchedAtMs > AGY_STALE_MS) return UNKNOWN_QUOTA;
  const group = models.map((model) => findAgyGroup(usage.data, model)).find((g) => g !== undefined);
  const readings = (group?.buckets ?? [])
    .filter((b) => !neverUsed(b.reset_time) && (b.window === '5h' || b.window === 'weekly'))
    .map((b) => ({ window: b.window as QuotaWindow, remainingPct: clampPct(b.remaining_fraction * 100), resetsAtEpochMs: Date.parse(b.reset_time) }));
  return tightest(readings);
}

/** Neon and Hydrogen share agy's Gemini group. */
export const normalizeGeminiQuota = (usage: QuotaInputs['agyUsage'], nowMs: number): NormalizedQuota =>
  normalizeAgyGroup(usage, ['Gemini 4 Neon', 'Gemini 4 Hydrogen'], nowMs);

/** Opus while agy is the controller: agy's "Claude and GPT models" group (plan 4.5, M5 rule). */
export const normalizeAgyClaudeQuota = (usage: QuotaInputs['agyUsage'], nowMs: number): NormalizedQuota =>
  normalizeAgyGroup(usage, ['Claude Opus'], nowMs);

/**
 * Codex's 5-hour and weekly windows (L7): `100 - used_percent`. A window whose reset has passed since the reading is
 * full again. Null, or a reading older than a day, is unknown.
 */
export function normalizeCodexQuota(usage: CodexUsage | null, nowMs: number): NormalizedQuota {
  if (!usage || nowMs - usage.atMs > CODEX_STALE_MS) return UNKNOWN_QUOTA;
  const readings: WindowReading[] = [];
  for (const [window, w] of [['5h', usage.primary], ['7d', usage.secondary]] as const) {
    if (w === null || w.resetsAtMs === null) continue;
    readings.push({ window, remainingPct: w.resetsAtMs <= nowMs ? 100 : clampPct(100 - w.usedPercent), resetsAtEpochMs: w.resetsAtMs });
  }
  return tightest(readings);
}

/**
 * Grok has no usage API. A `grok*` line in STATE.md's 額度 block whose reset is still ahead means exhausted;
 * no such line means under its limit, with no percentage to show.
 */
export function normalizeGrokQuota(stateQuota: QuotaLine[] | null, nowMs: number): NormalizedQuota {
  if (!stateQuota) return UNKNOWN_QUOTA;
  const resets = stateQuota.filter((l) => l.modelId.startsWith('grok')).map((l) => Date.parse(l.resetsAt)).filter((ms) => ms > nowMs);
  if (resets.length === 0) return { status: 'unmeasured', remainingPct: null, bottleneckWindow: null, resetsAtEpochMs: null };
  return { status: 'exhausted', remainingPct: 0, bottleneckWindow: 'state_md', resetsAtEpochMs: Math.max(...resets) };
}

/**
 * One quota per creature. Neon and Hydrogen share one object. Sonnet always reads the statusline; Opus does too
 * under Claude Code. While agy is the controller, Opus's seat reads the agy group its model runs on: the Claude group,
 * or the Gemini group for Neon and Carbon (D1, 12/8); while Codex is, Codex's own (第 4 點).
 */
export function normalizeAllQuotas(inputs: QuotaInputs, nowMs: number, controller: ControllerId = 'claude'): Readonly<Record<ModelId, NormalizedQuota>> {
  const claude = normalizeClaudeQuota(inputs.statusline, nowMs);
  const gemini = normalizeGeminiQuota(inputs.agyUsage, nowMs);
  const model = agyModelOf(controller);
  const opus =
    controller === 'codex' ? normalizeCodexQuota(inputs.codexUsage, nowMs) : model === null ? claude : model.startsWith('gemini-') ? gemini : normalizeAgyClaudeQuota(inputs.agyUsage, nowMs);
  return { opus, sonnet: claude, neon: gemini, hydrogen: gemini, grok: normalizeGrokQuota(inputs.stateQuota, nowMs) };
}

/** Whole seconds until an exhausted quota resets; null when not exhausted or already past. */
export function countdownSec(quota: NormalizedQuota, nowMs: number): number | null {
  if (quota.status !== 'exhausted' || quota.resetsAtEpochMs === null || quota.resetsAtEpochMs <= nowMs) return null;
  return Math.ceil((quota.resetsAtEpochMs - nowMs) / 1000);
}
