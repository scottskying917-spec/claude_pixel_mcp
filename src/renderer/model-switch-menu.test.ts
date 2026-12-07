import { describe, expect, it } from 'vitest';
import type { ControllerId, ModelSwitchMenuData, ModelSwitchResult } from '../shared/types.ts';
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

/** A menu over a fake IPC that records every switch it is asked for. */
function setup() {
  const lists: ReturnType<typeof deferred<ModelSwitchMenuData>>[] = [];
  const switches: { controller: ControllerId; reply: ReturnType<typeof deferred<ModelSwitchResult>> }[] = [];
  const api: MenuApi = {
    listModelOptions: () => {
      const d = deferred<ModelSwitchMenuData>();
      lists.push(d);
      return d.promise;
    },
    switchController: (controller) => {
      const reply = deferred<ModelSwitchResult>();
      switches.push({ controller, reply });
      return reply.promise;
    },
  };
  const shown: MenuState[] = [];
  const menu = new ModelSwitchMenu(api, (state) => shown.push(state));
  const press = (k: string, extra?: Partial<KeyInput>) => menu.handleKey(key(k, extra));
  const dump = () => menu.dump();
  return { menu, lists, switches, shown, press, dump };
}

/** Opens the menu and lets the list arrive. */
async function opened(data = DATA) {
  const t = setup();
  t.menu.open();
  t.lists[0].resolve(data);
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
  it('maps arrows to the cursor, even held, and Enter, Space, Escape and M to their actions', () => {
    expect(menuKeyAction(key('ArrowUp'))).toBe('up');
    expect(menuKeyAction(key('ArrowDown', { repeat: true }))).toBe('down');
    expect(menuKeyAction(key('Enter'))).toBe('confirm');
    expect(menuKeyAction(key(' '))).toBe('confirm');
    expect(menuKeyAction(key('Escape'))).toBe('close');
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

describe('ModelSwitchMenu', () => {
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
      selectedIndex: 2,
      selectedController: 'agy:claude-opus-5-5-high',
      options: ['claude', 'agy:claude-opus-5-5-low', 'agy:claude-opus-5-5-high'],
      busy: false,
      error: null,
    });
    t.press('Escape');
    t.menu.open();
    expect(t.lists).toHaveLength(2);
  });

  it('is open, and swallows keys, while the list loads', () => {
    const t = setup();
    t.menu.open();
    expect(t.menu.isOpen).toBe(true);
    expect(t.dump()).toMatchObject({ open: true, options: [], selectedController: null, busy: false });
  });

  it('moves the cursor with wrap-around, and Escape closes it', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.dump()?.selectedIndex).toBe(0);
    t.press('ArrowUp');
    t.press('ArrowUp');
    expect(t.dump()).toMatchObject({ selectedIndex: 1, selectedController: 'agy:claude-opus-5-5-low' });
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
    expect(t.switches).toHaveLength(0);
    t.press('Escape');
    expect(t.menu.isOpen).toBe(false);
  });

  it('Enter switches to the selected row, is busy until the reply, and closes on success', async () => {
    const t = await opened();
    t.press('ArrowUp');
    t.press('ArrowUp');
    t.press('Enter');
    expect(t.switches.map((s) => s.controller)).toEqual(['claude']);
    expect(t.dump()).toMatchObject({ open: true, busy: true });
    t.switches[0].reply.resolve({ ok: true, controller: 'claude' });
    await flush();
    expect(t.menu.isOpen).toBe(false);
  });

  it('while busy, Enter, Space, Escape and arrows do nothing', async () => {
    const t = await opened();
    t.press(' ');
    const busy = t.dump();
    for (const k of ['Enter', ' ', 'Escape', 'ArrowDown', 'ArrowUp', 'm']) t.press(k);
    expect(t.switches).toHaveLength(1);
    expect(t.dump()).toEqual(busy);
  });

  it('a refused switch keeps the menu open with the error, and the next try clears it', async () => {
    const t = await opened();
    t.press('Enter');
    t.switches[0].reply.resolve({ ok: false, error: 'could not open the terminal' });
    await flush();
    expect(t.dump()).toMatchObject({ open: true, busy: false, error: 'could not open the terminal', selectedIndex: 2 });
    t.press('Enter');
    expect(t.dump()).toMatchObject({ busy: true, error: null });
  });

  it('a switch call that throws is an error, not a stuck busy menu', async () => {
    const t = await opened();
    t.press('Enter');
    t.switches[0].reply.reject(new Error('ipc down'));
    await flush();
    expect(t.dump()).toMatchObject({ open: true, busy: false, error: expect.any(String) });
  });

  it('with only Claude Code listed, the menu still switches', async () => {
    const t = await opened({ ...DATA, controller: 'claude', options: [DATA.options[0]], modelsSource: 'unavailable', warning: 'agy models unavailable' });
    t.press('ArrowDown');
    t.press('Enter');
    expect(t.switches.map((s) => s.controller)).toEqual(['claude']);
  });

  it('hands every change to its view', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.shown.map((s) => s.kind)).toEqual(['loading', 'ready', 'ready']);
  });
});

describe('menuLines', () => {
  const ready = (over: Partial<Extract<MenuState, { kind: 'ready' }>> = {}): MenuState => ({ kind: 'ready', data: DATA, index: 0, error: null, ...over });

  it('shows the folder name, every option with the cursor and the current one marked, and the keys', () => {
    expect(menuLines(ready())).toEqual([
      { role: 'title', text: '切換主控' },
      { role: 'info', text: '專案 demo project' },
      { role: 'selected', text: '▶ Claude Code (claude)' },
      { role: 'option', text: '  agy · Claude Opus 5.5 (Low)' },
      { role: 'option', text: '  agy · Claude Opus 5.5 (High)（目前）' },
      { role: 'hint', text: '↑↓ 選擇 · Enter 切換 · Esc 關閉' },
    ]);
  });

  it('says when no project is bound, and shows the warning and the error as plain text', () => {
    const lines = menuLines(ready({ data: { ...DATA, projectName: null, warning: 'agy models unavailable' }, error: '<b>no</b>' }));
    expect(lines).toContainEqual({ role: 'info', text: '未綁定專案' });
    expect(lines).toContainEqual({ role: 'warning', text: 'agy models unavailable' });
    expect(lines).toContainEqual({ role: 'error', text: '<b>no</b>' });
  });

  it('says what it waits for while loading and while switching', () => {
    expect(menuLines({ kind: 'loading', request: 1 })).toContainEqual({ role: 'info', text: '讀取模型清單…' });
    expect(menuLines({ kind: 'busy', data: DATA, index: 2 })).toContainEqual({ role: 'hint', text: '切換中…' });
  });

  it('draws nothing when closed', () => {
    expect(menuLines({ kind: 'closed' })).toEqual([]);
  });
});

describe('the cursor when main prefers agy Opus (M5)', () => {
  const out: ModelSwitchMenuData = { ...DATA, controller: 'claude', preferAgyOpus: true };

  it('starts on agy Opus, the High one first, and switches only on Enter', async () => {
    const t = await opened(out);
    expect(t.dump()).toMatchObject({ open: true, selectedController: 'agy:claude-opus-5-5-high' });
    expect(t.switches).toEqual([]);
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
