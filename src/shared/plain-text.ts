/**
 * What the inspect card says a creature is doing, in plain Traditional Chinese. A phrase is built only from an
 * event's structured fields, so no command, tool input or raw event name can reach the card through it.
 */
import type { PixelEvent } from './formats.ts';
import type { AgentState, CabinetTab, FindMeTier } from './types.ts';

/**
 * The tools the office tells apart, by what they do. The card's phrase and the desk monitor's colour both read this one
 * table. Claude Code's names first, then agy's (its snake_case names, with the older ones agy may still send), then
 * Codex's `apply_patch` (its file edits; its shell is `Bash`, like Claude Code's).
 */
export const TOOL_GROUPS = {
  read: ['Read', 'NotebookRead', 'read_file', 'view_file'],
  search: ['Grep', 'Glob', 'LS'],
  edit: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'edit_file', 'write_file', 'write_to_file', 'replace_file_content', 'apply_patch'],
  shell: ['Bash', 'PowerShell', 'run_command'],
  web: ['WebFetch', 'WebSearch', 'search_web'],
  agent: ['Agent', 'Task', 'invoke_subagent', 'define_subagent', 'manage_subagents'],
  ask: ['AskUserQuestion', 'ask_question'],
} as const satisfies Record<string, readonly string[]>;
export type ToolGroup = keyof typeof TOOL_GROUPS;

/** A Map, never an object literal: a tool named `constructor` must not find a prototype key. */
const GROUP_OF: ReadonlyMap<string, ToolGroup> = new Map(
  (Object.entries(TOOL_GROUPS) as [ToolGroup, readonly string[]][]).flatMap(([group, tools]) => tools.map((tool) => [tool, group] as const)),
);

/** The group of a known tool; null for any other tool, or none. */
export const toolGroupOf = (tool: string | null): ToolGroup | null => (tool !== null && GROUP_OF.get(tool)) || null;

/** Tools whose `tool_input.description` is the caller's own plain words for the call, shown before any phrase. */
export const DESCRIPTION_TOOLS: ReadonlySet<string> = new Set([...TOOL_GROUPS.shell, ...TOOL_GROUPS.agent]);

export const APPROVAL_PHRASE = '等你核准';
export const SUBAGENT_STARTED = '子代理開始工作';
export const SUBAGENT_FINISHED = '子代理完成工作';
/** What Opus says when it comes over at the end of a turn, and when its quota runs out (M3 D3). */
export const TURN_DONE = '這輪做完了';
export const QUOTA_OUT = '額度用完了';
/** The same, while Claude Code is the controller: agy's Opus is the way on (M5). */
export const QUOTA_OUT_SWITCH = '額度用完了，可以改用 agy Opus';
/** What a creature says in its speech bubble once it reaches the player (M3 D5). */
export const FIND_ME_SPEECH: Readonly<Record<FindMeTier, string>> = { 1: '找你！', 2: '做完了！' };
export const REPLY = '等你回覆';

/** Every word the file cabinet window shows of its own (M3 D9). */
export const CABINET_TEXT = {
  title: '檔案櫃',
  about: '看 Claude Code 的設定檔、技能，和辦公室的使用說明（只能看，不能改）',
  tabs: { claude_md: 'CLAUDE.md', skills: '技能', plugins: '外掛技能', manual: '使用說明' } satisfies Record<CabinetTab, string>,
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

const TOOL_PHRASES: Readonly<Record<ToolGroup, string>> = {
  read: '讀檔案',
  search: '搜尋程式碼',
  edit: '修改檔案',
  shell: '執行指令',
  web: '查資料',
  agent: '指派子代理',
  ask: REPLY,
};

/** Maps, never object literals: a notification or event named `constructor` must not find a prototype key. */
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
  // agy's first model call of a turn, before any tool; Codex's prompt, which the office never keeps.
  ['PreInvocation', '思考中'],
  ['UserPromptSubmit', '思考中'],
]);

/** `emit activity` sets a state by hand. */
const STATE_PHRASES: Readonly<Record<AgentState, string>> = {
  idle: '閒置中',
  working: '工作中',
  delegating: '指派中',
  verifying: '驗證中',
  waiting_user: REPLY,
  exhausted: '額度用完',
};

export type PhraseFields = Pick<PixelEvent, 'event' | 'tool_name' | 'notification_type' | 'is_verify' | 'state'>;

function toolPhrase(tool: string | null, isVerify: boolean | null): string {
  if (tool === 'Skill') return isVerify ? '執行驗證' : '執行技能';
  const group = toolGroupOf(tool);
  return group === null ? '使用工具' : TOOL_PHRASES[group];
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
