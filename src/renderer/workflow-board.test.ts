import { describe, expect, it } from 'vitest';
import { BUILT_IN_TEMPLATES, ROLE_OPTIONS, STANDARD_ASSIGNMENT, WORKFLOW_ROLES, optionLabel, type Assignment, type WorkflowBoardData, type WorkflowResult } from '../shared/workflow.ts';
import type { KeyInput } from './model-switch-menu.ts';
import { dismiss } from './click-outside.ts';
import { BOARD_TEXT, WorkflowBoard, boardKeyAction, boardLines, opensBoard, type BoardState, type WorkflowBoardApi } from './workflow-board.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });
const RESET = Date.parse('2026-12-12T22:23:00Z');
const PAUSED_UNTIL = Date.parse('2026-12-12T22:23:00Z');
const CLAUDE_ONLY = BUILT_IN_TEMPLATES[1].assignment;

/** What main would send: every option, Hydrogen not listed by agy, Neon paused, and the three built-in templates. */
function boardData(over: Partial<WorkflowBoardData> = {}): WorkflowBoardData {
  return {
    controllerLabel: 'Claude Code',
    roles: WORKFLOW_ROLES.map((role) => ({
      role,
      options: ROLE_OPTIONS[role].map((o) => ({
        id: o.id,
        label: optionLabel(o),
        available: !o.id.includes('hydrogen'),
        quota: { group: o.id.startsWith('agy:') ? 'gemini' : o.id === 'grok' ? 'grok' : 'claude-code', longPct: o.id.startsWith('agy:') ? 7 : 85, span: 'week', pausedUntilMs: o.id === 'agy:gemini-4-neon-high' ? PAUSED_UNTIL : null },
        note: null,
      })),
    })),
    active: null,
    templates: BUILT_IN_TEMPLATES.map((t) => ({ id: t.id, label: t.name, builtIn: true, assignment: t.assignment })),
    expiries: [
      { choice: 'none', atMs: null },
      { choice: 'gemini', atMs: RESET },
      { choice: 'agy-claude', atMs: null },
    ],
    rulesPath: '~\\.claude\\rules\\pixel-office-workflow.md',
    rulesOnDisk: false,
    warning: null,
    ...over,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

function setup() {
  const gets: ReturnType<typeof deferred<WorkflowBoardData>>[] = [];
  const sent: { op: string; args: unknown[]; reply: ReturnType<typeof deferred<WorkflowResult>> }[] = [];
  const call = (op: string) => (...args: unknown[]) => {
    const reply = deferred<WorkflowResult>();
    sent.push({ op, args, reply });
    return reply.promise;
  };
  const api: WorkflowBoardApi = {
    getWorkflow: () => {
      const d = deferred<WorkflowBoardData>();
      gets.push(d);
      return d.promise;
    },
    applyWorkflow: call('apply'),
    disableWorkflow: call('disable'),
    saveWorkflowTemplate: call('save'),
    deleteWorkflowTemplate: call('delete'),
  };
  const shown: BoardState[] = [];
  const board = new WorkflowBoard(api, (state) => shown.push(state));
  const press = (k: string, extra?: Partial<KeyInput>) => board.handleKey(key(k, extra));
  const lines = () => boardLines(shown.at(-1) ?? { kind: 'closed' });
  const text = () => lines().map((l) => l.text);
  return { board, gets, sent, press, lines, text, dump: () => board.dump() };
}

async function opened(data = boardData(), restore = false) {
  const t = setup();
  t.board.open(restore);
  t.gets[0].resolve(data);
  await flush();
  return t;
}

describe('keys', () => {
  it('opens with Enter or Space beside the board, standing still; never with a letter', () => {
    expect(opensBoard(key('Enter'), true)).toBe(true);
    expect(opensBoard(key(' '), true)).toBe(true);
    expect(opensBoard(key('Enter'), false)).toBe(false);
    expect(opensBoard(key('Enter', { repeat: true }), true)).toBe(false);
    expect(opensBoard(key('w'), true)).toBe(false);
  });

  it('maps arrows (held too), Enter, Esc, S and Delete, with an IME on as well; nothing with Ctrl', () => {
    expect(boardKeyAction(key('ArrowRight', { repeat: true }))).toBe('right');
    expect(boardKeyAction(key('Process', { code: 'KeyS' }))).toBe('save');
    expect(boardKeyAction(key('Delete'))).toBe('delete');
    expect(boardKeyAction(key('Escape'))).toBe('close');
    expect(boardKeyAction(key('Enter', { repeat: true }))).toBeNull();
    expect(boardKeyAction(key('s', { ctrlKey: true }))).toBeNull();
  });
});

describe('the draft', () => {
  it('opens on what is written (the standard workflow before any write), on the first role', async () => {
    const t = await opened();
    expect(t.dump()).toMatchObject({ row: 'analysis', draft: STANDARD_ASSIGNMENT, expiry: 'none', template: 'standard', draftTemplate: 'standard', dirty: true, busy: false });
    expect(t.text()[0]).toBe(`分工板 · 目前：${BOARD_TEXT.never} · ${BOARD_TEXT.unsaved}`);
    expect(t.lines()[1]).toEqual({ role: 'about', text: '決定多模型分工裡每個席位由誰做；寫入後，新開的 Claude Code 照它分工' });
    expect(t.text()[2]).toBe('流程：分析 Neon → 實作 主控 → 審查 Neon／高風險 Neon');
    expect(t.text()[3]).toMatch(/^ {2}主控 +Claude Code（用門口的電腦切換）$/);
  });

  it('shows 「（推薦）」, the weekly quota, and a paused option grayed with its return time and a warning', async () => {
    const t = await opened();
    const analysis = t.lines()[4];
    expect(analysis.role).toBe('selected paused');
    expect(analysis.text).toMatch(/^▶ 階段 1 分析 +◀ Neon High（推薦） +▶ Gemini 每週 7%（額度用完，\d\d\/\d\d \d\d:\d\d 恢復）$/);
    expect(t.text()).toContain(BOARD_TEXT.pausedWarning);
    expect(t.lines()[8]).toMatchObject({ role: 'row' });
    expect(t.lines()[8].text).toMatch(/^ {2}X 研究 +Grok（推薦） +Grok 未量測$/);
  });

  it('←→ steps through the options that can be written, skipping one agy does not list, and wraps', async () => {
    const t = await opened();
    t.press('ArrowRight');
    expect(t.dump()!.draft!.analysis).toBe('agy:gemini-4-carbon-high');
    t.press('ArrowRight'); // Hydrogen High is not listed: skipped
    expect(t.dump()!.draft!.analysis).toBe('controller');
    expect(t.dump()).toMatchObject({ draftTemplate: null, dirty: true });
    t.press('ArrowLeft');
    t.press('ArrowLeft');
    t.press('ArrowLeft');
    expect(t.dump()!.draft!.analysis).toBe('codex');
    t.press('ArrowLeft');
    expect(t.dump()!.draft!.analysis).toBe('sub:sonnet-high');
    expect(t.text()[2]).toBe('流程：分析 Sonnet → 實作 主控 → 審查 Neon／高風險 Neon');
  });

  it('Enter on a role writes the draft with its expiry; the reply shows what was written and how it takes effect', async () => {
    const t = await opened();
    t.press('ArrowLeft');
    t.press('ArrowLeft');
    t.press('Enter');
    expect(t.dump()).toMatchObject({ busy: true });
    expect(t.text().at(-1)).toBe(BOARD_TEXT.busy);
    t.press('ArrowDown'); // ignored while busy
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toMatchObject({ op: 'apply', args: [{ ...STANDARD_ASSIGNMENT, analysis: 'sub:sonnet-high' }, 'none'] });
    const written: Assignment = { ...STANDARD_ASSIGNMENT, analysis: 'sub:sonnet-high' };
    t.sent[0].reply.resolve({ ok: true, data: boardData({ active: { assignment: written, templateId: null, expiry: { kind: 'none' }, appliedAtMs: 1 } }) });
    await flush();
    expect(t.dump()).toMatchObject({ busy: false, dirty: false, row: 'analysis', notice: BOARD_TEXT.written('~\\.claude\\rules\\pixel-office-workflow.md') });
    expect(t.text()[0]).toBe('分工板 · 目前：自訂分工');
  });

  it('a refusal keeps the draft and shows main’s reason', async () => {
    const t = await opened();
    t.press('Enter');
    t.sent[0].reply.resolve({ ok: false, error: 'agy 沒有列出 gemini-4-neon-high，沒有寫入' });
    await flush();
    expect(t.dump()).toMatchObject({ busy: false, dirty: true, error: 'agy 沒有列出 gemini-4-neon-high，沒有寫入' });
  });

  it('Esc closes and drops the draft: the next open starts from what is written', async () => {
    const t = await opened();
    t.press('ArrowRight');
    t.press('Escape');
    expect(t.dump()).toBeNull();
    expect(t.text()).toEqual([]);
    t.board.open();
    t.gets[1].resolve(boardData());
    await flush();
    expect(t.dump()!.draft).toEqual(STANDARD_ASSIGNMENT);
  });
});

describe('templates and expiry', () => {
  const toTemplateRow = (t: ReturnType<typeof setup>) => WORKFLOW_ROLES.forEach(() => t.press('ArrowDown'));

  it('←→ picks a template, Enter puts it in the draft and moves to the expiry, Enter there writes both', async () => {
    const t = await opened();
    toTemplateRow(t);
    expect(t.dump()!.row).toBe('template');
    expect(t.text().at(-1)).toBe(BOARD_TEXT.templateHint);
    t.press('ArrowRight');
    expect(t.dump()!.template).toBe('claude-only');
    t.press('Enter');
    expect(t.dump()).toMatchObject({ row: 'expiry', draft: CLAUDE_ONLY, draftTemplate: 'claude-only', notice: BOARD_TEXT.applied('只用 Claude') });
    expect(t.sent).toEqual([]);
    t.press('ArrowRight');
    expect(t.dump()!.expiry).toBe('gemini');
    expect(t.lines().find((l) => l.text.includes('期限'))!.text).toMatch(/◀ 到 Gemini 每週額度重置（\d\d\/\d\d \d\d:\d\d） +▶/);
    t.press('ArrowRight');
    expect(t.lines().find((l) => l.text.includes('期限'))!.text).toContain(`到 agy Claude 每週額度重置${BOARD_TEXT.noReset}`);
    t.press('ArrowLeft');
    t.press('Enter');
    expect(t.sent[0]).toMatchObject({ op: 'apply', args: [CLAUDE_ONLY, 'gemini'] });
  });

  it('S saves the draft as a template, and the cursor lands on it', async () => {
    const t = await opened();
    t.press('s');
    expect(t.sent[0]).toMatchObject({ op: 'save', args: [STANDARD_ASSIGNMENT] });
    const data = boardData();
    data.templates.push({ id: 'custom-1', label: '自訂 1（12/09）', builtIn: false, assignment: STANDARD_ASSIGNMENT });
    t.sent[0].reply.resolve({ ok: true, data });
    await flush();
    expect(t.dump()).toMatchObject({ row: 'template', template: 'custom-1', notice: BOARD_TEXT.savedAs('自訂 1（12/09）') });
  });

  it('Delete removes a custom template, and refuses a built-in one without asking main', async () => {
    const data = boardData();
    data.templates.push({ id: 'custom-1', label: '自訂 1（12/09）', builtIn: false, assignment: { ...CLAUDE_ONLY, x: 'websearch' } });
    const t = await opened(data);
    toTemplateRow(t);
    t.press('Delete');
    expect(t.dump()!.error).toBe(BOARD_TEXT.builtIn);
    expect(t.sent).toEqual([]);
    t.press('ArrowLeft');
    t.press('Delete');
    expect(t.sent[0]).toMatchObject({ op: 'delete', args: ['custom-1'] });
    t.sent[0].reply.resolve({ ok: true, data: boardData() });
    await flush();
    expect(t.dump()).toMatchObject({ template: 'save-quota', notice: BOARD_TEXT.deleted('自訂 1（12/09）') });
  });

  it('opened from the expiry notice: the standard workflow is in the draft, on the expiry row, one Enter from written', async () => {
    const active = { assignment: CLAUDE_ONLY, templateId: 'claude-only' as const, expiry: { kind: 'until-reset' as const, group: 'gemini' as const, atMs: RESET }, appliedAtMs: 1 };
    const t = await opened(boardData({ active }), true);
    expect(t.dump()).toMatchObject({ row: 'expiry', draft: STANDARD_ASSIGNMENT, expiry: 'none', dirty: true, notice: BOARD_TEXT.restored });
    expect(t.text()[0]).toMatch(/^分工板 · 目前：只用 Claude（到 \d\d\/\d\d \d\d:\d\d） · 草稿未寫入$/);
    t.press('Enter');
    expect(t.sent[0]).toMatchObject({ op: 'apply', args: [STANDARD_ASSIGNMENT, 'none'] });
  });
});

describe('turning the rules file off', () => {
  const written = { assignment: CLAUDE_ONLY, templateId: 'claude-only' as const, expiry: { kind: 'none' as const }, appliedAtMs: 1 };

  it('the last row: arrows sideways do nothing, Enter asks main to delete the rules file, and the reply says new sessions follow CLAUDE.md', async () => {
    const t = await opened(boardData({ active: written, rulesOnDisk: true }));
    for (let i = 0; i < 10; i++) t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ row: 'off', draft: CLAUDE_ONLY });
    expect(t.lines().find((l) => l.role === 'selected')?.text).toContain(BOARD_TEXT.offValue);
    expect(t.text().at(-1)).toBe(BOARD_TEXT.offHint);
    t.press('ArrowRight');
    expect(t.dump()).toMatchObject({ row: 'off', draft: CLAUDE_ONLY });
    t.press('Enter');
    expect(t.sent).toEqual([expect.objectContaining({ op: 'disable', args: [] })]);
    t.sent[0].reply.resolve({ ok: true, data: boardData() });
    await flush();
    expect(t.dump()).toMatchObject({ busy: false, row: 'off', draft: STANDARD_ASSIGNMENT, notice: BOARD_TEXT.disabled });
    expect(t.text()[0]).toBe('分工板 · 目前：還沒寫入過（照 CLAUDE.md 的分工） · 草稿未寫入');
  });

  it('a rules file with nothing recorded is named in the title, so the board never claims CLAUDE.md is in effect', async () => {
    const t = await opened(boardData({ rulesOnDisk: true }));
    expect(t.text()[0]).toBe(`分工板 · 目前：${BOARD_TEXT.unrecorded} · 草稿未寫入`);
  });
});

describe('loading', () => {
  it('a late reply to a closed board is dropped, and a failed read says so in plain words', async () => {
    const t = setup();
    t.board.open();
    expect(t.text()).toEqual([BOARD_TEXT.title, BOARD_TEXT.about, BOARD_TEXT.loading]);
    t.press('Escape');
    t.gets[0].resolve(boardData());
    await flush();
    expect(t.dump()).toBeNull();
    const failing: WorkflowBoardApi = { getWorkflow: () => Promise.reject(new Error('gone')), applyWorkflow: async () => ({ ok: false, error: '' }), disableWorkflow: async () => ({ ok: false, error: '' }), saveWorkflowTemplate: async () => ({ ok: false, error: '' }), deleteWorkflowTemplate: async () => ({ ok: false, error: '' }) };
    const shown: BoardState[] = [];
    const board = new WorkflowBoard(failing, (s) => shown.push(s));
    board.open();
    await flush();
    expect(boardLines(shown.at(-1)!).map((l) => l.text)).toEqual([BOARD_TEXT.title, BOARD_TEXT.about, BOARD_TEXT.loadFailed, BOARD_TEXT.failedHint]);
  });

  it('shows main’s warning, and an agy controller with the note that agy does not read the rules', async () => {
    const t = await opened(boardData({ warning: '分工設定檔（workflow.json）讀不懂，已略過', controllerLabel: 'agy · Claude Opus 5.5 (High)' }));
    expect(t.lines()).toContainEqual({ role: 'warning', text: '分工設定檔（workflow.json）讀不懂，已略過' });
    expect(t.text()[3]).toContain('agy · Claude Opus 5.5 (High)（用門口的電腦切換）：agy 不讀這份分工');
  });

  it('a Codex controller says Codex does not read the rules (第 4 點)', async () => {
    const t = await opened(boardData({ controllerLabel: 'ChatGPT · Codex' }));
    expect(t.text()[3]).toContain('ChatGPT · Codex（用門口的電腦切換）：Codex 不讀這份分工');
  });

  it('an option main notes as unusable (Codex not installed) is grayed with the reason, still selectable, with a warning', async () => {
    const data = boardData();
    const withNote = { ...data, roles: data.roles.map((r) => ({ ...r, options: r.options.map((o) => (o.id === 'codex' ? { ...o, note: '（Codex 沒有安裝）' } : o)) })) };
    const t = await opened(withNote);
    t.press('ArrowLeft');
    expect(t.dump()!.draft!.analysis).toBe('codex');
    const analysis = t.lines()[4];
    expect(analysis.role).toBe('selected paused');
    expect(analysis.text).toContain('Codex（唯讀）');
    expect(analysis.text).toContain('（Codex 沒有安裝）');
    expect(t.text()).toContain(BOARD_TEXT.noteWarning);
  });
});

describe('a click outside the board (12/10 第 8 點)', () => {
  it('closes it, a draft and all, and leaves it open while it writes', async () => {
    const t = await opened();
    t.press('ArrowLeft');
    expect(t.dump()).toMatchObject({ dirty: true });
    expect(dismiss(t.board)).toBe(true);
    expect(t.board.isOpen).toBe(false);

    const busy = await opened();
    busy.press('ArrowLeft');
    busy.press('Enter');
    expect(busy.dump()).toMatchObject({ busy: true });
    expect(dismiss(busy.board)).toBe(false);
    expect(busy.dump()).toMatchObject({ busy: true });
  });
});
