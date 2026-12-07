/**
 * The model switch menu: which keys open and drive it, its states, and a thin DOM view. The menu never takes
 * focus or the mouse, so the scene's single keydown handler feeds it every key while it is open.
 * All text goes in with `textContent`: labels, warnings and errors come from the main process.
 */
import type { ControllerId, ModelMenuDump, ModelSwitchMenuData, ModelSwitchResult } from '../shared/types.ts';

export type KeyInput = Pick<KeyboardEvent, 'key' | 'code' | 'repeat' | 'ctrlKey' | 'altKey' | 'metaKey'>;
export type MenuAction = 'up' | 'down' | 'confirm' | 'close';
export type MenuApi = Pick<Window['pixelApi'], 'listModelOptions' | 'switchController'>;

/**
 * `loading` waits for the list asked for by open number `request`, so a late reply to a closed menu is dropped.
 * `busy` waits for a switch and ignores every key, so the reply always finds it.
 */
export type MenuState =
  | { kind: 'closed' }
  | { kind: 'loading'; request: number }
  | { kind: 'failed'; error: string }
  | { kind: 'ready'; data: ModelSwitchMenuData; index: number; error: string | null }
  | { kind: 'busy'; data: ModelSwitchMenuData; index: number };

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

/** With the menu open: arrows move the cursor, held or not; the other actions take one press each. */
export function menuKeyAction(e: KeyInput): MenuAction | null {
  if (hasModifier(e)) return null;
  if (e.key === 'ArrowUp') return 'up';
  if (e.key === 'ArrowDown') return 'down';
  if (e.repeat) return null;
  if (isConfirm(e)) return 'confirm';
  if (e.key === 'Escape' || isHotkey(e)) return 'close';
  return null;
}

type MenuEvent =
  | { type: 'open'; request: number }
  | { type: 'loaded'; request: number; data: ModelSwitchMenuData }
  | { type: 'load-failed'; request: number; error: string }
  | { type: 'key'; action: MenuAction }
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
    case 'switched':
      if (state.kind !== 'busy') return state;
      return event.result.ok ? { kind: 'closed' } : { kind: 'ready', data: state.data, index: state.index, error: event.result.error };
    case 'key':
      return onKey(state, event.action);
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

function onKey(state: MenuState, action: MenuAction): MenuState {
  if (state.kind === 'closed' || state.kind === 'busy') return state;
  if (action === 'close') return { kind: 'closed' };
  if (state.kind !== 'ready') return state;
  const count = state.data.options.length;
  if (action === 'up' || action === 'down') return { ...state, index: (state.index + (action === 'down' ? 1 : count - 1)) % count };
  return { kind: 'busy', data: state.data, index: state.index };
}

function dumpMenu(state: MenuState): ModelMenuDump {
  const shown = state.kind === 'ready' || state.kind === 'busy' ? state : null;
  return {
    open: state.kind !== 'closed',
    selectedIndex: shown?.index ?? 0,
    selectedController: shown ? shown.data.options[shown.index].controller : null,
    options: shown ? shown.data.options.map((o) => o.controller) : [],
    busy: state.kind === 'busy',
    error: state.kind === 'failed' || state.kind === 'ready' ? state.error : null,
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs the menu over the IPC; `show` gets every new state. */
export class ModelSwitchMenu {
  private readonly api: MenuApi;
  private readonly show: (state: MenuState) => void;
  private state: MenuState = { kind: 'closed' };
  private opens = 0;

  constructor(api: MenuApi, show: (state: MenuState) => void) {
    this.api = api;
    this.show = show;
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
    this.dispatch({ type: 'key', action });
    if (before.kind === 'ready' && this.state.kind === 'busy') this.switchTo(this.state.data.options[this.state.index].controller);
  }

  private switchTo(controller: ControllerId): void {
    this.api.switchController(controller).then(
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
  role: 'title' | 'info' | 'option' | 'selected' | 'warning' | 'error' | 'hint';
  text: string;
}

/** The menu's text, one entry per line. Plain text: the view sets it with `textContent`. */
export function menuLines(state: MenuState): MenuLine[] {
  if (state.kind === 'closed') return [];
  const title: MenuLine = { role: 'title', text: '切換主控' };
  if (state.kind === 'loading') return [title, { role: 'info', text: '讀取模型清單…' }];
  if (state.kind === 'failed') return [title, { role: 'error', text: state.error }, { role: 'hint', text: 'Esc 關閉' }];
  const { data, index } = state;
  const error = state.kind === 'ready' ? state.error : null;
  return [
    title,
    { role: 'info', text: data.projectName === null ? '未綁定專案' : `專案 ${data.projectName}` },
    ...data.options.map((o, i): MenuLine => ({
      role: i === index ? 'selected' : 'option',
      text: `${i === index ? '▶' : ' '} ${o.label}${o.controller === data.controller ? '（目前）' : ''}`,
    })),
    ...(data.warning === null ? [] : [{ role: 'warning', text: data.warning } as const]),
    ...(error === null ? [] : [{ role: 'error', text: error } as const]),
    { role: 'hint', text: state.kind === 'busy' ? '切換中…' : '↑↓ 選擇 · Enter 切換 · Esc 關閉' },
  ];
}

/** Draws `state` into `el`: hidden when closed, one `div` per line otherwise, each line's role as its class. */
export function renderMenu(el: HTMLElement, state: MenuState): void {
  el.setAttribute('aria-busy', String(state.kind === 'busy' || state.kind === 'loading'));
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
