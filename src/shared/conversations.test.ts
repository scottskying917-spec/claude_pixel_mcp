import { describe, expect, it } from 'vitest';
import {
  CODEX_CONVERSATION_ROWS,
  HANDOFF_SNIPPET,
  NO_MESSAGE,
  agyConversationRows,
  claudeConversationRows,
  conversationSnippet,
  conversationTime,
  isPlanText,
  isValidConversationId,
  validateLaunchChoice,
} from './conversations.ts';
import { HANDOFF_PROMPT, OLD_HANDOFF_PROMPT } from './model-switch.ts';
import type { ConversationEntry } from './types.ts';

const HOME = 'C:\\Users\\demo-user';
const id = (n: number) => `a0000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const at = (month: number, day: number, hour: number, minute: number) => new Date(2026, month - 1, day, hour, minute).getTime();
const entry = (n: number, snippet: string, modifiedMs: number, active = false, title: string | null = null): ConversationEntry => ({ id: id(n), modifiedMs, active, snippet, title, launchCwd: null });
const keys = (...ns: number[]) => ns.map((n) => `resume:${id(n)}`);
/** Eight conversations, newest first, the second one active. */
const LIST = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => entry(n, `訊息${n}`, at(12, 8, 20 - n, 5), n === 2));

describe('isValidConversationId', () => {
  it('accepts a lowercase UUID and nothing else', () => {
    expect(isValidConversationId(id(1))).toBe(true);
    expect(isValidConversationId('fab12ef2-0653-4766-992e-e9b3f9b397c0')).toBe(true);
    for (const bad of [id(1).toUpperCase(), `${id(1)}0`, id(1).slice(1), `${id(1)};calc`, `${id(1)}\n`, ` ${id(1)}`, '', 'a0000000-0000-4000-8000-00000000000g', 'a0000000000040008000000000000001']) {
      expect(isValidConversationId(bad), bad).toBe(false);
    }
  });
});

describe('isPlanText', () => {
  it('spots a /plan run, leading blanks allowed, and nothing that only starts alike', () => {
    expect(isPlanText('/plan Read .ai/brief.md')).toBe(true);
    expect(isPlanText('  /plan')).toBe(true);
    expect(isPlanText('/planner')).toBe(false);
    expect(isPlanText('請 /plan 一下')).toBe(false);
  });
});

describe('conversationSnippet', () => {
  it('keeps a short message as typed, on one line', () => {
    expect(conversationSnippet('先把 README\n更新一下', HOME)).toBe('先把 README 更新一下');
  });

  it('names the office hand-off prompt instead of quoting it', () => {
    expect(conversationSnippet(HANDOFF_PROMPT, HOME)).toBe(HANDOFF_SNIPPET);
    expect(conversationSnippet(` ${HANDOFF_PROMPT}\n`, HOME)).toBe(HANDOFF_SNIPPET);
    expect(conversationSnippet(OLD_HANDOFF_PROMPT, HOME)).toBe(HANDOFF_SNIPPET);
  });

  it('drops paste markers and cuts at 20 characters with one ellipsis', () => {
    expect(conversationSnippet('[Image #4] [Image #5] 看圖片', HOME)).toBe('看圖片');
    expect(conversationSnippet('[Pasted text #1 +20 lines] 照這個改', HOME)).toBe('照這個改');
    const long = conversationSnippet('切換主控的時候要能接上之前的對話而且每一列都要是中文', HOME);
    expect([...long]).toHaveLength(20);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toContain('……');
  });

  it('masks secrets and the home dir like any text on screen', () => {
    const shown = conversationSnippet('key sk-ant-api03-AbCdEfGhIjKlMnOpQrSt', HOME);
    expect(shown).not.toContain('AbCdEf');
    expect(conversationSnippet(`${HOME}\\x`, HOME)).toBe('~\\x');
  });

  it('is never blank: nothing, only markers or only control characters read as no message', () => {
    expect(conversationSnippet(null, HOME)).toBe(NO_MESSAGE);
    expect(conversationSnippet('', HOME)).toBe(NO_MESSAGE);
    expect(conversationSnippet('[Image #1]', HOME)).toBe(NO_MESSAGE);
    expect(conversationSnippet('\u0007\u200b \n', HOME)).toBe(NO_MESSAGE);
  });
});

describe('conversationTime', () => {
  it('prints local month, day, hour and minute, two digits each', () => {
    expect(conversationTime(at(1, 2, 3, 4))).toBe('01/02 03:04');
    expect(conversationTime(at(12, 8, 21, 5))).toBe('12/08 21:05');
  });
});

describe('agyConversationRows', () => {
  it('puts the newest first (the cursor starts there), then a new one, then five more, the active one marked', () => {
    const rows = agyConversationRows(LIST);
    expect(rows.map((r) => r.key)).toEqual([...keys(1), 'new', ...keys(2, 3, 4, 5, 6)]);
    expect(rows[0].label).toBe('訊息1（12/08 19:05）');
    expect(rows[1].label).toBe('開新對話（讀 STATE.md）');
    expect(rows[2].label).toBe('訊息2（12/08 18:05 · 進行中）');
    expect(rows[2].choice).toEqual({ kind: 'resume', id: id(2) });
  });

  it('offers only a new one when the project has no conversation', () => {
    expect(agyConversationRows([]).map((r) => r.key)).toEqual(['new']);
  });
});

describe('claudeConversationRows', () => {
  it('puts the newest first, then a new one, four more, and Claude Code own picker last', () => {
    const rows = claudeConversationRows(LIST);
    expect(rows.map((r) => r.key)).toEqual([...keys(1), 'new', ...keys(2, 3, 4, 5), 'resume-picker']);
    expect(rows[1].label).toBe('開新對話');
    expect(rows.at(-1)!.label).toBe('從 Claude 的對話清單挑…');
  });

  it('offers a new one and the picker when no conversation is known', () => {
    expect(claudeConversationRows([]).map((r) => r.key)).toEqual(['new', 'resume-picker']);
  });

  it("names a conversation by its title, as Claude Code's picker does, else by what the user last said (12/10 對話標題)", () => {
    const rows = claudeConversationRows([entry(1, '最後說的話', at(12, 10, 9, 5), true, '整理多專案分頁'), entry(2, '沒有標題的', at(12, 9, 18, 0))]);
    expect(rows.map((r) => r.label)).toEqual(['整理多專案分頁（12/10 09:05 · 進行中）', '開新對話', '沒有標題的（12/09 18:00）', '從 Claude 的對話清單挑…']);
  });
});

describe('validateLaunchChoice', () => {
  const allowed = new Set([id(4)]);
  const AGY = 'agy:gemini-4-neon-high' as const;

  it('reads no choice as a new conversation, as the IPC did before (12/8)', () => {
    expect(validateLaunchChoice('claude', undefined, allowed)).toEqual({ kind: 'new' });
    expect(validateLaunchChoice(AGY, undefined, allowed)).toEqual({ kind: 'new' });
  });

  it('lets both start new or resume an id they were shown, and only Claude Code open its own picker', () => {
    for (const controller of ['claude', AGY] as const) {
      expect(validateLaunchChoice(controller, { kind: 'new' }, allowed)).toEqual({ kind: 'new' });
      expect(validateLaunchChoice(controller, { kind: 'resume', id: id(4) }, allowed)).toEqual({ kind: 'resume', id: id(4) });
    }
    expect(validateLaunchChoice('claude', { kind: 'resume-picker' }, allowed)).toEqual({ kind: 'resume-picker' });
  });

  it('lets Codex start new or open its own list, and resume nothing by id (第 4 點)', () => {
    expect(validateLaunchChoice('codex', { kind: 'new' }, allowed)).toEqual({ kind: 'new' });
    expect(validateLaunchChoice('codex', { kind: 'resume-picker' }, allowed)).toEqual({ kind: 'resume-picker' });
    expect(validateLaunchChoice('codex', { kind: 'resume', id: id(4) }, allowed)).toBeNull();
    expect(CODEX_CONVERSATION_ROWS.map((r) => r.choice)).toEqual([{ kind: 'new' }, { kind: 'resume-picker' }]);
  });

  it('rebuilds the choice, so no extra field travels on', () => {
    expect(validateLaunchChoice(AGY, { kind: 'resume', id: id(4), extra: '; calc' }, allowed)).toEqual({ kind: 'resume', id: id(4) });
  });

  it.each([
    ['claude', { kind: 'continue' }],
    ['claude', { kind: 'resume', id: id(5) }],
    [AGY, { kind: 'continue' }],
    [AGY, { kind: 'resume-picker' }],
    [AGY, { kind: 'resume', id: id(5) }],
    [AGY, { kind: 'resume', id: `${id(4)};calc` }],
    [AGY, { kind: 'resume' }],
    [AGY, 'new'],
    [AGY, null],
    [AGY, { kind: 'other' }],
  ] as const)('refuses %s with %j', (controller, raw) => {
    expect(validateLaunchChoice(controller, raw, new Set([id(4), `${id(4)};calc`]))).toBeNull();
  });
});
