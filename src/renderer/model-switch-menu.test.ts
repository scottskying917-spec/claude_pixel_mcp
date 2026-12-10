import { describe, expect, it } from 'vitest';
import type { ControllerId, ConversationMenuData, ModelSwitchMenuData, ModelSwitchResult, SwitchLaunchChoice } from '../shared/types.ts';
import { ModelSwitchMenu, menuKeyAction, menuLines, opensMenu, type KeyInput, type MenuApi, type MenuState } from './model-switch-menu.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });

const DATA: ModelSwitchMenuData = {
  controller: 'agy:claude-opus-5-5-high',
  options: [
    { controller: 'claude', label: 'Claude Code (claude)' },
    { controller: 'agy:claude-opus-5-5-low', label: 'agy · Claude Opus 5.5 (Low)' },
    { controller: 'agy:claude-opus-5-5-high', label: 'agy · Claude Opus 5.5 (High)' },
  ],
  projectName: 'demo project',
  modelsSource: 'fixture',
  warning: null,
  preferAgyOpus: false,
};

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
  const switches: { controller: ControllerId; choice: SwitchLaunchChoice | undefined; reply: ReturnType<typeof deferred<ModelSwitchResult>> }[] = [];
  const api: MenuApi = {
    listModelOptions: () => {
      const d = deferred<ModelSwitchMenuData>();
      lists.push(d);
      return d.promise;
    },
    listConversations: (controller) => {
      const reply = deferred<ConversationMenuData>();
      conversations.push({ controller, reply });
      return reply.promise;
    },
    switchController: (controller, choice) => {
      const reply = deferred<ModelSwitchResult>();
      switches.push({ controller, choice, reply });
      return reply.promise;
    },
  };
  const shown: MenuState[] = [];
  const helps: number[] = [];
  const menu = new ModelSwitchMenu(api, (state) => shown.push(state), () => helps.push(shown.length));
  const press = (k: string, extra?: Partial<KeyInput>) => menu.handleKey(key(k, extra));
  const dump = () => menu.dump();
  return { menu, lists, conversations, switches, shown, helps, press, dump };
}

/** Opens the menu and lets the list arrive. */
async function opened(data = DATA) {
  const t = setup();
  t.menu.open();
  t.lists[0].resolve(data);
  await flush();
  return t;
}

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
  it('maps arrows to the cursor, even held, Enter and Space to confirm, Escape to back and M to close (12/8)', () => {
    expect(menuKeyAction(key('ArrowUp'))).toBe('up');
    expect(menuKeyAction(key('ArrowDown', { repeat: true }))).toBe('down');
    expect(menuKeyAction(key('Enter'))).toBe('confirm');
    expect(menuKeyAction(key(' '))).toBe('confirm');
    expect(menuKeyAction(key('Escape'))).toBe('back');
    expect(menuKeyAction(key('m'))).toBe('close');
    expect(menuKeyAction(key('Process', { code: 'KeyM' }))).toBe('close');
  });

  it('ignores a held Enter, Escape or M, any modifier, and keys the menu does not use', () => {
    for (const k of ['Enter', 'Escape', 'm']) expect(menuKeyAction(key(k, { repeat: true }))).toBeNull();
    expect(menuKeyAction(key('ArrowDown', { ctrlKey: true }))).toBeNull();
    expect(menuKeyAction(key('Enter', { altKey: true }))).toBeNull();
    for (const k of ['ArrowLeft', 'ArrowRight', 'a', 'Tab']) expect(menuKeyAction(key(k))).toBeNull();
  });
});

describe('ModelSwitchMenu: the model step', () => {
  it('is closed and reports no menu until it is first opened', () => {
    const { menu, dump } = setup();
    expect(menu.isOpen).toBe(false);
    expect(dump()).toBeNull();
  });

  it('asks for the list on every open and starts the cursor on the current controller', async () => {
    const t = await opened();
    expect(t.menu.isOpen).toBe(true);
    expect(t.dump()).toEqual({
      open: true,
      step: 'model',
      selectedIndex: 2,
      selectedController: 'agy:claude-opus-5-5-high',
      options: ['claude', 'agy:claude-opus-5-5-low', 'agy:claude-opus-5-5-high'],
      rows: [],
      selectedRow: null,
      busy: false,
      error: null,
      helpSelected: false,
    });
    t.press('Escape');
    t.menu.open();
    expect(t.lists).toHaveLength(2);
  });

  it('is open, and swallows keys, while the list loads', () => {
    const t = setup();
    t.menu.open();
    expect(t.menu.isOpen).toBe(true);
    expect(t.dump()).toMatchObject({ open: true, step: 'model', options: [], selectedController: null, busy: false });
  });

  it('moves the cursor with wrap-around, through 「使用說明」 below the models, and Escape closes it', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: 3, selectedController: null, helpSelected: true });
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: 0, selectedController: 'claude', helpSelected: false });
    t.press('ArrowUp');
    t.press('ArrowUp');
    t.press('ArrowUp');
    expect(t.dump()).toMatchObject({ selectedIndex: 1, selectedController: 'agy:claude-opus-5-5-low', helpSelected: false });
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
    expect(t.dump()).toMatchObject({ open: true, options: [], error: expect.any(String) });
    t.press('Enter');
    expect(t.conversations).toHaveLength(0);
    t.press('Escape');
    expect(t.menu.isOpen).toBe(false);
  });

  it('Enter asks for the selected model conversations and switches nothing yet', async () => {
    const t = await opened();
    t.press('ArrowUp');
    t.press('ArrowUp');
    t.press('Enter');
    expect(t.conversations.map((c) => c.controller)).toEqual(['claude']);
    expect(t.switches).toEqual([]);
    expect(t.dump()).toMatchObject({ open: true, step: 'conversation', selectedController: 'claude', rows: [], selectedRow: null, busy: false });
  });

  it('Enter on 「使用說明」 closes the menu, then hands over to the manual once; it lists no conversation', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.helps).toEqual([]);
    t.press('Enter');
    expect(t.menu.isOpen).toBe(false);
    // Handed over after the closed menu was shown, so the cabinet opens with no other window open.
    expect(t.helps).toEqual([t.shown.length]);
    expect(t.shown.at(-1)).toEqual({ kind: 'closed' });
    expect(t.conversations).toEqual([]);
    expect(t.switches).toEqual([]);
    expect(t.dump()).toMatchObject({ open: false, helpSelected: false });
  });

  it('only Enter on 「使用說明」 hands over: not Escape or M on it, nor Enter on a model', async () => {
    const t = await opened();
    t.press('Enter');
    t.press('Escape');
    t.press('ArrowDown');
    t.press('Escape');
    t.menu.open();
    t.lists[1].resolve(DATA);
    await flush();
    t.press('ArrowDown');
    t.press('m');
    expect(t.menu.isOpen).toBe(false);
    expect(t.helps).toEqual([]);
  });

  it('hands every change to its view', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.shown.map((s) => s.kind)).toEqual(['loading', 'ready', 'ready']);
  });
});

describe('ModelSwitchMenu: the conversation step (12/8)', () => {
  it('starts on the first row, moves with wrap-around, and reports the rows by key', async () => {
    const t = await atConversations();
    expect(t.dump()).toMatchObject({ step: 'conversation', selectedIndex: 2, selectedController: 'agy:claude-opus-5-5-high', rows: [`resume:${ID}`, 'new'], selectedRow: `resume:${ID}` });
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
    expect(t.switches.map((s) => [s.controller, s.choice])).toEqual([['agy:claude-opus-5-5-high', { kind: 'resume', id: ID }]]);
    expect(t.dump()).toMatchObject({ open: true, busy: true });
    t.switches[0].reply.resolve({ ok: true, controller: 'agy:claude-opus-5-5-high' });
    await flush();
    expect(t.menu.isOpen).toBe(false);
  });

  it('Claude Code resumes, starts or picks by its row; up from the first row wraps to its picker', async () => {
    const t = await opened();
    t.press('ArrowUp');
    t.press('ArrowUp');
    t.press('Enter');
    t.conversations[0].reply.resolve(CLAUDE_ROWS);
    await flush();
    t.press('ArrowUp');
    t.press('Enter');
    expect(t.switches.map((s) => [s.controller, s.choice])).toEqual([['claude', { kind: 'resume-picker' }]]);
  });

  it('Escape goes back to the models with the cursor where it was; M closes the whole menu', async () => {
    const t = await atConversations();
    t.press('Escape');
    expect(t.dump()).toMatchObject({ open: true, step: 'model', selectedIndex: 2, rows: [], selectedRow: null });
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
    expect(t.dump()).toMatchObject({ step: 'model', selectedIndex: 2 });
    t.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    expect(t.dump()).toMatchObject({ step: 'model', rows: [] });
  });

  it('a late reply for a model left behind is dropped even after a new pick', async () => {
    const t = await opened();
    t.press('Enter');
    t.press('Escape');
    t.press('ArrowUp');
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
    expect(t.dump()).toMatchObject({ step: 'model', selectedIndex: 2, error: expect.stringContaining('not a model in the menu') });
    t.press('Enter');
    expect(t.dump()).toMatchObject({ step: 'conversation', error: null });
  });

  it('while busy, Enter, Space, Escape, M and arrows do nothing', async () => {
    const t = await atConversations();
    t.press(' ');
    const busy = t.dump();
    for (const k of ['Enter', ' ', 'Escape', 'ArrowDown', 'ArrowUp', 'm']) t.press(k);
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
    const t = await atConversations(CLAUDE_ROWS, { ...DATA, controller: 'claude', options: [DATA.options[0]], modelsSource: 'unavailable', warning: 'agy models unavailable' });
    t.press('Enter');
    expect(t.switches.map((s) => [s.controller, s.choice])).toEqual([['claude', { kind: 'resume', id: CLAUDE_ID }]]);
  });
});

describe('menuLines', () => {
  const ready = (over: Partial<Extract<MenuState, { kind: 'ready' }>> = {}): MenuState => ({ kind: 'ready', data: DATA, index: 0, error: null, ...over });
  const step2 = (over: Partial<Extract<MenuState, { kind: 'conversations' }>> = {}): MenuState => ({ kind: 'conversations', data: DATA, index: 2, conv: AGY_ROWS, row: 0, error: null, ...over });

  it('shows the folder name, every option with the cursor and the current one marked, and the keys', () => {
    expect(menuLines(ready())).toEqual([
      { role: 'title', text: '切換主控' },
      { role: 'about', text: '選一個模型，開新的終端機接手目前的工作' },
      { role: 'info', text: '專案 demo project' },
      { role: 'selected', text: '▶ Claude Code (claude)' },
      { role: 'option', text: '  agy · Claude Opus 5.5 (Low)' },
      { role: 'option', text: '  agy · Claude Opus 5.5 (High)（目前）' },
      { role: 'option', text: '  使用說明' },
      { role: 'hint', text: '↑↓ 選擇 · Enter 下一步 · Esc 關閉' },
    ]);
  });

  it('marks 「使用說明」 under the cursor and says Enter opens it', () => {
    const lines = menuLines(ready({ index: DATA.options.length }));
    expect(lines.slice(-2)).toEqual([
      { role: 'selected', text: '▶ 使用說明' },
      { role: 'hint', text: '↑↓ 選擇 · Enter 打開使用說明 · Esc 關閉' },
    ]);
    expect(lines.filter((l) => l.role === 'selected')).toHaveLength(1);
  });

  it('says what the menu is for under the title in every state', () => {
    const states: MenuState[] = [ready(), step2(), { kind: 'loading', request: 1 }, { kind: 'failed', error: 'x' }, { kind: 'busy', data: DATA, index: 2, conv: AGY_ROWS, row: 1 }];
    for (const state of states) expect(menuLines(state).slice(0, 2)).toEqual([{ role: 'title', text: '切換主控' }, { role: 'about', text: '選一個模型，開新的終端機接手目前的工作' }]);
  });

  it('says when no project is bound, and shows the warning and the error as plain text', () => {
    const lines = menuLines(ready({ data: { ...DATA, projectName: null, warning: 'agy models unavailable' }, error: '<b>no</b>' }));
    expect(lines).toContainEqual({ role: 'info', text: '未綁定專案' });
    expect(lines).toContainEqual({ role: 'warning', text: 'agy models unavailable' });
    expect(lines).toContainEqual({ role: 'error', text: '<b>no</b>' });
  });

  it('the conversation step names the picked model, lists the rows with the cursor, and its keys', () => {
    expect(menuLines(step2())).toEqual([
      { role: 'title', text: '切換主控' },
      { role: 'about', text: '選一個模型，開新的終端機接手目前的工作' },
      { role: 'info', text: '專案 demo project' },
      { role: 'info', text: 'agy · Claude Opus 5.5 (High) · 選擇對話' },
      { role: 'selected', text: '▶ 測試失敗的那三個先修好（12/04 08:15）' },
      { role: 'option', text: '  開新對話（讀 STATE.md）' },
      { role: 'hint', text: '↑↓ 選擇 · Enter 開啟 · Esc 返回' },
    ]);
    const lines = menuLines(step2({ conv: { ...AGY_ROWS, warning: '讀不到 agy 的對話清單，只能開新對話' }, error: 'could not open the terminal' }));
    expect(lines).toContainEqual({ role: 'warning', text: '讀不到 agy 的對話清單，只能開新對話' });
    expect(lines).toContainEqual({ role: 'error', text: 'could not open the terminal' });
  });

  it('says what it waits for while loading either list and while switching', () => {
    expect(menuLines({ kind: 'loading', request: 1 })).toContainEqual({ role: 'info', text: '讀取模型清單…' });
    expect(menuLines({ kind: 'loading-conversations', data: DATA, index: 2, request: 1 })).toContainEqual({ role: 'info', text: '讀取對話清單…' });
    expect(menuLines({ kind: 'busy', data: DATA, index: 2, conv: AGY_ROWS, row: 1 })).toContainEqual({ role: 'hint', text: '切換中…' });
  });

  it('draws nothing when closed', () => {
    expect(menuLines({ kind: 'closed' })).toEqual([]);
  });
});

describe('the cursor when main prefers agy Opus (M5)', () => {
  const out: ModelSwitchMenuData = { ...DATA, controller: 'claude', preferAgyOpus: true };

  it('starts on agy Opus, the High one first, and switches only after its conversation is picked', async () => {
    const t = await opened(out);
    expect(t.dump()).toMatchObject({ open: true, selectedController: 'agy:claude-opus-5-5-high' });
    t.press('Enter');
    expect(t.conversations.map((c) => c.controller)).toEqual(['agy:claude-opus-5-5-high']);
    expect(t.switches).toEqual([]);
    t.conversations[0].reply.resolve(AGY_ROWS);
    await flush();
    t.press('Enter');
    expect(t.switches.map((s) => s.controller)).toEqual(['agy:claude-opus-5-5-high']);
  });

  it('takes the first agy Opus when there is no High one', async () => {
    expect((await opened({ ...out, options: DATA.options.slice(0, 2) })).dump()).toMatchObject({ selectedController: 'agy:claude-opus-5-5-low' });
  });

  it('stays on the current controller with no agy Opus to offer, or when main does not prefer it', async () => {
    expect((await opened({ ...out, options: [DATA.options[0]] })).dump()).toMatchObject({ selectedController: 'claude' });
    expect((await opened({ ...out, preferAgyOpus: false })).dump()).toMatchObject({ selectedController: 'claude' });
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
