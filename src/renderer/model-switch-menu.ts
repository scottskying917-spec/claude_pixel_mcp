/**
 * The model switch menu: which keys open and drive it, its states, and a thin DOM view. The menu never takes
 * focus or the mouse, so the scene's single keydown handler feeds it every key while it is open.
 * All text goes in with `textContent`: labels, warnings and errors come from the main process.
 * Two steps since 12/8: Enter on a model asks for its conversations; Enter on one of those opens the terminal.
 * Below the models, 「使用說明」 (12/9 第 5 點) closes the menu and hands over to the manual.
 */
import type { ControllerId, ConversationMenuData, ModelMenuDump, ModelSwitchMenuData, ModelSwitchResult, SwitchLaunchChoice } from '../shared/types.ts';

export type KeyInput = Pick<KeyboardEvent, 'key' | 'code' | 'repeat' | 'ctrlKey' | 'altKey' | 'metaKey'>;
export type MenuAction = 'up' | 'down' | 'confirm' | 'back' | 'close';
export type MenuApi = Pick<Window['pixelApi'], 'listModelOptions' | 'listConversations' | 'switchController'>;

/** The menu's own words, besides what main sends. */
export const MENU_TEXT = {
  title: '切換主控',
  about: '選一個模型，開新的終端機接手目前的工作',
  help: '使用說明',
  modelHint: '↑↓ 選擇 · Enter 下一步 · Esc 關閉',
  helpHint: '↑↓ 選擇 · Enter 打開使用說明 · Esc 關閉',
} as const;

/**
 * `loading` and `loading-conversations` wait for the list asked for by request number `request`, so a late reply
 * to a closed menu, or to a model step left with Escape, is dropped. `ready` is the model step, `conversations` the
 * conversation step (row `row`); both keep the model step's `index` for Escape. On the model step `index` runs one past
 * the models, to the 「使用說明」 row. `busy` waits for a switch and
 * ignores every key, so the reply always finds it.
 */
export type MenuState =
  | { kind: 'closed' }
  | { kind: 'loading'; request: number }
  | { kind: 'failed'; error: string }
  | { kind: 'ready'; data: ModelSwitchMenuData; index: number; error: string | null }
  | { kind: 'loading-conversations'; data: ModelSwitchMenuData; index: number; request: number }
  | { kind: 'conversations'; data: ModelSwitchMenuData; index: number; conv: ConversationMenuData; row: number; error: string | null }
  | { kind: 'busy'; data: ModelSwitchMenuData; index: number; conv: ConversationMenuData; row: number };

// `code` catches the key with a Chinese IME on, where `key` reads `Process`.
const isHotkey = (e: KeyInput) => e.key === 'm' || e.key === 'M' || e.code === 'KeyM';
export const isConfirm = (e: KeyInput) => e.key === 'Enter' || e.key === ' ' || e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter';
// Ctrl/Alt/Win combinations belong to the OS.
export const hasModifier = (e: KeyInput) => e.ctrlKey || e.altKey || e.metaKey;

/** With the menu closed: `M` opens it anywhere, Enter or Space only when `atTerminal` (next to it, standing still). */
export function opensMenu(e: KeyInput, atTerminal: boolean): boolean {
  if (e.repeat || hasModifier(e)) return false;
  return isHotkey(e) || (atTerminal && isConfirm(e));
}

/** With the menu open: arrows move the cursor, held or not; the other actions take one press each. Escape steps back, M closes. */
export function menuKeyAction(e: KeyInput): MenuAction | null {
  if (hasModifier(e)) return null;
  if (e.key === 'ArrowUp') return 'up';
  if (e.key === 'ArrowDown') return 'down';
  if (e.repeat) return null;
  if (isConfirm(e)) return 'confirm';
  if (e.key === 'Escape') return 'back';
  if (isHotkey(e)) return 'close';
  return null;
}

type MenuEvent =
  | { type: 'open'; request: number }
  | { type: 'loaded'; request: number; data: ModelSwitchMenuData }
  | { type: 'load-failed'; request: number; error: string }
  | { type: 'conversations-loaded'; request: number; conv: ConversationMenuData }
  | { type: 'conversations-failed'; request: number; error: string }
  | { type: 'key'; action: MenuAction; request: number }
  | { type: 'switched'; result: ModelSwitchResult };

function reduce(state: MenuState, event: MenuEvent): MenuState {
  switch (event.type) {
    case 'open':
      return state.kind === 'closed' ? { kind: 'loading', request: event.request } : state;
    case 'loaded':
      if (state.kind !== 'loading' || state.request !== event.request) return state;
      return { kind: 'ready', data: event.data, index: startIndex(event.data), error: null };
    case 'load-failed':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'failed', error: event.error } : state;
    case 'conversations-loaded':
      if (state.kind !== 'loading-conversations' || state.request !== event.request) return state;
      return { kind: 'conversations', data: state.data, index: state.index, conv: event.conv, row: 0, error: null };
    case 'conversations-failed':
      if (state.kind !== 'loading-conversations' || state.request !== event.request) return state;
      return { kind: 'ready', data: state.data, index: state.index, error: event.error };
    case 'switched':
      if (state.kind !== 'busy') return state;
      return event.result.ok ? { kind: 'closed' } : { ...state, kind: 'conversations', error: event.result.error };
    case 'key':
      return onKey(state, event.action, event.request);
  }
}

const isAgyOpus = (controller: ControllerId) => controller.startsWith('agy:claude-opus-');

/** The current controller (D3), or agy's Opus when main prefers it and lists one: the High one first, else agy's first (M5). */
function startIndex(data: ModelSwitchMenuData): number {
  const at = (match: (c: ControllerId) => boolean) => data.options.findIndex((o) => match(o.controller));
  if (data.preferAgyOpus) {
    const high = at((c) => isAgyOpus(c) && c.endsWith('-high'));
    const index = high >= 0 ? high : at(isAgyOpus);
    if (index >= 0) return index;
  }
  return Math.max(0, at((c) => c === data.controller));
}

/** The model step's cursor is on 「使用說明」, the row after the models. */
const onHelpRow = (s: { data: ModelSwitchMenuData; index: number }) => s.index === s.data.options.length;

/** `index` moved one row up or down `count` rows, wrapping around. */
const step = (index: number, action: 'up' | 'down', count: number) => (index + (action === 'down' ? 1 : count - 1)) % count;

/** `request` numbers the conversation list a confirm on the model step asks for. */
function onKey(state: MenuState, action: MenuAction, request: number): MenuState {
  if (state.kind === 'closed' || state.kind === 'busy') return state;
  if (action === 'close') return { kind: 'closed' };
  if (state.kind === 'loading-conversations' || state.kind === 'conversations') {
    if (action === 'back') return { kind: 'ready', data: state.data, index: state.index, error: null };
    if (state.kind === 'loading-conversations') return state;
    if (action === 'confirm') return { kind: 'busy', data: state.data, index: state.index, conv: state.conv, row: state.row };
    return { ...state, row: step(state.row, action, state.conv.rows.length) };
  }
  if (action === 'back') return { kind: 'closed' };
  if (state.kind !== 'ready') return state;
  if (action === 'confirm') return onHelpRow(state) ? { kind: 'closed' } : { kind: 'loading-conversations', data: state.data, index: state.index, request };
  return { ...state, index: step(state.index, action, state.data.options.length + 1) };
}

function dumpMenu(state: MenuState): ModelMenuDump {
  const shown = state.kind === 'closed' || state.kind === 'loading' || state.kind === 'failed' ? null : state;
  const conv = state.kind === 'conversations' || state.kind === 'busy' ? state : null;
  return {
    open: state.kind !== 'closed',
    step: shown === null || shown.kind === 'ready' ? 'model' : 'conversation',
    selectedIndex: shown?.index ?? 0,
    selectedController: shown?.data.options[shown.index]?.controller ?? null,
    options: shown ? shown.data.options.map((o) => o.controller) : [],
    rows: conv ? conv.conv.rows.map((r) => r.key) : [],
    selectedRow: conv ? conv.conv.rows[conv.row].key : null,
    busy: state.kind === 'busy',
    error: state.kind === 'failed' || state.kind === 'ready' || state.kind === 'conversations' ? state.error : null,
    helpSelected: shown !== null && onHelpRow(shown),
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs the menu over the IPC; `show` gets every new state, and `openHelp` runs once Enter on 「使用說明」 closed the menu. */
export class ModelSwitchMenu {
  private readonly api: MenuApi;
  private readonly show: (state: MenuState) => void;
  private readonly openHelp: () => void;
  private state: MenuState = { kind: 'closed' };
  private opens = 0;
  /** Numbers each conversation list asked for, so only the latest reply lands. */
  private requests = 0;

  constructor(api: MenuApi, show: (state: MenuState) => void, openHelp: () => void) {
    this.api = api;
    this.show = show;
    this.openHelp = openHelp;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  /** What `state()` reports: null until the first open, then `open: false` once closed. */
  dump(): ModelMenuDump | null {
    return this.opens === 0 ? null : dumpMenu(this.state);
  }

  /** Opens the menu and asks for a fresh list, so it always shows agy's models and the current controller. */
  open(): void {
    if (this.isOpen) return;
    const request = ++this.opens;
    this.dispatch({ type: 'open', request });
    this.api.listModelOptions().then(
      (data) => this.dispatch({ type: 'loaded', request, data }),
      (error: unknown) => this.dispatch({ type: 'load-failed', request, error: `could not read the model list: ${errorText(error)}` }),
    );
  }

  handleKey(e: KeyInput): void {
    const action = menuKeyAction(e);
    if (action === null) return;
    const before = this.state;
    this.dispatch({ type: 'key', action, request: this.requests + 1 });
    const now = this.state;
    if (before.kind === 'ready' && now.kind === 'loading-conversations') this.listConversations(now.data.options[now.index].controller, ++this.requests);
    if (before.kind === 'ready' && onHelpRow(before) && action === 'confirm') this.openHelp();
    if (before.kind === 'conversations' && now.kind === 'busy') this.switchTo(now.data.options[now.index].controller, now.conv.rows[now.row].choice);
  }

  private listConversations(controller: ControllerId, request: number): void {
    this.api.listConversations(controller).then(
      (conv) => this.dispatch({ type: 'conversations-loaded', request, conv }),
      (error: unknown) => this.dispatch({ type: 'conversations-failed', request, error: `could not read the conversations: ${errorText(error)}` }),
    );
  }

  private switchTo(controller: ControllerId, choice: SwitchLaunchChoice): void {
    this.api.switchController(controller, choice).then(
      (result) => this.dispatch({ type: 'switched', result }),
      (error: unknown) => this.dispatch({ type: 'switched', result: { ok: false, error: errorText(error) } }),
    );
  }

  private dispatch(event: MenuEvent): void {
    const next = reduce(this.state, event);
    if (next === this.state) return;
    this.state = next;
    this.show(next);
  }
}

export interface MenuLine {
  role: 'title' | 'about' | 'info' | 'option' | 'selected' | 'warning' | 'error' | 'hint';
  text: string;
}

/** The menu's text, one entry per line. Plain text: the view sets it with `textContent`. */
export function menuLines(state: MenuState): MenuLine[] {
  if (state.kind === 'closed') return [];
  const heading: MenuLine[] = [
    { role: 'title', text: MENU_TEXT.title },
    { role: 'about', text: MENU_TEXT.about },
  ];
  if (state.kind === 'loading') return [...heading, { role: 'info', text: '讀取模型清單…' }];
  if (state.kind === 'failed') return [...heading, { role: 'error', text: state.error }, { role: 'hint', text: 'Esc 關閉' }];
  const { data, index } = state;
  const project: MenuLine = { role: 'info', text: data.projectName === null ? '未綁定專案' : `專案 ${data.projectName}` };
  if (state.kind !== 'ready') return [...heading, project, ...conversationLines(state)];
  const error = state.error;
  const row = (i: number, label: string): MenuLine => ({ role: i === index ? 'selected' : 'option', text: `${i === index ? '▶' : ' '} ${label}` });
  return [
    ...heading,
    project,
    ...data.options.map((o, i) => row(i, `${o.label}${o.controller === data.controller ? '（目前）' : ''}`)),
    row(data.options.length, MENU_TEXT.help),
    ...(data.warning === null ? [] : [{ role: 'warning', text: data.warning } as const]),
    ...(error === null ? [] : [{ role: 'error', text: error } as const]),
    { role: 'hint', text: onHelpRow(state) ? MENU_TEXT.helpHint : MENU_TEXT.modelHint },
  ];
}

/** The conversation step below the project line: the picked model, then its rows, or what it waits for. */
function conversationLines(state: Extract<MenuState, { kind: 'loading-conversations' | 'conversations' | 'busy' }>): MenuLine[] {
  const picked: MenuLine = { role: 'info', text: `${state.data.options[state.index].label} · 選擇對話` };
  if (state.kind === 'loading-conversations') return [picked, { role: 'info', text: '讀取對話清單…' }];
  const error = state.kind === 'conversations' ? state.error : null;
  return [
    picked,
    ...state.conv.rows.map((r, i): MenuLine => ({ role: i === state.row ? 'selected' : 'option', text: `${i === state.row ? '▶' : ' '} ${r.label}` })),
    ...(state.conv.warning === null ? [] : [{ role: 'warning', text: state.conv.warning } as const]),
    ...(error === null ? [] : [{ role: 'error', text: error } as const]),
    { role: 'hint', text: state.kind === 'busy' ? '切換中…' : '↑↓ 選擇 · Enter 開啟 · Esc 返回' },
  ];
}

/** Draws `state` into `el`: hidden when closed, one `div` per line otherwise, each line's role as its class. */
export function renderMenu(el: HTMLElement, state: MenuState): void {
  el.setAttribute('aria-busy', String(state.kind === 'busy' || state.kind === 'loading' || state.kind === 'loading-conversations'));
  renderLines(el, menuLines(state));
}

/** Hidden with no lines, else one `div` per line with its role as its class, set with `textContent` only. */
export function renderLines(el: HTMLElement, lines: readonly { role: string; text: string }[]): void {
  el.hidden = lines.length === 0;
  el.replaceChildren(
    ...lines.map((line) => {
      const div = document.createElement('div');
      div.className = line.role;
      div.textContent = line.text;
      return div;
    }),
  );
}
