import { describe, expect, it } from 'vitest';
import { CODEX_LOGIN_FIRST, buildModelRows, type CurrentModel } from '../shared/model-switch.ts';
import type { AgyModelEntry, ClaudeLaunch, CodexLaunch, ControllerId, ConversationMenuData, ModelSwitchMenuData, ModelSwitchResult, SwitchLaunchChoice } from '../shared/types.ts';
import { dismiss } from './click-outside.ts';
import { DOUBLE_CLICK_MS, MENU_VISIBLE_ROWS, ModelSwitchMenu, menuKeyAction, menuLines, opensMenu, rowWindow, type KeyInput, type MenuApi, type MenuState } from './model-switch-menu.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });

const AGY: AgyModelEntry[] = [
  { id: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
  { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
];
const ON_AGY_OPUS: CurrentModel = { controller: 'agy:claude-opus-5-5-high', claude: null, codex: null };
/** Main's answer from real rows: 0-3 Claude Code's Opus, Sonnet, Haiku and Fable, 4 agy Opus (Low, High; current), 5 an Orchestrator. */
const menuData = (agy: AgyModelEntry[] = AGY, current: CurrentModel = ON_AGY_OPUS, over: Partial<ModelSwitchMenuData> = {}): ModelSwitchMenuData => ({
  rows: buildModelRows(agy, current),
  projectName: 'demo project',
  modelsSource: 'fixture',
  warning: null,
  preferAgyOpus: false,
  rescanned: false,
  ...over,
});
const DATA = menuData();
/** The same list as main detects it again (12/10 第 9 點). */
const fresh = (data: ModelSwitchMenuData = DATA): ModelSwitchMenuData => ({ ...data, rescanned: true });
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

/**
 * A menu over a fake IPC that records every list and switch it is asked for. Its clock moves on a second each time the
 * menu reads it, so no two row clicks are one double-click, unless `now` says otherwise.
 */
function setup(now?: () => number) {
  let clock = 0;
  const lists: (ReturnType<typeof deferred<ModelSwitchMenuData>> & { refresh: boolean })[] = [];
  const conversations: { controller: ControllerId; reply: ReturnType<typeof deferred<ConversationMenuData>> }[] = [];
  const switches: { controller: ControllerId; choice: SwitchLaunchChoice | undefined; claude: ClaudeLaunch | undefined; codex?: CodexLaunch; reply: ReturnType<typeof deferred<ModelSwitchResult>> }[] = [];
  const api: MenuApi = {
    listModelOptions: (options) => {
      const d = deferred<ModelSwitchMenuData>();
      lists.push({ ...d, refresh: options?.refresh === true });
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
  const menu = new ModelSwitchMenu(api, (state) => shown.push(state), () => helps.push(shown.length), () => setups.push(shown.length), () => accounts.push(shown.length), now ?? (() => (clock += 1_000)));
  const press = (k: string, extra?: Partial<KeyInput>) => menu.handleKey(key(k, extra));
  const dump = () => menu.dump();
  const lines = () => menuLines(shown.at(-1)!);
  return { menu, lists, conversations, switches, shown, helps, setups, accounts, press, dump, lines };
}

/** Opens the model step directly, as the terminal does, and lets main's last list arrive; the new one still runs. */
async function opened(data = DATA, now?: () => number) {
  const t = setup(now);
  t.menu.openModels();
  t.lists[0].resolve(data);
  await flush();
  return t;
}

/** Presses `k` `n` times. */
const times = (t: { press: (k: string) => void }, k: string, n: number) => {
  for (let i = 0; i < n; i++) t.press(k);
};

/** Opens the model step, picks the current row with Enter, and lets its conversations arrive. */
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
    expect(opensMenu(key('Escape', { repeat: true }), false)).toBe(false);
    expect(opensMenu(key('Escape', { ctrlKey: true }), false)).toBe(false);
    for (const k of ['ArrowUp', 'n', 'Tab']) expect(opensMenu(key(k), true)).toBe(false);
  });

  it('Escape opens it anywhere too (12/11 第 4 點), by key or by physical key', () => {
    for (const k of [key('Escape'), key('Process', { code: 'Escape' })]) expect(opensMenu(k, false)).toBe(true);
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

describe('ModelSwitchMenu: the home step (12/10 第 9 點)', () => {
  it('is closed and reports no menu until it is first opened', () => {
    const { menu, dump } = setup();
    expect(menu.isOpen).toBe(false);
    expect(dump()).toBeNull();
  });

  it('M opens the home step on 「切換模型」 and asks main for nothing yet', () => {
    const t = setup();
    t.menu.open();
    expect(t.menu.isOpen).toBe(true);
    expect(t.dump()).toEqual({
      open: true,
      step: 'home',
      homeItem: 'model',
      detect: null,
      selectedIndex: 0,
      models: [],
      selectedModel: null,
      selectedEffort: null,
      selectedController: null,
      selectedClaude: null,
      rows: [],
      selectedRow: null,
      busy: false,
      error: null,
    });
    expect(t.lines()).toEqual([
      { role: 'title', text: '選單' },
      { role: 'about', text: '選一項，Enter 進入' },
      { role: 'selected', text: '▶ 切換模型', pick: { row: 0, enter: true } },
      { role: 'option', text: '  串接模型（登入 Claude、Gemini、ChatGPT、Grok）', pick: { row: 1, enter: true } },
      { role: 'option', text: '  模型 hook 設定', pick: { row: 2, enter: true } },
      { role: 'option', text: '  使用說明', pick: { row: 3, enter: true } },
      { role: 'hint', text: '↑↓ 選擇 · Enter 進入 · Esc 關閉' },
    ]);
    expect(t.lists).toEqual([]);
  });

  it('↑↓ moves through the four items with wrap-around; ←→ does nothing', () => {
    const t = setup();
    t.menu.open();
    const items = () => t.dump()?.homeItem;
    t.press('ArrowDown');
    expect(items()).toBe('accounts');
    t.press('ArrowDown');
    expect(items()).toBe('setup');
    t.press('ArrowDown');
    expect(items()).toBe('help');
    t.press('ArrowDown');
    expect(items()).toBe('model');
    t.press('ArrowUp');
    expect(items()).toBe('help');
    const shown = t.shown.length;
    t.press('ArrowLeft');
    t.press('ArrowRight');
    expect(t.shown).toHaveLength(shown);
  });

  it('Escape or M closes it', () => {
    for (const k of ['Escape', 'm']) {
      const t = setup();
      t.menu.open();
      t.press(k);
      expect(t.menu.isOpen).toBe(false);
      expect(t.dump()).toMatchObject({ open: false, step: 'model', homeItem: null });
    }
  });

  it('Enter on 「串接模型」, 「模型 hook 設定」 or 「使用說明」 closes the menu, then hands over to its window once; no list is asked for', () => {
    for (const [down, handed] of [
      [1, 'accounts'],
      [2, 'setups'],
      [3, 'helps'],
    ] as const) {
      const t = setup();
      t.menu.open();
      times(t, 'ArrowDown', down);
      t.press('Enter');
      expect(t.menu.isOpen).toBe(false);
      // Handed over after the closed menu was shown, so the window opens with no other window open.
      expect(t.shown.at(-1)).toEqual({ kind: 'closed' });
      expect({ accounts: t.accounts, setups: t.setups, helps: t.helps }).toEqual({ accounts: [], setups: [], helps: [], [handed]: [t.shown.length] });
      expect(t.lists).toEqual([]);
    }
  });

  it('only Enter hands over: not Escape or M on an item', () => {
    const t = setup();
    for (const k of ['Escape', 'm']) {
      t.menu.open();
      times(t, 'ArrowDown', 3);
      t.press(k);
    }
    expect([t.accounts, t.setups, t.helps]).toEqual([[], [], []]);
  });

  it('Enter on 「切換模型」 enters the model step, which asks main for its last list and for a new one', () => {
    const t = setup();
    t.menu.open();
    t.press('Enter');
    expect(t.lists.map((l) => l.refresh)).toEqual([false, true]);
    expect(t.dump()).toMatchObject({ open: true, step: 'model', homeItem: null, detect: 'running', models: [] });
    expect(t.lines()).toContainEqual({ role: 'info', text: '偵測模型中…' });
  });

  it('Escape on the model step goes back home, on 「切換模型」; M closes the whole menu', async () => {
    const t = setup();
    t.menu.open();
    t.press('Enter');
    t.press('Escape');
    expect(t.dump()).toMatchObject({ open: true, step: 'home', homeItem: 'model' });
    // Back home while the lists load: their late answers are dropped.
    t.lists[0].resolve(DATA);
    t.lists[1].resolve(fresh());
    await flush();
    expect(t.dump()).toMatchObject({ step: 'home', models: [] });
    t.press('Enter');
    t.lists[2].resolve(DATA);
    await flush();
    expect(t.lines().at(-1)).toEqual({ role: 'hint', text: '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 返回' });
    t.press('m');
    expect(t.menu.isOpen).toBe(false);
  });

  it('Escape from the conversation step goes back to the models, then home', async () => {
    const t = setup();
    t.menu.open();
    t.press('Enter');
    t.lists[0].resolve(DATA);
    await flush();
    t.press('Enter');
    t.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    expect(t.dump()?.step).toBe('conversation');
    t.press('Escape');
    expect(t.dump()?.step).toBe('model');
    t.press('Escape');
    expect(t.dump()).toMatchObject({ step: 'home', homeItem: 'model' });
    t.press('Escape');
    expect(t.menu.isOpen).toBe(false);
  });
});

describe('ModelSwitchMenu: the model step', () => {
  it('opened directly, it asks for both lists and starts the cursor on the current model at its current effort', async () => {
    const t = await opened();
    expect(t.lists.map((l) => l.refresh)).toEqual([false, true]);
    expect(t.menu.isOpen).toBe(true);
    expect(t.dump()).toEqual({
      open: true,
      step: 'model',
      homeItem: null,
      detect: 'running',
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
      rows: [],
      selectedRow: null,
      busy: false,
      error: null,
    });
  });

  it('opened directly, Escape closes it rather than going home, and says so', async () => {
    const t = await opened();
    expect(t.lines().at(-1)).toEqual({ role: 'hint', text: '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 關閉' });
    t.press('Escape');
    expect(t.menu.isOpen).toBe(false);
  });

  it('is open, and swallows keys, while no list has come', () => {
    const t = setup();
    t.menu.openModels();
    t.press('ArrowLeft');
    t.press('Enter');
    expect(t.menu.isOpen).toBe(true);
    expect(t.conversations).toEqual([]);
    expect(t.dump()).toMatchObject({ open: true, step: 'model', detect: 'running', models: [], selectedModel: null, selectedController: null, busy: false });
  });

  it('moves the cursor over the models alone, with wrap-around, and Escape closes it', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: 5, selectedModel: 'agy:gemini-pro-orchestrator', selectedEffort: null, selectedController: 'agy:gemini-pro-orchestrator' });
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: 0, selectedModel: 'claude:opus', selectedEffort: 'medium', selectedController: 'claude', selectedClaude: { model: 'opus', effort: 'medium' } });
    t.press('ArrowUp');
    expect(t.dump()).toMatchObject({ selectedIndex: 5 });
    t.press('Escape');
    expect(t.menu.isOpen).toBe(false);
    expect(t.dump()).toMatchObject({ open: false, busy: false, error: null });
  });

  it('lists that arrive after the menu closed are dropped', async () => {
    const t = setup();
    t.menu.openModels();
    t.press('Escape');
    t.lists[0].resolve(DATA);
    t.lists[1].resolve(fresh());
    await flush();
    expect(t.menu.isOpen).toBe(false);
  });

  it('when both lists fail it shows an error and still closes with Escape', async () => {
    const t = setup();
    t.menu.openModels();
    t.lists[0].reject(new Error('ipc down'));
    await flush();
    expect(t.dump()).toMatchObject({ open: true, models: [], detect: 'running', error: null });
    t.lists[1].reject(new Error('ipc down'));
    await flush();
    expect(t.dump()).toMatchObject({ open: true, models: [], detect: 'failed', error: expect.stringContaining('ipc down') });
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

  it('hands every change to its view', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.shown.map((s) => s.kind)).toEqual(['loading', 'ready', 'ready']);
  });
});

describe('ModelSwitchMenu: detecting again on the model step (12/10 第 9 點)', () => {
  const NEW_MODEL: AgyModelEntry = { id: 'gemini-5-flash-high', name: 'Gemini 5 Flash (High)' };
  const withNew = fresh(menuData([...AGY.slice(0, 2), NEW_MODEL, ...AGY.slice(2)]));

  it('shows main\'s last list at once, saying it detects, then the new one in place, saying so', async () => {
    const t = await opened();
    expect(t.lines()).toContainEqual({ role: 'info', text: '專案 demo project · 偵測模型中…' });
    t.lists[1].resolve(withNew);
    await flush();
    expect(t.dump()).toMatchObject({ detect: 'done', selectedModel: 'agy:claude-opus-5-5', selectedEffort: 'high' });
    expect(t.dump()?.models.map((m) => m.key)).toEqual(['claude:opus', 'claude:sonnet', 'claude:haiku', 'claude:fable', 'agy:claude-opus-5-5', 'agy:gemini-5-flash', 'agy:gemini-pro-orchestrator']);
    expect(t.lines()).toContainEqual({ role: 'info', text: '專案 demo project · 已更新' });
    expect(t.lines()).toContainEqual({ role: 'option', text: expect.stringContaining('agy · Gemini 5 Flash'), pick: { row: 5, enter: true } });
  });

  it('keeps the cursor on its row and every row\'s effort; a new row starts on main\'s effort, a row gone is gone', async () => {
    const t = await opened();
    times(t, 'ArrowUp', 3);
    t.press('ArrowRight');
    t.press('ArrowDown');
    t.press('ArrowRight');
    expect(t.dump()).toMatchObject({ selectedModel: 'claude:haiku', selectedEffort: 'high' });
    // Sonnet's row is gone from Claude Code's (as if), and Flash is new.
    const data = { ...withNew, rows: withNew.rows.filter((r) => r.key !== 'claude:sonnet') };
    t.lists[1].resolve(data);
    await flush();
    expect(t.dump()).toMatchObject({ selectedIndex: 1, selectedModel: 'claude:haiku', selectedEffort: 'high', detect: 'done' });
    t.press('ArrowUp');
    expect(t.dump()).toMatchObject({ selectedModel: 'claude:opus', selectedEffort: 'medium' });
    times(t, 'ArrowDown', 4);
    expect(t.dump()).toMatchObject({ selectedModel: 'agy:gemini-5-flash', selectedEffort: 'high' });
  });

  it('a new list during the conversation step keeps the picked effort and the conversations, and shows on Escape (審查 F3)', async () => {
    const t = await opened();
    t.press('ArrowLeft');
    t.press('Enter');
    t.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    // Opus is listed with only High now: the conversation step still opens at the effort picked.
    const onlyHigh = { ...withNew, rows: withNew.rows.map((r) => (r.key === 'agy:claude-opus-5-5' ? { ...r, efforts: r.efforts.filter((e) => e.effort === 'high'), start: 0 } : r)) };
    t.lists[1].resolve(onlyHigh);
    await flush();
    expect(t.dump()).toMatchObject({ step: 'conversation', detect: 'done', selectedController: 'agy:claude-opus-5-5-low' });
    expect(t.dump()?.models).toHaveLength(6);
    t.press('Escape');
    expect(t.dump()).toMatchObject({ step: 'model', detect: 'done', selectedModel: 'agy:claude-opus-5-5', selectedEffort: 'high' });
    expect(t.dump()?.models).toHaveLength(7);
  });

  it('a cursor whose row is gone stays at its place on the list', async () => {
    const t = await opened();
    t.lists[1].resolve(fresh(menuData([AGY[2]])));
    await flush();
    expect(t.dump()).toMatchObject({ selectedIndex: 4, selectedModel: 'agy:gemini-pro-orchestrator', detect: 'done' });
  });

  it('a new list that fails keeps the last one on screen and says so', async () => {
    const t = await opened();
    t.press('ArrowLeft');
    t.lists[1].reject(new Error('agy hung'));
    await flush();
    expect(t.dump()).toMatchObject({ detect: 'failed', selectedEffort: 'low', error: null });
    expect(t.dump()?.models.map((m) => m.key)).toEqual(MODEL_KEYS);
    expect(t.lines()).toContainEqual({ role: 'info', text: '專案 demo project · 偵測失敗，先用上次的清單' });
  });

  it('the new list first: main\'s last one, coming after, is dropped', async () => {
    const t = setup();
    t.menu.openModels();
    t.lists[1].resolve(withNew);
    await flush();
    t.lists[0].resolve(DATA);
    await flush();
    expect(t.dump()).toMatchObject({ detect: 'done' });
    expect(t.dump()?.models).toHaveLength(7);
  });

  it('the new list failing first, main\'s last one still shows, marked failed', async () => {
    const t = setup();
    t.menu.openModels();
    t.lists[1].reject(new Error('agy hung'));
    await flush();
    t.lists[0].resolve(DATA);
    await flush();
    expect(t.dump()).toMatchObject({ detect: 'failed', models: expect.arrayContaining([expect.objectContaining({ key: 'claude:opus' })]), error: null });
  });

  it('says nothing of the detection when the new list carries main\'s own warning', async () => {
    const t = await opened();
    t.lists[1].resolve(fresh({ ...DATA, warning: 'agy models failed; showing the last list', modelsSource: 'cache' }));
    await flush();
    expect(t.lines()).toContainEqual({ role: 'info', text: '專案 demo project' });
    expect(t.lines()).toContainEqual({ role: 'warning', text: 'agy models failed; showing the last list' });
  });

  it('lands on the conversation step too, which keeps its picked model; Escape back shows the new list', async () => {
    const t = await atConversations();
    t.lists[1].resolve(withNew);
    await flush();
    expect(t.dump()).toMatchObject({ step: 'conversation', selectedController: 'agy:claude-opus-5-5-high', detect: 'done' });
    t.press('Escape');
    expect(t.dump()).toMatchObject({ step: 'model', selectedModel: 'agy:claude-opus-5-5' });
    expect(t.dump()?.models).toHaveLength(7);
  });

  it('the conversation step of a model the new list dropped keeps its list: the pick stands, main checks it again', async () => {
    const t = await atConversations();
    t.lists[1].resolve(fresh(menuData([AGY[2]])));
    await flush();
    expect(t.dump()).toMatchObject({ step: 'conversation', selectedController: 'agy:claude-opus-5-5-high', detect: 'done' });
    t.press('Enter');
    expect(t.switches.map((s) => s.controller)).toEqual(['agy:claude-opus-5-5-high']);
  });

  it('every entry detects again: one from home after another asks main twice more, and a late answer to the first is dropped', async () => {
    const t = setup();
    t.menu.open();
    t.press('Enter');
    t.lists[0].resolve(DATA);
    await flush();
    t.press('Escape');
    t.press('Enter');
    expect(t.lists.map((l) => l.refresh)).toEqual([false, true, false, true]);
    t.lists[1].resolve(withNew);
    await flush();
    expect(t.dump()).toMatchObject({ detect: 'running', models: [] });
    t.lists[2].resolve(DATA);
    t.lists[3].resolve(withNew);
    await flush();
    expect(t.dump()).toMatchObject({ detect: 'done' });
    expect(t.dump()?.models).toHaveLength(7);
  });

  it('every open starts each row afresh from main\'s start', async () => {
    const t = await opened();
    t.press('ArrowLeft');
    t.press('Escape');
    t.menu.openModels();
    t.lists[2].resolve(DATA);
    await flush();
    expect(t.dump()).toMatchObject({ selectedModel: 'agy:claude-opus-5-5', selectedEffort: 'high' });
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

  it('←→ does nothing on a model without efforts', async () => {
    const t = await opened();
    t.press('ArrowDown');
    const shown = t.shown.length;
    t.press('ArrowRight');
    t.press('ArrowLeft');
    expect(t.shown).toHaveLength(shown);
    expect(t.dump()).toMatchObject({ selectedModel: 'agy:gemini-pro-orchestrator', selectedEffort: null });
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

describe('ModelSwitchMenu: a left click on a row (12/11 第 3 點)', () => {
  it('on the home step: the cursor goes to the item, then Enter, which hands over to its window or enters the model step', () => {
    const t = setup();
    t.menu.open();
    t.menu.choose(1, true);
    expect(t.menu.isOpen).toBe(false);
    expect(t.accounts).toHaveLength(1);
    t.menu.open();
    t.menu.choose(0, true);
    expect(t.dump()).toMatchObject({ open: true, step: 'model' });
    expect(t.lists.map((l) => l.refresh)).toEqual([false, true]);
  });

  it('on the model step: the model at the effort its row shows, then its conversations; a row out of range does nothing', async () => {
    const t = await opened();
    t.press('ArrowRight');
    t.menu.choose(0, true);
    expect(t.dump()).toMatchObject({ step: 'conversation', selectedModel: 'claude:opus', selectedEffort: 'medium' });
    expect(t.conversations.map((c) => c.controller)).toEqual(['claude']);
    const u = await opened();
    for (const row of [-1, 6, 1.5]) u.menu.choose(row, false);
    expect(u.dump()).toMatchObject({ step: 'model', selectedIndex: 4 });
    u.menu.choose(1, false);
    expect(u.dump()).toMatchObject({ step: 'model', selectedModel: 'claude:sonnet' });
    expect(u.conversations).toEqual([]);
  });

  it('on the conversation step: that conversation opens, and the menu is busy until the reply', async () => {
    const t = await atConversations();
    t.menu.choose(1, true);
    expect(t.switches.map((s) => s.choice)).toEqual([{ kind: 'new' }]);
    expect(t.dump()).toMatchObject({ busy: true, selectedRow: 'new' });
    // Busy: another click moves nothing and starts nothing.
    t.menu.choose(0, true);
    expect(t.switches).toHaveLength(1);
    expect(t.dump()?.selectedRow).toBe('new');
  });

  it('a row out of range never presses Enter on the row the cursor was on (審查第 4 點)', async () => {
    const t = await opened();
    for (const row of [-1, 6, 1.5]) t.menu.choose(row, true);
    expect(t.dump()).toMatchObject({ step: 'model', selectedIndex: 4 });
    expect(t.conversations).toEqual([]);
  });

  it('a double-click picks once: its second click, on the row the next step drew there, does nothing (審查第 1 點)', async () => {
    let clock = 10_000;
    const t = await opened(DATA, () => clock);
    t.menu.choose(1, true);
    expect(t.dump()).toMatchObject({ step: 'conversation', selectedModel: 'claude:sonnet' });
    t.conversations[0].reply.resolve(CLAUDE_ROWS);
    await flush();
    clock += DOUBLE_CLICK_MS - 1;
    t.menu.choose(0, true);
    expect(t.switches).toEqual([]);
    expect(t.dump()?.selectedRow).toBe(`resume:${CLAUDE_ID}`);
    clock += 1;
    t.menu.choose(1, true);
    expect(t.switches.map((s) => s.choice)).toEqual([{ kind: 'new' }]);
  });

  it('while either list loads, a click does nothing', async () => {
    const t = setup();
    t.menu.openModels();
    t.menu.choose(0, true);
    expect(t.dump()).toMatchObject({ step: 'model', detect: 'running', models: [] });
    t.lists[0].resolve(DATA);
    await flush();
    t.press('Enter');
    t.menu.choose(1, true);
    expect(t.conversations).toHaveLength(1);
    expect(t.switches).toEqual([]);
  });
});

describe('menuLines', () => {
  const efforts = DATA.rows.map((r) => r.start);
  const entry = { scan: 1, viaHome: false, detect: 'done' } as const;
  const ready = (over: Partial<Extract<MenuState, { kind: 'ready' }>> = {}): MenuState => ({ kind: 'ready', ...entry, data: DATA, index: 0, efforts, error: null, ...over });
  const step2 = (over: Partial<Extract<MenuState, { kind: 'conversations' }>> = {}): MenuState => ({ kind: 'conversations', ...entry, data: DATA, index: 4, efforts, conv: AGY_ROWS, row: 0, error: null, ...over });
  /** Every name padded to the longest, 「agy · Orchestrator (Carbon)」, so the efforts line up in the monospaced font. */
  const name = (label: string) => label.padEnd('agy · Orchestrator (Carbon)'.length);

  it('shows the folder name and the detection, one row per model with its effort, ◀ ▶ where the cursor\'s can move, the current one marked, and the keys', () => {
    expect(menuLines(ready())).toEqual([
      { role: 'title', text: '切換主控' },
      { role: 'about', text: '選一個模型，開新的終端機接手目前的工作' },
      { role: 'info', text: '專案 demo project · 已更新' },
      { role: 'selected', text: `▶ ${name('Claude Code · Opus')}  ◀ Medium ▶`, pick: { row: 0, enter: true } },
      { role: 'option', text: `  ${name('Claude Code · Sonnet')}    Medium`, pick: { row: 1, enter: true } },
      { role: 'option', text: `  ${name('Claude Code · Haiku')}    Medium`, pick: { row: 2, enter: true } },
      { role: 'option', text: `  ${name('Claude Code · Fable')}    Medium`, pick: { row: 3, enter: true } },
      { role: 'option', text: `  ${name('agy · Claude Opus 5.5')}    High    （目前）`, pick: { row: 4, enter: true } },
      { role: 'option', text: '  agy · Orchestrator (Carbon)', pick: { row: 5, enter: true } },
      { role: 'hint', text: '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 關閉' },
    ]);
    expect(menuLines(ready({ viaHome: true })).at(-1)).toEqual({ role: 'hint', text: '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 返回' });
  });

  it('shows no arrow toward an end the effort has reached', () => {
    const at = (index: number, effort: number) => menuLines(ready({ index, efforts: efforts.map((e, i) => (i === index ? effort : e)) }))[3 + index].text;
    expect(at(0, 0)).toBe(`▶ ${name('Claude Code · Opus')}    Low    ▶`);
    expect(at(0, 4)).toBe(`▶ ${name('Claude Code · Opus')}  ◀ Max`);
    expect(at(4, 1)).toBe(`▶ ${name('agy · Claude Opus 5.5')}  ◀ High    （目前）`);
    expect(at(5, 0)).toBe('▶ agy · Orchestrator (Carbon)');
  });

  it('says what the menu is for under the title on every model and conversation state', () => {
    const states: MenuState[] = [
      ready(),
      step2(),
      { kind: 'loading', scan: 1, viaHome: true, failed: null },
      { kind: 'failed', scan: 1, viaHome: false, error: 'x' },
      { kind: 'busy', ...entry, data: DATA, index: 4, efforts, conv: AGY_ROWS, row: 1 },
    ];
    for (const state of states) expect(menuLines(state).slice(0, 2)).toEqual([{ role: 'title', text: '切換主控' }, { role: 'about', text: '選一個模型，開新的終端機接手目前的工作' }]);
  });

  it('says when no project is bound, and shows the warning and the error as plain text', () => {
    const lines = menuLines(ready({ detect: 'running', data: { ...DATA, projectName: null, warning: 'agy models unavailable' }, error: '<b>no</b>' }));
    expect(lines).toContainEqual({ role: 'info', text: '未綁定專案 · 偵測模型中…' });
    expect(lines).toContainEqual({ role: 'warning', text: 'agy models unavailable' });
    expect(lines).toContainEqual({ role: 'error', text: '<b>no</b>' });
  });

  it('the conversation step names the picked model and effort, lists the rows with the cursor, and its keys', () => {
    expect(menuLines(step2())).toEqual([
      { role: 'title', text: '切換主控' },
      { role: 'about', text: '選一個模型，開新的終端機接手目前的工作' },
      { role: 'info', text: '專案 demo project · 已更新' },
      { role: 'info', text: 'agy · Claude Opus 5.5 · High · 選擇對話' },
      { role: 'selected', text: '▶ 測試失敗的那三個先修好（12/04 08:15）', pick: { row: 0, enter: true } },
      { role: 'option', text: '  開新對話（讀 STATE.md）', pick: { row: 1, enter: true } },
      { role: 'hint', text: '↑↓ 選擇 · Enter 開啟 · Esc 返回' },
    ]);
    // While the switch runs, no row takes a click.
    expect(menuLines({ kind: 'busy', ...entry, data: DATA, index: 4, efforts, conv: AGY_ROWS, row: 1 }).some((l) => l.pick !== undefined)).toBe(false);
    expect(menuLines(step2({ index: 2, efforts: [1, 1, 3, 1, 1, 0], conv: CLAUDE_ROWS }))[3]).toEqual({ role: 'info', text: 'Claude Code · Haiku · XHigh · 選擇對話' });
    expect(menuLines(step2({ index: 5 }))[3]).toEqual({ role: 'info', text: 'agy · Orchestrator (Carbon) · 選擇對話' });
    const lines = menuLines(step2({ conv: { ...AGY_ROWS, warning: '讀不到 agy 的對話清單，只能開新對話' }, error: 'could not open the terminal' }));
    expect(lines).toContainEqual({ role: 'warning', text: '讀不到 agy 的對話清單，只能開新對話' });
    expect(lines).toContainEqual({ role: 'error', text: 'could not open the terminal' });
  });

  it('says what it waits for while loading either list and while switching', () => {
    expect(menuLines({ kind: 'loading', scan: 1, viaHome: false, failed: null })).toContainEqual({ role: 'info', text: '偵測模型中…' });
    expect(menuLines({ kind: 'loading-conversations', ...entry, data: DATA, index: 4, efforts, request: 1 })).toContainEqual({ role: 'info', text: '讀取對話清單…' });
    expect(menuLines({ kind: 'busy', ...entry, data: DATA, index: 4, efforts, conv: AGY_ROWS, row: 1 })).toContainEqual({ role: 'hint', text: '切換中…' });
  });

  it('a failed model step says Esc goes back home, or closes when opened directly', () => {
    expect(menuLines({ kind: 'failed', scan: 1, viaHome: true, error: 'x' }).at(-1)).toEqual({ role: 'hint', text: 'Esc 返回' });
    expect(menuLines({ kind: 'failed', scan: 1, viaHome: false, error: 'x' }).at(-1)).toEqual({ role: 'hint', text: 'Esc 關閉' });
  });

  it('draws nothing when closed', () => {
    expect(menuLines({ kind: 'closed' })).toEqual([]);
  });

  it('the rows of the real agy list are the plan\'s twelve, in order', () => {
    expect(DATA.rows.map((r) => r.key)).toEqual(MODEL_KEYS);
  });
});

describe('the model step scrolls when its rows do not fit (12/9 第 2 點 review)', () => {
  /** Ten agy groups and an Orchestrator: with Claude Code's four, 15 rows, four more than fit. */
  const MANY: AgyModelEntry[] = [
    ...['claude-opus-5-5', 'claude-sonnet-5-5', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-5-neon', 'gemini-5-carbon', 'gemini-5-flash', 'gemini-5-argon', 'gemini-5-xenon'].map((base) => ({ id: `${base}-high`, name: `${base} (High)` })),
    { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  ];
  const data = menuData(MANY);
  const count = data.rows.length;
  const at = (index: number): MenuState => ({ kind: 'ready', scan: 1, viaHome: true, detect: 'running', data, index, efforts: data.rows.map((r) => r.start), error: null });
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
    expect(shown(count - 1).at(-1)).toBe('▶ agy · Orchestrator (Carbon)');
  });

  it('a click on 「還有」 moves the cursor to the nearest row out of sight, which scrolls it in, and enters nothing (12/11 第 3 點)', () => {
    const lines = (index: number) => menuLines(at(index)).filter((l) => /還有/.test(l.text));
    expect(lines(0)).toEqual([{ role: 'info', text: '▼ 下面還有 4 個', pick: { row: MENU_VISIBLE_ROWS, enter: false } }]);
    expect(lines(count - 1)).toEqual([{ role: 'info', text: '▲ 上面還有 4 個', pick: { row: 3, enter: false } }]);
  });

  it('a list that fits shows no 還有 line', () => {
    expect(menuLines({ kind: 'ready', scan: 1, viaHome: true, detect: 'done', data: DATA, index: 0, efforts: DATA.rows.map((r) => r.start), error: null }).some((l) => /還有/.test(l.text))).toBe(false);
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
    t.menu.openModels();
    t.lists[2].resolve(out);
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

  it("lines its effort up with every other row's: wide text only after the effort (12/10 第 5 點)", () => {
    for (const login of ['logged_in', 'logged_out'] as const) {
      const data = withCodex(login);
      const lines = menuLines({ kind: 'ready', scan: 1, viaHome: false, detect: 'done', data, index: 0, efforts: data.rows.map((r) => r.start), error: null });
      const modelLines = lines.slice(3, 3 + data.rows.length).map((l) => l.text).filter((t) => /Low|Medium|High|XHigh|Max/.test(t));
      // Every model row's text before its effort is half-width, so a column in characters is a column on screen.
      for (const text of modelLines) expect(text.slice(0, text.search(/(Low|Medium|High|XHigh|Max)/)), text).toMatch(/^[\x20-\x7e·◀▶]*$/);
      const columns = new Set(modelLines.map((t) => t.search(/(Low|Medium|High|XHigh|Max)/)));
      expect(columns.size).toBe(1);
      const codex = modelLines.find((t) => t.includes('ChatGPT · Codex'))!;
      expect(codex).toMatch(login === 'logged_out' ? /Medium +（預設模型）（未登入）$/ : /Medium +（預設模型）$/);
    }
  });

  it('a new list with Codex logged in takes away the 「未登入」 shown on Enter (審查 F3)', async () => {
    const t = await opened(withCodex('logged_out'));
    t.press('ArrowUp');
    t.press('Enter');
    expect(t.dump()).toMatchObject({ error: CODEX_LOGIN_FIRST });
    t.lists[1].resolve(fresh(withCodex('logged_in')));
    await flush();
    expect(t.dump()).toMatchObject({ selectedModel: 'codex', error: null, detect: 'done' });
  });

  it('a logged-out Codex row says so, and Enter shows how to log in instead of asking for conversations', async () => {
    const t = await opened(withCodex('logged_out'));
    t.press('ArrowUp');
    expect(t.lines().find((l) => l.role === 'selected')!.text).toContain('（未登入）');
    t.press('Enter');
    expect(t.conversations).toEqual([]);
    expect(t.dump()).toMatchObject({ open: true, step: 'model', error: CODEX_LOGIN_FIRST });
  });

  it('a logged-out Codex that the new list finds logged in takes Enter, at the effort picked meanwhile (12/10 第 9 點)', async () => {
    const t = await opened(withCodex('logged_out'));
    t.press('ArrowUp');
    t.press('ArrowRight');
    expect(t.dump()).toMatchObject({ selectedModel: 'codex', selectedEffort: 'high' });
    t.lists[1].resolve(fresh(withCodex('logged_in')));
    await flush();
    expect(t.dump()).toMatchObject({ selectedModel: 'codex', selectedEffort: 'high' });
    expect(t.lines().find((l) => l.role === 'selected')!.text).not.toContain('（未登入）');
    t.press('Enter');
    expect(t.conversations.map((c) => c.controller)).toEqual(['codex']);
  });
});

describe('a click outside the menu (12/10 第 8 點)', () => {
  it('closes it from any step, the conversation step included, as Escape pressed until it closes', async () => {
    const home = setup();
    home.menu.open();
    expect(dismiss(home.menu)).toBe(true);
    const t = setup();
    t.menu.open();
    t.press('Enter');
    t.lists[0].resolve(DATA);
    await flush();
    t.press('Enter');
    t.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    expect(dismiss(t.menu)).toBe(true);
    expect(t.menu.isOpen).toBe(false);
    expect(t.switches).toEqual([]);
  });

  it('leaves it open while a switch is under way', async () => {
    const t = await atConversations();
    t.press('Enter');
    expect(dismiss(t.menu)).toBe(false);
    expect(t.dump()).toMatchObject({ open: true, busy: true });
    t.switches[0].reply.resolve({ ok: false, error: 'could not open the terminal' });
    await flush();
    expect(dismiss(t.menu)).toBe(true);
  });
});
