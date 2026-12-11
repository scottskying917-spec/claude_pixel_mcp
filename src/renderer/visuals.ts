/** What the office draws for each piece of state: pure tables and formatters, so tests can pin them down. */
import type { AgentState, ControllerId, ModelId, MonitorColor, PopupDump, QuotaColor, RoomSnapshot, TaskHistoryEntry } from '../shared/types.ts';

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
  idle: '閒置中',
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
  interrupted: '中斷',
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

/** The screen of the monitor on each desk; `off` is a dark screen, never a missing monitor. */
export const MONITOR_SCREEN: Readonly<Record<MonitorColor, number>> = {
  off: 0x3b3a4a,
  blue: 0x4d9be6,
  orange: 0xffa94d,
  cyan: 0x5ee8f0,
  purple: 0xb07cff,
  green: 0x5fd068,
  white: 0xfffaf0,
};

/**
 * Over a dozing creature's head (M4 D5): a small z and a big one, white on a dark plate, centered on the head with
 * its bottom row one pixel above it. `k` dark, `w` white, `.` clear.
 */
export const ZZZ: readonly string[] = [
  '.kkkkkkkkkk.',
  'kkkkkkwwwwwk',
  'kkkkkkkkkwkk',
  'kwwwwkkkwkkk',
  'kkkwkkkwkkkk',
  'kkwkkkwwwwwk',
  'kwwwwkkkkkkk',
  '.kkkkkkkkkk.',
];

/**
 * The mark beside a creature's quota bar on the controller's desk: `agy` while an agy model has taken over, `codex`
 * while Codex has (第 4 點), so its bar reads that quota.
 */
export type CreatureBadge = 'agy' | 'codex' | null;

export const creatureBadge = (id: ModelId, controller: ControllerId): CreatureBadge => (id !== 'opus' || controller === 'claude' ? null : controller === 'codex' ? 'codex' : 'agy');

/**
 * The card's line for Codex at the controller's desk until the room has had an event from Codex's hook (12/10 第 6 點):
 * how to get its work shown. With the hook installed, only the trust in Codex's `/hooks` is left.
 */
export const CODEX_NO_HOOK = '看進度：用模型 hook 設定裝好，再 /hooks 信任';
export const CODEX_UNTRUSTED = '看進度：到 Codex 輸入 /hooks 信任辦公室的 hook';

/** Where Codex's hook stands for the card: the setup item and the events seen in the room. */
export interface CodexProgress {
  /** The one-click setup reads the Codex item as `installed`. */
  installed: boolean;
  /** The room has had an event from Codex's hook. */
  hooked: boolean;
}

/** The card's Codex line: how to install the hook, how to trust it, or nothing once its events come. */
export const codexProgressLine = ({ installed, hooked }: CodexProgress): string | null => (hooked ? null : installed ? CODEX_UNTRUSTED : CODEX_NO_HOOK);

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

/** How many results the card lists under 「更早」, after the newest on the 「上次」 line: five in all. */
const EARLIER_SHOWN = 4;

/** `HH:mm` on the local clock: the card's history rows and the 「AI 找我」 log. */
export function formatClock(iso: string): string {
  const at = new Date(iso);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

const result = (entry: TaskHistoryEntry) => `${OUTCOME_LABEL[entry.outcome]} · ${entry.summary}`;

/**
 * The inspect card, one line each; the task stays on `lines[2]`. Plain text: the DOM sets it with `textContent`, so
 * nothing is escaped here.
 */
export function popupLines(popup: PopupDump, name: string, codex: CodexProgress = { installed: false, hooked: false }): string[] {
  const who = popup.subagent ? [popup.subagent.actualModel ?? 'model pending', popup.subagent.agentType ?? 'subagent'] : [popup.look];
  const [newest, ...older] = popup.history;
  const earlier = older.slice(0, EARLIER_SHOWN);
  const lines = [
    [name, ...who].join(' · '),
    STATE_LABEL[popup.state],
    popup.look === 'codex' && popup.subagent === null ? codexProgressLine(codex) : null,
    popup.task,
    popup.project === null ? null : `專案：${popup.project}`,
    popup.elapsedSec === null ? null : `已跑 ${formatDuration(popup.elapsedSec)}`,
    `額度 ${formatPct(popup.remainingPct)}`,
    newest === undefined ? null : `上次 ${result(newest)}`,
    earlier.length === 0 ? null : '更早',
    ...earlier.map((entry) => `${formatClock(entry.ts)} ${result(entry)}`),
  ];
  return lines.filter((line): line is string => line !== null);
}

/** One tab at the top (12/10 第 11 點), as drawn. */
export interface RoomTab {
  id: number;
  /** Its number key, 1 to 9; null past the ninth. */
  key: number | null;
  /** The folder's name; the room of an office opened with no project has none. */
  label: string;
  /** The room's colour, which its terminals' tabs share (12/10 分頁顏色): `#rrggbb` only, else null (no swatch). */
  color: string | null;
  current: boolean;
  /** 「!」: a call waits there, or someone there waits on the player. */
  attention: boolean;
  /** 「✕」 unpins it: pinned, with no session, and not the current room. */
  closable: boolean;
}

export const NO_PROJECT_ROOM = '（沒有專案）';

/** A colour the page may set as is: `#rrggbb`. */
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** The tabs, one per room in the snapshot's order. */
export const roomTabs = (rooms: readonly RoomSnapshot[]): RoomTab[] =>
  rooms.map((r, i) => ({
    id: r.id,
    key: i < 9 ? i + 1 : null,
    label: r.name ?? NO_PROJECT_ROOM,
    color: r.color !== null && HEX_COLOR.test(r.color) ? r.color : null,
    current: r.current,
    attention: r.attention,
    closable: r.pinned && r.sessions === 0 && !r.current,
  }));
