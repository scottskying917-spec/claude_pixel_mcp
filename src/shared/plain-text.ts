/**
 * What the inspect card says a creature is doing, in plain Traditional Chinese. A phrase is built only from an
 * event's structured fields, so no command, tool input or raw event name can reach the card through it.
 */
import type { PixelEvent } from './formats.ts';
import type { AgentState, CabinetTab, FindMeTier } from './types.ts';

/** Tools whose `tool_input.description` is the caller's own plain words for the call, shown before any phrase. */
export const DESCRIPTION_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell', 'Agent', 'Task']);

export const APPROVAL_PHRASE = '等你核准';
export const SUBAGENT_STARTED = '子代理開始工作';
export const SUBAGENT_FINISHED = '子代理完成工作';
/** What Opus says when it comes over at the end of a turn, and when its quota runs out (M3 D3). */
export const TURN_DONE = '這輪做完了';
export const QUOTA_OUT = '額度用完了';
/** What a creature says in its speech bubble once it reaches the player (M3 D5). */
export const FIND_ME_SPEECH: Readonly<Record<FindMeTier, string>> = { 1: '找你！', 2: '做完了！' };
const REPLY = '等你回覆';

/** Every word the file cabinet window shows of its own (M3 D9). */
export const CABINET_TEXT = {
  title: '檔案櫃',
  tabs: { claude_md: 'CLAUDE.md', skills: '技能', plugins: '外掛技能' } satisfies Record<CabinetTab, string>,
  scopes: { global: '全域', project: '專案' } satisfies Record<'global' | 'project', string>,
  project: (name: string) => `專案：${name}`,
  noProject: '沒有綁定專案',
  empty: '這裡沒有檔案',
  skipped: (count: number) => `有 ${count} 個項目讀不到，已略過`,
  loading: '讀取中…',
  truncated: '檔案太大，只顯示前 256 KB',
  pluginOnly: '外掛技能只顯示名稱和說明',
  listFailed: '讀不到檔案櫃',
  readFailed: '讀不到這個檔案',
  listHint: '←→ 分頁 · ↑↓ 選擇 · Enter 打開 · Esc 關閉',
  readHint: '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單',
  backHint: 'Esc 或 Backspace 回清單',
  failedHint: 'Esc 關閉',
} as const;

/** Maps, never object literals: a tool named `constructor` must not find a prototype key. */
const TOOL_PHRASES: ReadonlyMap<string, string> = new Map([
  ...['Read', 'NotebookRead'].map((t) => [t, '讀檔案'] as const),
  ...['Grep', 'Glob', 'LS'].map((t) => [t, '搜尋程式碼'] as const),
  ...['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].map((t) => [t, '修改檔案'] as const),
  ...['Bash', 'PowerShell'].map((t) => [t, '執行指令'] as const),
  ...['WebFetch', 'WebSearch'].map((t) => [t, '查資料'] as const),
  ...['Agent', 'Task'].map((t) => [t, '指派子代理'] as const),
  ['AskUserQuestion', REPLY],
]);

const NOTIFICATION_PHRASES: ReadonlyMap<string, string> = new Map([
  ['idle_prompt', REPLY],
  ['permission_prompt', APPROVAL_PHRASE],
  ['elicitation_dialog', REPLY],
]);

const EVENT_PHRASES: ReadonlyMap<string, string> = new Map([
  ['PermissionRequest', APPROVAL_PHRASE],
  ['SubagentStart', SUBAGENT_STARTED],
  ['SubagentStop', SUBAGENT_FINISHED],
  ['Stop', '回合結束'],
  ['SessionStart', '開始工作階段'],
  ['SessionEnd', '結束工作階段'],
]);

/** `emit activity` sets a state by hand. */
const STATE_PHRASES: Readonly<Record<AgentState, string>> = {
  idle: '待命',
  working: '工作中',
  delegating: '指派中',
  verifying: '驗證中',
  waiting_user: REPLY,
  exhausted: '額度用完',
};

export type PhraseFields = Pick<PixelEvent, 'event' | 'tool_name' | 'notification_type' | 'is_verify' | 'state'>;

function toolPhrase(tool: string | null, isVerify: boolean | null): string {
  if (tool === 'Skill') return isVerify ? '執行驗證' : '執行技能';
  return (tool !== null && TOOL_PHRASES.get(tool)) || '使用工具';
}

/** The fixed phrase for an event. Unknown tools, notifications and events get a generic phrase, never their name. */
export function plainPhrase(e: PhraseFields): string {
  switch (e.event) {
    case 'PreToolUse':
    case 'PostToolUse':
      return toolPhrase(e.tool_name, e.is_verify);
    case 'Notification':
      return (e.notification_type !== null && NOTIFICATION_PHRASES.get(e.notification_type)) || '通知';
    case 'Activity':
      return e.state === null ? '處理中' : STATE_PHRASES[e.state];
    default:
      return EVENT_PHRASES.get(e.event) ?? '處理中';
  }
}
