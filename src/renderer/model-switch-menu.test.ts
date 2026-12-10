import { describe, expect, it } from 'vitest';
import { CODEX_LOGIN_FIRST, buildModelRows, type CurrentModel } from '../shared/model-switch.ts';
import type { AgyModelEntry, ClaudeLaunch, CodexLaunch, ControllerId, ConversationMenuData, ModelSwitchMenuData, ModelSwitchResult, SwitchLaunchChoice } from '../shared/types.ts';
import { MENU_VISIBLE_ROWS, ModelSwitchMenu, menuKeyAction, menuLines, opensMenu, rowWindow, type KeyInput, type MenuApi, type MenuState } from './model-switch-menu.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });

const AGY: AgyModelEntry[] = [
  { id: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
  { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
];
const ON_AGY_OPUS: CurrentModel = { controller: 'agy:claude-opus-5-5-high', claude: null, codex: null };
/** Main's answer from real rows: 0-3 Claude Code's Opus, Sonnet, Haiku and Fable, 4 agy Opus (Low, High; current), 5 an Orchestrator; 6 is 「新增模型」, 7 「一鍵設定」, 8 「使用說明」. */
const menuData = (agy: AgyModelEntry[] = AGY, current: CurrentModel = ON_AGY_OPUS, over: Partial<ModelSwitchMenuData> = {}): ModelSwitchMenuData => ({
  rows: buildModelRows(agy, current),
  projectName: 'demo project',
  modelsSource: 'fixture',
  warning: null,
  preferAgyOpus: false,
  rescanned: false,
  codexChecking: false,
  ...over,
});
const DATA = menuData();
const ACCOUNTS = DATA.rows.length;
const SETUP = ACCOUNTS + 1;
const HELP = SETUP + 1;
const MODEL_KEYS = ['claude:opus', 'claude:sonnet', 'claude:haiku', 'claude:fable', 'agy:claude-opus-5-5', 'agy:gemini-pro-orchestrator'];

const ID = 'a0000000-0000-4000-8000-000000000004';
const AGY_ROWS: ConversationMenuData = {
  controller: 'agy:claude-opus-5-5-high',
  rows: [
    { key: `resume:${ID}`, choice: { kind: 'resume', id: ID }, label: '測試失敗的那三個先修好（12/04 08:15）' },
    { key: 'new', choice: { kind: 'new' }, label: '開新對話（讀 STATE.md）' },
  ],
  warning: null,
};
const CLAUDE_ID = 'c0000000-0000-4000-8000-000000000001';
const CLAUDE_ROWS: ConversationMenuData = {
  controller: 'claude',
  rows: [
    { key: `resume:${CLAUDE_ID}`, choice: { kind: 'resume', id: CLAUDE_ID }, label: '切換時要顯示現在的對話紀錄（12/08 21:37 · 進行中）' },
    { key: 'new', choice: { kind: 'new' }, label: '開新對話' },
    { key: 'resume-picker', choice: { kind: 'resume-picker' }, label: '從 Claude 的對話清單挑…' },
  ],
  warning: null,
};

/** A promise the test settles by hand, to hold the menu in a state. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((done) => setTimeout(done, 0));

/** A menu over a fake IPC that records every list and switch it is asked for. */
function setup() {
  const lists: ReturnType<typeof deferred<ModelSwitchMenuData>>[] = [];
  const conversations: { controller: ControllerId; reply: ReturnType<typeof deferred<ConversationMenuData>> }[] = [];
  const switches: { controller: ControllerId; choice: SwitchLaunchChoice | undefined; claude: ClaudeLaunch | undefined; codex?: CodexLaunch; reply: ReturnType<typeof deferred<ModelSwitchResult>> }[] = [];
  const refreshes: (boolean | undefined)[] = [];
  const waits: (boolean | undefined)[] = [];
  const api: MenuApi = {
    listModelOptions: (options) => {
      const d = deferred<ModelSwitchMenuData>();
      lists.push(d);
      refreshes.push(options?.refresh);
      waits.push(options?.waitCodex);
      return d.promise;
    },
    listConversations: (controller) => {
      const reply = deferred<ConversationMenuData>();
      conversations.push({ controller, reply });
      return reply.promise;
    },
    switchController: (controller, choice, claude, codex) => {
      const reply = deferred<ModelSwitchResult>();
      switches.push({ controller, choice, claude, ...(codex === undefined ? {} : { codex }), reply });
      return reply.promise;
    },
  };
  const shown: MenuState[] = [];
  const helps: number[] = [];
  const setups: number[] = [];
  const accounts: number[] = [];
  const menu = new ModelSwitchMenu(api, (state) => shown.push(state), () => helps.push(shown.length), () => setups.push(shown.length), () => accounts.push(shown.length));
  const press = (k: string, extra?: Partial<KeyInput>) => menu.handleKey(key(k, extra));
  const dump = () => menu.dump();
  return { menu, lists, refreshes, waits, conversations, switches, shown, helps, setups, accounts, press, dump };
}

/** Opens the menu and lets the list arrive. */
async function opened(data = DATA) {
  const t = setup();
  t.menu.open();
  t.lists[0].resolve(data);
  await flush();
  return t;
}

/** Presses `k` `n` times. */
const times = (t: { press: (k: string) => void }, k: string, n: number) => {
  for (let i = 0; i < n; i++) t.press(k);
};

/** Opens the menu, picks the current row with Enter, and lets its conversations arrive. */
async function atConversations(rows = AGY_ROWS, data = DATA) {
  const t = await opened(data);
  t.press('Enter');
  t.conversations[0].reply.resolve(rows);
  await flush();
  return t;
}

describe('opensMenu (the menu is closed)', () => {
  it('M opens it anywhere, by key or by physical key, so a Chinese IME does not stop it', () => {
    for (const k of [key('m'), key('M'), key('Process', { code: 'KeyM' })]) expect(opensMenu(k, false)).toBe(true);
  });

  it('Enter and Space open it only next to the terminal while standing still', () => {
    for (const k of [key('Enter'), key(' '), key('Process', { code: 'Space' })]) {
      expect(opensMenu(k, true)).toBe(true);
      expect(opensMenu(k, false)).toBe(false);
    }
  });

  it('a held key, any modifier, or any other key does nothing', () => {
    expect(opensMenu(key('m', { repeat: true }), true)).toBe(false);
    expect(opensMenu(key('Enter', { repeat: true }), true)).toBe(false);
    for (const mod of ['ctrlKey', 'altKey', 'metaKey'] as const) {
      expect(opensMenu(key('m', { [mod]: true }), true)).toBe(false);
      expect(opensMenu(key('Enter', { [mod]: true }), true)).toBe(false);
    }
    for (const k of ['ArrowUp', 'Escape', 'n', 'Tab']) expect(opensMenu(key(k), true)).toBe(false);
  });
});

describe('menuKeyAction (the menu is open)', () => {
  it('maps arrows to the cursor and the effort, even held, Enter and Space to confirm, Escape to back and M to close (12/8, 12/9)', () => {
    expect(menuKeyAction(key('ArrowUp'))).toBe('up');
    expect(menuKeyAction(key('ArrowDown', { repeat: true }))).toBe('down');
    expect(menuKeyAction(key('ArrowLeft'))).toBe('left');
    expect(menuKeyAction(key('ArrowRight', { repeat: true }))).toBe('right');
    expect(menuKeyAction(key('Enter'))).toBe('confirm');
    expect(menuKeyAction(key(' '))).toBe('confirm');
    expect(menuKeyAction(key('Escape'))).toBe('back');
    expect(menuKeyAction(key('m'))).toBe('close');
    expect(menuKeyAction(key('Process', { code: 'KeyM' }))).toBe('close');
  });

  it('ignores a held Enter, Escape or M, any modifier, and keys the menu does not use', () => {
    for (const k of ['Enter', 'Escape', 'm']) expect(menuKeyAction(key(k, { repeat: true }))).toBeNull();
    expect(menuKeyAction(key('ArrowDown', { ctrlKey: true }))).toBeNull();
    expect(menuKeyAction(key('ArrowLeft', { altKey: true }))).toBeNull();
    expect(menuKeyAction(key('Enter', { altKey: true }))).toBeNull();
    for (const k of ['a', 'Tab']) expect(menuKeyAction(key(k))).toBeNull();
  });
});

describe('ModelSwitchMenu: the model step', () => {
  it('is closed and reports no menu until it is first opened', () => {
    const { menu, dump } = setup();
    expect(menu.isOpen).toBe(false);
    expect(dump()).toBeNull();
  });

  it('asks for the list on every open and starts the cursor on the current model at its current effort', async () => {
    const t = await opened();
    expect(t.menu.isOpen).toBe(true);
    expect(t.dump()).toEqual({
      open: true,
      step: 'model',
      selectedIndex: 4,
      models: [
        { key: 'claude:opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { key: 'claude:sonnet', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { key: 'claude:haiku', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { key: 'claude:fable', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { key: 'agy:claude-opus-5-5', efforts: ['low', 'high'] },
        { key: 'agy:gemini-pro-orchestrator', efforts: [null] },
      ],
      selectedModel: 'agy:claude-opus-5-5',
      selectedEffort: 'high',
      selectedController: 'agy:claude-opus-5-5-high',
      selectedClaude: null,
      rescanned: false,
      rows: [],
      selectedRow: null,
      busy: false,
      error: null,
      accountsSelected: false,
      setupSelected: false,
      helpSelected: false,
    });
    t.press('Escape');
    t.menu.open();
    expect(t.lists).toHaveLength(2);
  });

  it('asks main to rescan agy only when opened with refresh, and says so while it waits (D7)', async () => {
    const t = setup();
    t.menu.open();
    expect(menuLines(t.shown.at(-1)!)).toContainEqual({ role: 'info', text: '讀取模型清單…' });
    t.press('Escape');
    t.menu.open({ refresh: true });
    expect(menuLines(t.shown.at(-1)!)).toContainEqual({ role: 'info', text: '重新掃描模型…' });
    expect(t.refreshes).toEqual([false, true]);
    t.lists[1].resolve({ ...DATA, rescanned: true });
    await flush();
    expect(t.dump()).toMatchObject({ open: true, rescanned: true });
  });

  it('is open, and swallows keys, while the list loads', () => {
    const t = setup();
    t.menu.open();
    t.press('ArrowLeft');
    expect(t.menu.isOpen).toBe(true);
    expect(t.dump()).toMatchObject({ open: true, step: 'model', models: [], selectedModel: null, selectedController: null, busy: false });
  });

  it('moves the cursor with wrap-around, through 「新增模型」, 「一鍵設定」 and 「使用說明」 below the models, and Escape closes it', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: 5, selectedModel: 'agy:gemini-pro-orchestrator', selectedEffort: null, selectedController: 'agy:gemini-pro-orchestrator' });
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: ACCOUNTS, selectedModel: null, selectedController: null, accountsSelected: true, setupSelected: false, helpSelected: false });
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: SETUP, selectedModel: null, selectedController: null, selectedClaude: null, setupSelected: true, helpSelected: false });
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: HELP, selectedModel: null, selectedController: null, selectedClaude: null, setupSelected: false, helpSelected: true });
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: 0, selectedModel: 'claude:opus', selectedEffort: 'medium', selectedController: 'claude', selectedClaude: { model: 'opus', effort: 'medium' }, helpSelected: false });
    times(t, 'ArrowUp', 4);
    expect(t.dump()).toMatchObject({ selectedIndex: 5, accountsSelected: false, setupSelected: false, helpSelected: false });
    t.press('Escape');
    expect(t.menu.isOpen).toBe(false);
    expect(t.dump()).toMatchObject({ open: false, busy: false, error: null });
  });

  it('a list that arrives after the menu closed is dropped', async () => {
    const t = setup();
    t.menu.open();
    t.press('Escape');
    t.lists[0].resolve(DATA);
    await flush();
    expect(t.menu.isOpen).toBe(false);
  });

  it('a list that cannot be read shows an error and still closes with Escape', async () => {
    const t = setup();
    t.menu.open();
    t.lists[0].reject(new Error('ipc down'));
    await flush();
    expect(t.dump()).toMatchObject({ open: true, models: [], error: expect.any(String) });
    t.press('Enter');
    t.press('ArrowRight');
    expect(t.conversations).toHaveLength(0);
    t.press('Escape');
    expect(t.menu.isOpen).toBe(false);
  });

  it('Enter asks for the selected model conversations and switches nothing yet', async () => {
    const t = await opened();
    times(t, 'ArrowUp', 4);
    t.press('Enter');
    expect(t.conversations.map((c) => c.controller)).toEqual(['claude']);
    expect(t.switches).toEqual([]);
    expect(t.dump()).toMatchObject({ open: true, step: 'conversation', selectedController: 'claude', rows: [], selectedRow: null, busy: false });
  });

  it('Enter on 「新增模型」 closes the menu, then hands over to the accounts window once (第 4 點); it lists no conversation', async () => {
    const t = await opened();
    times(t, 'ArrowDown', 2);
    t.press('Enter');
    expect(t.menu.isOpen).toBe(false);
    expect(t.accounts).toEqual([t.shown.length]);
    expect(t.setups).toEqual([]);
    expect(t.helps).toEqual([]);
    expect(t.conversations).toEqual([]);
    expect(t.dump()).toMatchObject({ open: false, accountsSelected: false });
  });

  it('Enter on 「一鍵設定」 closes the menu, then hands over to the setup window once; it lists no conversation', async () => {
    const t = await opened();
    times(t, 'ArrowDown', 3);
    t.press('Enter');
    expect(t.menu.isOpen).toBe(false);
    expect(t.setups).toEqual([t.shown.length]);
    expect(t.helps).toEqual([]);
    expect(t.conversations).toEqual([]);
    expect(t.dump()).toMatchObject({ open: false, setupSelected: false });
  });

  it('Enter on 「使用說明」 closes the menu, then hands over to the manual once; it lists no conversation', async () => {
    const t = await opened();
    times(t, 'ArrowDown', 4);
    expect(t.helps).toEqual([]);
    t.press('Enter');
    expect(t.menu.isOpen).toBe(false);
    // Handed over after the closed menu was shown, so the cabinet opens with no other window open.
    expect(t.helps).toEqual([t.shown.length]);
    expect(t.setups).toEqual([]);
    expect(t.shown.at(-1)).toEqual({ kind: 'closed' });
    expect(t.conversations).toEqual([]);
    expect(t.switches).toEqual([]);
    expect(t.dump()).toMatchObject({ open: false, helpSelected: false });
  });

  it('only Enter on 「一鍵設定」 or 「使用說明」 hands over: not Escape or M on them, nor Enter on a model', async () => {
    const t = await opened();
    t.press('Enter');
    t.press('Escape');
    times(t, 'ArrowDown', 4);
    t.press('Escape');
    t.menu.open();
    t.lists[1].resolve(DATA);
    await flush();
    times(t, 'ArrowDown', 3);
    t.press('m');
    expect(t.menu.isOpen).toBe(false);
    expect(t.helps).toEqual([]);
    expect(t.setups).toEqual([]);
    expect(t.accounts).toEqual([]);
  });

  it('hands every change to its view', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.shown.map((s) => s.kind)).toEqual(['loading', 'ready', 'ready']);
  });
});

describe('ModelSwitchMenu: the effort (12/9 第 2 點)', () => {
  it('←→ changes the row\'s effort and stops at either end', async () => {
    const t = await opened();
    t.press('ArrowLeft');
    expect(t.dump()).toMatchObject({ selectedModel: 'agy:claude-opus-5-5', selectedEffort: 'low', selectedController: 'agy:claude-opus-5-5-low' });
    const shown = t.shown.length;
    t.press('ArrowLeft');
    expect(t.shown).toHaveLength(shown);
    times(t, 'ArrowRight', 3);
    expect(t.dump()).toMatchObject({ selectedEffort: 'high', selectedController: 'agy:claude-opus-5-5-high' });
    times(t, 'ArrowUp', 4);
    times(t, 'ArrowRight', 9);
    expect(t.dump()).toMatchObject({ selectedModel: 'claude:opus', selectedEffort: 'max', selectedController: 'claude', selectedClaude: { model: 'opus', effort: 'max' } });
    times(t, 'ArrowLeft', 9);
    expect(t.dump()).toMatchObject({ selectedEffort: 'low', selectedClaude: { model: 'opus', effort: 'low' } });
  });

  it('each row keeps its own effort while the cursor moves between rows', async () => {
    const t = await opened();
    t.press('ArrowLeft');
    times(t, 'ArrowUp', 3);
    t.press('ArrowRight');
    expect(t.dump()).toMatchObject({ selectedModel: 'claude:sonnet', selectedEffort: 'high' });
    t.press('ArrowUp');
    expect(t.dump()).toMatchObject({ selectedModel: 'claude:opus', selectedEffort: 'medium' });
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedModel: 'claude:sonnet', selectedEffort: 'high' });
    times(t, 'ArrowDown', 3);
    expect(t.dump()).toMatchObject({ selectedModel: 'agy:claude-opus-5-5', selectedEffort: 'low' });
  });

  it('←→ does nothing on a model without efforts or on 「新增模型」', async () => {
    const t = await opened();
    t.press('ArrowDown');
    const shown = t.shown.length;
    t.press('ArrowRight');
    t.press('ArrowLeft');
    t.press('ArrowDown');
    t.press('ArrowRight');
    t.press('ArrowLeft');
    expect(t.shown).toHaveLength(shown + 1);
    expect(t.dump()).toMatchObject({ accountsSelected: true });
  });

  it('Claude Code starts with the row\'s model and effort; agy with the effort\'s own model id', async () => {
    const claude = await opened();
    times(claude, 'ArrowUp', 2);
    times(claude, 'ArrowRight', 2);
    claude.press('Enter');
    expect(claude.conversations.map((c) => c.controller)).toEqual(['claude']);
    claude.conversations[0].reply.resolve(CLAUDE_ROWS);
    await flush();
    claude.press('Enter');
    expect(claude.switches.map((s) => [s.controller, s.choice, s.claude])).toEqual([['claude', { kind: 'resume', id: CLAUDE_ID }, { model: 'haiku', effort: 'xhigh' }]]);

    const agy = await opened();
    agy.press('ArrowLeft');
    agy.press('Enter');
    expect(agy.conversations.map((c) => c.controller)).toEqual(['agy:claude-opus-5-5-low']);
    agy.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    agy.press('Enter');
    expect(agy.switches.map((s) => [s.controller, s.claude])).toEqual([['agy:claude-opus-5-5-low', undefined]]);
  });

  it('←→ does nothing on the conversation step, and Escape back keeps each row\'s effort', async () => {
    const t = await opened();
    t.press('ArrowLeft');
    t.press('Enter');
    t.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    const conv = t.dump();
    t.press('ArrowRight');
    t.press('ArrowLeft');
    expect(t.dump()).toEqual(conv);
    t.press('Escape');
    expect(t.dump()).toMatchObject({ step: 'model', selectedModel: 'agy:claude-opus-5-5', selectedEffort: 'low' });
  });

  it('every open starts each row afresh from main\'s start', async () => {
    const t = await opened();
    t.press('ArrowLeft');
    t.press('Escape');
    t.menu.open();
    t.lists[1].resolve(DATA);
    await flush();
    expect(t.dump()).toMatchObject({ selectedModel: 'agy:claude-opus-5-5', selectedEffort: 'high' });
  });
});

describe('ModelSwitchMenu: the conversation step (12/8)', () => {
  it('starts on the first row, moves with wrap-around, and reports the rows by key', async () => {
    const t = await atConversations();
    expect(t.dump()).toMatchObject({ step: 'conversation', selectedIndex: 4, selectedController: 'agy:claude-opus-5-5-high', rows: [`resume:${ID}`, 'new'], selectedRow: `resume:${ID}` });
    t.press('ArrowDown');
    expect(t.dump()?.selectedRow).toBe('new');
    t.press('ArrowDown');
    expect(t.dump()?.selectedRow).toBe(`resume:${ID}`);
    t.press('ArrowUp');
    expect(t.dump()?.selectedRow).toBe('new');
  });

  it('Enter opens the selected row: busy until the reply, then closed', async () => {
    const t = await atConversations();
    t.press('Enter');
    expect(t.switches.map((s) => [s.controller, s.choice, s.claude])).toEqual([['agy:claude-opus-5-5-high', { kind: 'resume', id: ID }, undefined]]);
    expect(t.dump()).toMatchObject({ open: true, busy: true });
    t.switches[0].reply.resolve({ ok: true, controller: 'agy:claude-opus-5-5-high' });
    await flush();
    expect(t.menu.isOpen).toBe(false);
  });

  it('Claude Code resumes, starts or picks by its row; up from the first row wraps to its picker', async () => {
    const t = await opened();
    times(t, 'ArrowUp', 4);
    t.press('Enter');
    t.conversations[0].reply.resolve(CLAUDE_ROWS);
    await flush();
    t.press('ArrowUp');
    t.press('Enter');
    expect(t.switches.map((s) => [s.controller, s.choice, s.claude])).toEqual([['claude', { kind: 'resume-picker' }, { model: 'opus', effort: 'medium' }]]);
  });

  it('Escape goes back to the models with the cursor where it was; M closes the whole menu', async () => {
    const t = await atConversations();
    t.press('Escape');
    expect(t.dump()).toMatchObject({ open: true, step: 'model', selectedIndex: 4, rows: [], selectedRow: null });
    t.press('Enter');
    t.conversations[1].reply.resolve(AGY_ROWS);
    await flush();
    t.press('m');
    expect(t.menu.isOpen).toBe(false);
  });

  it('Escape while the conversations load goes back, and their late reply is dropped', async () => {
    const t = await opened();
    t.press('Enter');
    t.press('Escape');
    expect(t.dump()).toMatchObject({ step: 'model', selectedIndex: 4 });
    t.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    expect(t.dump()).toMatchObject({ step: 'model', rows: [] });
  });

  it('a late reply for a model left behind is dropped even after a new pick', async () => {
    const t = await opened();
    t.press('Enter');
    t.press('Escape');
    t.press('ArrowLeft');
    t.press('Enter');
    t.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    expect(t.dump()).toMatchObject({ step: 'conversation', selectedController: 'agy:claude-opus-5-5-low', rows: [] });
    t.conversations[1].reply.resolve({ ...AGY_ROWS, controller: 'agy:claude-opus-5-5-low' });
    await flush();
    expect(t.dump()?.rows).toEqual([`resume:${ID}`, 'new']);
  });

  it('conversations that cannot be read put the error on the model step', async () => {
    const t = await opened();
    t.press('Enter');
    t.conversations[0].reply.reject(new Error('not a model in the menu'));
    await flush();
    expect(t.dump()).toMatchObject({ step: 'model', selectedIndex: 4, error: expect.stringContaining('not a model in the menu') });
    t.press('Enter');
    expect(t.dump()).toMatchObject({ step: 'conversation', error: null });
  });

  it('while busy, Enter, Space, Escape, M and arrows do nothing', async () => {
    const t = await atConversations();
    t.press(' ');
    const busy = t.dump();
    for (const k of ['Enter', ' ', 'Escape', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'm']) t.press(k);
    expect(t.switches).toHaveLength(1);
    expect(t.dump()).toEqual(busy);
  });

  it('a refused switch keeps the conversation step open with the error, and the next try clears it', async () => {
    const t = await atConversations();
    t.press('ArrowDown');
    t.press('Enter');
    t.switches[0].reply.resolve({ ok: false, error: 'could not open the terminal' });
    await flush();
    expect(t.dump()).toMatchObject({ open: true, step: 'conversation', busy: false, error: 'could not open the terminal', selectedRow: 'new' });
    t.press('Enter');
    expect(t.dump()).toMatchObject({ busy: true, error: null });
  });

  it('a switch call that throws is an error, not a stuck busy menu', async () => {
    const t = await atConversations();
    t.press('Enter');
    t.switches[0].reply.reject(new Error('ipc down'));
    await flush();
    expect(t.dump()).toMatchObject({ open: true, busy: false, error: expect.any(String) });
  });

  it('with only Claude Code listed, the menu still switches', async () => {
    const t = await atConversations(CLAUDE_ROWS, menuData([], { controller: 'claude', claude: null, codex: null }, { modelsSource: 'unavailable', warning: 'agy models unavailable' }));
    t.press('Enter');
    expect(t.switches.map((s) => [s.controller, s.choice, s.claude])).toEqual([['claude', { kind: 'resume', id: CLAUDE_ID }, { model: 'opus', effort: 'medium' }]]);
  });
});

describe('menuLines', () => {
  const efforts = DATA.rows.map((r) => r.start);
  const ready = (over: Partial<Extract<MenuState, { kind: 'ready' }>> = {}): MenuState => ({ kind: 'ready', data: DATA, index: 0, efforts, error: null, ...over });
  const step2 = (over: Partial<Extract<MenuState, { kind: 'conversations' }>> = {}): MenuState => ({ kind: 'conversations', data: DATA, index: 4, efforts, conv: AGY_ROWS, row: 0, error: null, ...over });
  /** Every name padded to the longest, 「agy · Orchestrator (Carbon)」, so the efforts line up in the monospaced font. */
  const name = (label: string) => label.padEnd('agy · Orchestrator (Carbon)'.length);

  it('shows the folder name, one row per model with its effort, ◀ ▶ where the cursor\'s can move, the current one marked, and the keys', () => {
    expect(menuLines(ready())).toEqual([
      { role: 'title', text: '切換主控' },
      { role: 'about', text: '選一個模型，開新的終端機接手目前的工作' },
      { role: 'info', text: '專案 demo project' },
      { role: 'selected', text: `▶ ${name('Claude Code · Opus')}  ◀ Medium ▶` },
      { role: 'option', text: `  ${name('Claude Code · Sonnet')}    Medium` },
      { role: 'option', text: `  ${name('Claude Code · Haiku')}    Medium` },
      { role: 'option', text: `  ${name('Claude Code · Fable')}    Medium` },
      { role: 'option', text: `  ${name('agy · Claude Opus 5.5')}    High    （目前）` },
      { role: 'option', text: '  agy · Orchestrator (Carbon)' },
      { role: 'option', text: '  新增模型（登入 Claude、Gemini、ChatGPT、Grok）' },
      { role: 'option', text: '  一鍵設定' },
      { role: 'option', text: '  使用說明' },
      { role: 'hint', text: '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 關閉' },
    ]);
  });

  it('shows no arrow toward an end the effort has reached', () => {
    const at = (index: number, effort: number) => menuLines(ready({ index, efforts: efforts.map((e, i) => (i === index ? effort : e)) }))[3 + index].text;
    expect(at(0, 0)).toBe(`▶ ${name('Claude Code · Opus')}    Low    ▶`);
    expect(at(0, 4)).toBe(`▶ ${name('Claude Code · Opus')}  ◀ Max`);
    expect(at(4, 1)).toBe(`▶ ${name('agy · Claude Opus 5.5')}  ◀ High    （目前）`);
    expect(at(5, 0)).toBe('▶ agy · Orchestrator (Carbon)');
  });

  it('marks 「使用說明」, 「一鍵設定」 or 「新增模型」 under the cursor and says Enter opens it', () => {
    const lines = menuLines(ready({ index: HELP }));
    expect(lines.slice(-2)).toEqual([
      { role: 'selected', text: '▶ 使用說明' },
      { role: 'hint', text: '↑↓ 選擇 · Enter 打開使用說明 · Esc 關閉' },
    ]);
    expect(lines.filter((l) => l.role === 'selected')).toHaveLength(1);
    expect(menuLines(ready({ index: SETUP })).slice(-3)).toEqual([
      { role: 'selected', text: '▶ 一鍵設定' },
      { role: 'option', text: '  使用說明' },
      { role: 'hint', text: '↑↓ 選擇 · Enter 打開一鍵設定 · Esc 關閉' },
    ]);
    expect(menuLines(ready({ index: ACCOUNTS })).slice(-4)).toEqual([
      { role: 'selected', text: '▶ 新增模型（登入 Claude、Gemini、ChatGPT、Grok）' },
      { role: 'option', text: '  一鍵設定' },
      { role: 'option', text: '  使用說明' },
      { role: 'hint', text: '↑↓ 選擇 · Enter 打開模型帳號 · Esc 關閉' },
    ]);
  });

  it('says what the menu is for under the title in every state', () => {
    const states: MenuState[] = [ready(), step2(), { kind: 'loading', request: 1, refresh: false }, { kind: 'failed', error: 'x' }, { kind: 'busy', data: DATA, index: 4, efforts, conv: AGY_ROWS, row: 1 }];
    for (const state of states) expect(menuLines(state).slice(0, 2)).toEqual([{ role: 'title', text: '切換主控' }, { role: 'about', text: '選一個模型，開新的終端機接手目前的工作' }]);
  });

  it('says when no project is bound, and shows the warning and the error as plain text', () => {
    const lines = menuLines(ready({ data: { ...DATA, projectName: null, warning: 'agy models unavailable' }, error: '<b>no</b>' }));
    expect(lines).toContainEqual({ role: 'info', text: '未綁定專案' });
    expect(lines).toContainEqual({ role: 'warning', text: 'agy models unavailable' });
    expect(lines).toContainEqual({ role: 'error', text: '<b>no</b>' });
  });

  it('the conversation step names the picked model and effort, lists the rows with the cursor, and its keys', () => {
    expect(menuLines(step2())).toEqual([
      { role: 'title', text: '切換主控' },
      { role: 'about', text: '選一個模型，開新的終端機接手目前的工作' },
      { role: 'info', text: '專案 demo project' },
      { role: 'info', text: 'agy · Claude Opus 5.5 · High · 選擇對話' },
      { role: 'selected', text: '▶ 測試失敗的那三個先修好（12/04 08:15）' },
      { role: 'option', text: '  開新對話（讀 STATE.md）' },
      { role: 'hint', text: '↑↓ 選擇 · Enter 開啟 · Esc 返回' },
    ]);
    expect(menuLines(step2({ index: 2, efforts: [1, 1, 3, 1, 1, 0], conv: CLAUDE_ROWS }))[3]).toEqual({ role: 'info', text: 'Claude Code · Haiku · XHigh · 選擇對話' });
    expect(menuLines(step2({ index: 5 }))[3]).toEqual({ role: 'info', text: 'agy · Orchestrator (Carbon) · 選擇對話' });
    const lines = menuLines(step2({ conv: { ...AGY_ROWS, warning: '讀不到 agy 的對話清單，只能開新對話' }, error: 'could not open the terminal' }));
    expect(lines).toContainEqual({ role: 'warning', text: '讀不到 agy 的對話清單，只能開新對話' });
    expect(lines).toContainEqual({ role: 'error', text: 'could not open the terminal' });
  });

  it('says what it waits for while loading either list and while switching', () => {
    expect(menuLines({ kind: 'loading', request: 1, refresh: false })).toContainEqual({ role: 'info', text: '讀取模型清單…' });
    expect(menuLines({ kind: 'loading', request: 1, refresh: true })).toContainEqual({ role: 'info', text: '重新掃描模型…' });
    expect(menuLines({ kind: 'loading-conversations', data: DATA, index: 4, efforts, request: 1 })).toContainEqual({ role: 'info', text: '讀取對話清單…' });
    expect(menuLines({ kind: 'busy', data: DATA, index: 4, efforts, conv: AGY_ROWS, row: 1 })).toContainEqual({ role: 'hint', text: '切換中…' });
  });

  it('draws nothing when closed', () => {
    expect(menuLines({ kind: 'closed' })).toEqual([]);
  });

  it('the rows of the real agy list are the plan\'s twelve, in order', () => {
    expect(DATA.rows.map((r) => r.key)).toEqual(MODEL_KEYS);
  });
});

describe('the model step scrolls when its rows do not fit (12/9 第 2 點 review)', () => {
  /** Seven agy groups and an Orchestrator: with Claude Code's four, 「新增模型」, 「一鍵設定」 and 「使用說明」, 15 rows, four more than fit. */
  const MANY: AgyModelEntry[] = [
    ...['claude-opus-5-5', 'claude-sonnet-5-5', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-5-neon', 'gemini-5-carbon'].map((base) => ({ id: `${base}-high`, name: `${base} (High)` })),
    { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  ];
  const data = menuData(MANY);
  const count = data.rows.length + 3;
  const at = (index: number): MenuState => ({ kind: 'ready', data, index, efforts: data.rows.map((r) => r.start), error: null });
  const shown = (index: number) => menuLines(at(index)).filter((l) => l.role === 'option' || l.role === 'selected').map((l) => l.text);
  const more = (index: number) => menuLines(at(index)).filter((l) => l.text.startsWith('▲') || l.text.startsWith('▼')).map((l) => l.text);

  it('rowWindow shows every row that fits, else `visible` with the cursor inside, near the middle, never past either end', () => {
    expect(rowWindow(3, 6)).toEqual({ from: 0, to: 6 });
    expect(rowWindow(0, 13)).toEqual({ from: 0, to: MENU_VISIBLE_ROWS });
    expect(rowWindow(7, 13)).toEqual({ from: 2, to: 13 });
    expect(rowWindow(12, 13)).toEqual({ from: 2, to: 13 });
    for (let i = 0; i < 40; i++) {
      const { from, to } = rowWindow(i, 40);
      expect(to - from).toBe(MENU_VISIBLE_ROWS);
      expect(i >= from && i < to).toBe(true);
    }
  });

  it('shows at most MENU_VISIBLE_ROWS rows with the cursor always among them, and says how many are above and below', () => {
    expect(count).toBe(MENU_VISIBLE_ROWS + 4);
    for (let i = 0; i < count; i++) {
      const rows = shown(i);
      expect(rows).toHaveLength(MENU_VISIBLE_ROWS);
      expect(rows.filter((t) => t.startsWith('▶'))).toHaveLength(1);
    }
    expect(more(0)).toEqual(['▼ 下面還有 4 個']);
    expect(shown(0)[0]).toMatch(/Claude Code · Opus/);
    expect(more(count - 1)).toEqual(['▲ 上面還有 4 個']);
    expect(shown(count - 1).at(-1)).toBe('▶ 使用說明');
  });

  it('a list that fits shows no 還有 line', () => {
    expect(menuLines({ kind: 'ready', data: DATA, index: 0, efforts: DATA.rows.map((r) => r.start), error: null }).some((l) => /還有/.test(l.text))).toBe(false);
  });
});

describe('the cursor when main prefers agy Opus (M5)', () => {
  const ON_CLAUDE: CurrentModel = { controller: 'claude', claude: null, codex: null };
  const out = menuData(AGY, ON_CLAUDE, { preferAgyOpus: true });

  it('starts on agy Opus at High, and switches only after its conversation is picked', async () => {
    const t = await opened(out);
    expect(t.dump()).toMatchObject({ open: true, selectedModel: 'agy:claude-opus-5-5', selectedController: 'agy:claude-opus-5-5-high' });
    t.press('Enter');
    expect(t.conversations.map((c) => c.controller)).toEqual(['agy:claude-opus-5-5-high']);
    expect(t.switches).toEqual([]);
    t.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    t.press('Enter');
    expect(t.switches.map((s) => s.controller)).toEqual(['agy:claude-opus-5-5-high']);
  });

  it('takes the agy Opus that has a High effort, else the first one', async () => {
    const twoVersions = [{ id: 'claude-opus-6-0-medium', name: 'Claude Opus 6.0 (Medium)' }, ...AGY];
    expect((await opened(menuData(twoVersions, ON_CLAUDE, { preferAgyOpus: true }))).dump()).toMatchObject({ selectedController: 'agy:claude-opus-5-5-high' });
    expect((await opened(menuData(AGY.slice(0, 1), ON_CLAUDE, { preferAgyOpus: true }))).dump()).toMatchObject({ selectedController: 'agy:claude-opus-5-5-low' });
  });

  it('stays on the current model with no agy Opus to offer, or when main does not prefer it', async () => {
    expect((await opened(menuData(AGY.slice(2), ON_CLAUDE, { preferAgyOpus: true }))).dump()).toMatchObject({ selectedModel: 'claude:opus', selectedController: 'claude' });
    expect((await opened({ ...out, preferAgyOpus: false })).dump()).toMatchObject({ selectedModel: 'claude:opus', selectedController: 'claude' });
  });

  it('follows each fresh list, so a quota that ran out since the last open counts', async () => {
    const t = await opened({ ...out, preferAgyOpus: false });
    expect(t.dump()).toMatchObject({ selectedController: 'claude' });
    t.press('Escape');
    t.menu.open();
    t.lists[1].resolve(out);
    await flush();
    expect(t.dump()).toMatchObject({ selectedController: 'agy:claude-opus-5-5-high' });
  });
});

describe('Codex in the menu (12/9 第 4 點)', () => {
  const CODEX_ROWS: ConversationMenuData = {
    controller: 'codex',
    rows: [
      { key: 'new', choice: { kind: 'new' }, label: '開新對話（讀 STATE.md）' },
      { key: 'resume-picker', choice: { kind: 'resume-picker' }, label: '從 Codex 的對話清單挑…' },
    ],
    warning: null,
  };
  const withCodex = (login: 'logged_in' | 'logged_out' | 'unknown') => menuData(AGY, ON_AGY_OPUS, { rows: buildModelRows(AGY, ON_AGY_OPUS, { installed: true, login }) });
  const CODEX = 4;

  it('switches to Codex at the effort ←→ picked, and passes no Claude Code launch', async () => {
    const t = await opened(withCodex('logged_in'));
    t.press('ArrowUp');
    expect(t.dump()).toMatchObject({ selectedIndex: CODEX, selectedModel: 'codex', selectedEffort: 'medium', selectedController: 'codex' });
    t.press('ArrowRight');
    t.press('Enter');
    expect(t.conversations.map((c) => c.controller)).toEqual(['codex']);
    t.conversations[0].reply.resolve(CODEX_ROWS);
    await flush();
    t.press('ArrowDown');
    t.press('Enter');
    expect(t.switches.map(({ controller, choice, claude, codex }) => ({ controller, choice, claude, codex }))).toEqual([
      { controller: 'codex', choice: { kind: 'resume-picker' }, claude: undefined, codex: { effort: 'high' } },
    ]);
  });

  it('a logged-out Codex row says so, and Enter shows how to log in instead of asking for conversations', async () => {
    const t = await opened(withCodex('logged_out'));
    t.press('ArrowUp');
    expect(menuLines(t.shown.at(-1)!).find((l) => l.role === 'selected')!.text).toContain('（未登入）');
    t.press('Enter');
    expect(t.conversations).toEqual([]);
    expect(t.dump()).toMatchObject({ open: true, step: 'model', error: CODEX_LOGIN_FIRST });
  });

  it('shows at once while main checks a logged-out Codex again, then takes its answer in place (第 2 輪第 3 點)', async () => {
    const t = await opened({ ...withCodex('logged_out'), codexChecking: true });
    expect(t.waits).toEqual([undefined, true]);
    t.press('ArrowUp');
    t.press('ArrowRight');
    expect(t.dump()).toMatchObject({ selectedModel: 'codex', selectedEffort: 'high' });
    t.lists[1].resolve(withCodex('logged_in'));
    await flush();
    expect(t.dump()).toMatchObject({ selectedModel: 'codex', selectedEffort: 'high' });
    expect(menuLines(t.shown.at(-1)!).find((l) => l.role === 'selected')!.text).not.toContain('（未登入）');
    t.press('Enter');
    expect(t.conversations.map((c) => c.controller)).toEqual(['codex']);
  });

  it('asks for no check when main started none, and drops one that answers after the menu closed', async () => {
    expect((await opened(withCodex('logged_out'))).waits).toEqual([undefined]);
    const t = await opened({ ...withCodex('logged_out'), codexChecking: true });
    t.press('Escape');
    t.menu.open();
    t.lists[2].resolve(withCodex('logged_out'));
    await flush();
    t.lists[1].resolve(withCodex('logged_in'));
    await flush();
    t.press('ArrowUp');
    t.press('Enter');
    expect(t.conversations).toEqual([]);
    expect(t.dump()).toMatchObject({ error: CODEX_LOGIN_FIRST });
  });
});
