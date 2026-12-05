/** What the office draws for each piece of state: pure tables and formatters, so tests can pin them down. */
import { BASH_TOOLS } from '../shared/model-detector.ts';
import type { AgentState, ControllerId, ModelId, PopupDump, QuotaColor, TaskHistoryEntry } from '../shared/types.ts';

/** The one visible cue per shown state. `exhausted` already wins over the activity in `state`. */
export type Cue = 'none' | 'bounce' | 'handoff' | 'check' | 'bubble' | 'countdown';

export const STATE_CUE: Readonly<Record<AgentState, Cue>> = {
  idle: 'none',
  working: 'bounce',
  delegating: 'handoff',
  verifying: 'check',
  waiting_user: 'bubble',
  exhausted: 'countdown',
};

export const STATE_LABEL: Readonly<Record<AgentState, string>> = {
  idle: '待命',
  working: '工作中',
  delegating: '指派中',
  verifying: '驗證中',
  waiting_user: '等你',
  exhausted: '額度用完',
};

const OUTCOME_LABEL: Readonly<Record<TaskHistoryEntry['outcome'], string>> = {
  done: '完成',
  timed_out: '逾時',
  rate_limited: '額度不足',
};

/** A light multiply tint for the sprite; yellow and normal leave the creature as drawn. */
export const QUOTA_TINT: Readonly<Record<QuotaColor, number | null>> = {
  normal: null,
  yellow: null,
  red: 0xffc4c4,
  gray: 0xb8b8c4,
};

const BAR_COLOR: Readonly<Record<Exclude<QuotaColor, 'gray'>, number>> = {
  normal: 0x7ed957,
  yellow: 0xffe066,
  red: 0xff6b6b,
};

/** `unknown` draws a `?`; `hidden` is a quota with no percentage that is not at its limit (Grok). */
export type QuotaBar = { kind: 'hidden' } | { kind: 'unknown' } | { kind: 'level'; fill: number; color: number };

export function quotaBar(color: QuotaColor, remainingPct: number | null): QuotaBar {
  if (color === 'gray') return { kind: 'unknown' };
  if (remainingPct === null) return { kind: 'hidden' };
  return { kind: 'level', fill: Math.min(1, Math.max(0, remainingPct / 100)), color: BAR_COLOR[color] };
}

/** The mark beside a creature's quota bar: `agy` on Opus while an agy model has taken over, so its bar reads agy's quota. */
export type CreatureBadge = 'agy' | null;

export const creatureBadge = (id: ModelId, controller: ControllerId): CreatureBadge => (id === 'opus' && controller !== 'claude' ? 'agy' : null);

const DAY_SEC = 86_400;
const pad = (n: number) => String(n).padStart(2, '0');

/** `HH:MM:SS` under a day; whole minutes (`2880m`) from a day on, where hours would not fit two digits. */
export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s >= DAY_SEC) return `${Math.floor(s / 60)}m`;
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** Whole percent, except that a quota with anything left never reads as 0%. */
function formatPct(pct: number | null): string {
  if (pct === null) return '?';
  return pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}

/** The inspect card, one line each. Plain text: the DOM sets it with `textContent`, so nothing is escaped here. */
export function popupLines(popup: PopupDump, name: string): string[] {
  const who = popup.subagent ? [popup.subagent.actualModel ?? 'model pending', popup.subagent.agentType ?? 'subagent'] : [popup.id];
  const { lastResult } = popup;
  // Other tools preview a path or a pattern, which their task already names with the tool.
  const shell = popup.commandPreview !== null && popup.toolName !== null && BASH_TOOLS.has(popup.toolName);
  const lines = [
    [name, ...who].join(' · '),
    STATE_LABEL[popup.state],
    shell ? `$ ${popup.commandPreview}` : popup.task,
    popup.elapsedSec === null ? null : `已跑 ${formatDuration(popup.elapsedSec)}`,
    `額度 ${formatPct(popup.remainingPct)}`,
    lastResult && `上次 ${OUTCOME_LABEL[lastResult.outcome]} · ${lastResult.summary}`,
  ];
  return lines.filter((line): line is string => line !== null);
}
