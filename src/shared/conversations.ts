/**
 * Resuming a conversation on a switch (12/8, v2 the same evening): each row shows the conversation's title (12/10),
 * else what the user last said in it,
 * the second step's rows, and checking the choice the renderer sends back. Pure: no Node, no DOM.
 */
import { HANDOFF_PROMPT, OLD_HANDOFF_PROMPT } from './model-switch.ts';
import { redactText } from './redact.ts';
import type { ConversationEntry, ConversationRow, ControllerId, SwitchLaunchChoice } from './types.ts';

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Claude Code's stand-ins for a pasted picture or a long paste: `[Image #2]`, `[Pasted text #1 +20 lines]`. */
const PASTE_MARKER = /\[(?:Image|Pasted text) #\d+[^\]]*\]/g;
const SNIPPET_MAX = 20;
const AGY_OTHERS = 5;
const CLAUDE_OTHERS = 4;

export const NO_MESSAGE = '（沒有訊息）';
export const HANDOFF_SNIPPET = '接手未完成的工作';

/** Conversation ids are lowercase UUIDs, agy's and Claude Code's alike; nothing else may reach a command line. */
export const isValidConversationId = (id: string): boolean => CONVERSATION_ID.test(id);

/** A `/plan …` run: the office's one-shot reviews and research, never a conversation to go back to. */
export const isPlanText = (text: string): boolean => /^\/plan(?:\s|$)/.test(text.trimStart());

/**
 * What a row shows for the user's last message: the office's own hand-off prompt by name, paste markers out, then
 * masked like any text on screen (secrets, the home dir), one line, at most 20 characters. Never blank.
 */
export function conversationSnippet(raw: string | null, homeDir: string): string {
  if (raw === null) return NO_MESSAGE;
  if (raw.trim() === HANDOFF_PROMPT || raw.trim() === OLD_HANDOFF_PROMPT) return HANDOFF_SNIPPET;
  return redactText(raw.replace(PASTE_MARKER, ' '), homeDir, SNIPPET_MAX) || NO_MESSAGE;
}

const two = (n: number) => String(n).padStart(2, '0');

/** `MM/DD HH:MM` in local time. */
export function conversationTime(ms: number): string {
  const at = new Date(ms);
  return `${two(at.getMonth() + 1)}/${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

const resumeRow = (c: ConversationEntry): ConversationRow => ({
  key: `resume:${c.id}`,
  choice: { kind: 'resume', id: c.id },
  // Its name, as Claude Code's own picker and the desktop app show it, when it has one; else what the user last said.
  label: `${c.title ?? c.snippet}（${conversationTime(c.modifiedMs)}${c.active ? ' · 進行中' : ''}）`,
});

const NEW_AGY: ConversationRow = { key: 'new', choice: { kind: 'new' }, label: '開新對話（讀 STATE.md）' };
const NEW_CLAUDE: ConversationRow = { key: 'new', choice: { kind: 'new' }, label: '開新對話' };
const CLAUDE_PICKER: ConversationRow = { key: 'resume-picker', choice: { kind: 'resume-picker' }, label: '從 Claude 的對話清單挑…' };
const CODEX_PICKER: ConversationRow = { key: 'resume-picker', choice: { kind: 'resume-picker' }, label: '從 Codex 的對話清單挑…' };

/** Codex's second step (第 4 點): a new one with the hand-off prompt, or `codex resume`, its own list. Its files are never read. */
export const CODEX_CONVERSATION_ROWS: readonly ConversationRow[] = [NEW_AGY, CODEX_PICKER];

/** agy's second step, from this project's conversations newest first: the newest (the cursor starts there), a new one, five more. */
export function agyConversationRows(list: readonly ConversationEntry[]): ConversationRow[] {
  const [newest, ...others] = list;
  return newest === undefined ? [NEW_AGY] : [resumeRow(newest), NEW_AGY, ...others.slice(0, AGY_OTHERS).map(resumeRow)];
}

/** Claude Code's second step: the newest (usually this very conversation), a new one, four more, then Claude's own list. */
export function claudeConversationRows(list: readonly ConversationEntry[]): ConversationRow[] {
  const [newest, ...others] = list;
  return newest === undefined ? [NEW_CLAUDE, CLAUDE_PICKER] : [resumeRow(newest), NEW_CLAUDE, ...others.slice(0, CLAUDE_OTHERS).map(resumeRow), CLAUDE_PICKER];
}

/**
 * `raw` rebuilt as a choice `controller` can start, its id a UUID; null for anything else. No choice means a new one.
 * Claude Code and Codex have their own picker; Codex resumes nothing by id.
 */
export function launchChoiceFor(controller: ControllerId, raw: unknown): SwitchLaunchChoice | null {
  if (raw === undefined) return { kind: 'new' };
  if (typeof raw !== 'object' || raw === null) return null;
  const { kind, id } = raw as { kind?: unknown; id?: unknown };
  if (kind === 'new') return { kind: 'new' };
  if (kind === 'resume-picker') return controller === 'claude' || controller === 'codex' ? { kind } : null;
  return kind === 'resume' && controller !== 'codex' && typeof id === 'string' && isValidConversationId(id) ? { kind: 'resume', id } : null;
}

/** `launchChoiceFor`, and an id to resume must be one the renderer was shown (`allowedIds`). */
export function validateLaunchChoice(controller: ControllerId, raw: unknown, allowedIds: ReadonlySet<string>): SwitchLaunchChoice | null {
  const choice = launchChoiceFor(controller, raw);
  return choice?.kind === 'resume' && !allowedIds.has(choice.id) ? null : choice;
}
