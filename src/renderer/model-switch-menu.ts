/**
 * The model switch menu: which keys open and drive it, its states, and a thin DOM view. The menu never takes
 * focus or the mouse, so the scene's single keydown handler feeds it every key while it is open.
 * All text goes in with `textContent`: labels, warnings and errors come from the main process.
 * Two steps since 12/8: Enter on a model asks for its conversations; Enter on one of those opens the terminal.
 * Below the models, 「新增模型」 (12/9 第 4 點), 「一鍵設定」 (第 1 點) and 「使用說明」 (第 5 點) close the menu and hand over
 * to the accounts window, the setup window or the manual.
 * One row per model since 12/9 (第 2 點): ←→ picks the row's effort, and each row keeps its own while the menu is open.
 */
import { effortLabel } from '../shared/model-switch.ts';
import { EFFORTS, type ConversationMenuData, type ModelMenuDump, type ModelRowEffort, type ModelSwitchMenuData, type ModelSwitchResult, type SwitchLaunchChoice } from '../shared/types.ts';

export type KeyInput = Pick<KeyboardEvent, 'key' | 'code' | 'repeat' | 'ctrlKey' | 'altKey' | 'metaKey'>;
export type MenuAction = 'up' | 'down' | 'left' | 'right' | 'confirm' | 'back' | 'close';
export type MenuApi = Pick<Window['pixelApi'], 'listModelOptions' | 'listConversations' | 'switchController'>;

/** The menu's own words, besides what main sends. */
export const MENU_TEXT = {
  title: '切換主控',
  about: '選一個模型，開新的終端機接手目前的工作',
  accounts: '新增模型（登入 Claude、Gemini、ChatGPT、Grok）',
  setup: '一鍵設定',
  help: '使用說明',
  loading: '讀取模型清單…',
  rescanning: '重新掃描模型…',
  modelHint: '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 關閉',
  accountsHint: '↑↓ 選擇 · Enter 打開模型帳號 · Esc 關閉',
  setupHint: '↑↓ 選擇 · Enter 打開一鍵設定 · Esc 關閉',
  helpHint: '↑↓ 選擇 · Enter 打開使用說明 · Esc 關閉',
  above: (n: number) => `▲ 上面還有 ${n} 個`,
  below: (n: number) => `▼ 下面還有 ${n} 個`,
} as const;

/**
 * At most this many of the model step's rows, 「一鍵設定」 and 「使用說明」 included, show at once: with the heading, a warning, an error,
 * the two 還有 lines and the hint, the menu still ends inside the window. The rest scroll with the cursor.
 */
export const MENU_VISIBLE_ROWS = 11;

/** The rows `[from, to)` shown out of `count`: all when they fit, else `visible` of them with `index` near the middle. */
export function rowWindow(index: number, count: number, visible = MENU_VISIBLE_ROWS): { from: number; to: number } {
  if (count <= visible) return { from: 0, to: count };
  const from = Math.min(Math.max(0, index - Math.floor(visible / 2)), count - visible);
  return { from, to: from + visible };
}

/**
 * The model step: main's rows, the row under the cursor (`index`, past the rows on 「一鍵設定」 then 「使用說明」), and each row's
 * effort now (`efforts[i]` indexes `rows[i].efforts`). The conversation step keeps it whole for Escape.
 */
export interface ModelStep {
  data: ModelSwitchMenuData;
  index: number;
  efforts: readonly number[];
}

/**
 * `loading` and `loading-conversations` wait for the list asked for by request number `request`, so a late reply
 * to a closed menu, or to a model step left with Escape, is dropped; `refresh` says the list asked main to rescan agy.
 * `ready` is the model step, `conversations` the conversation step (row `row`). `busy` waits for a switch and
 * ignores every key, so the reply always finds it.
 */
export type MenuState =
  | { kind: 'closed' }
  | { kind: 'loading'; request: number; refresh: boolean }
  | { kind: 'failed'; error: string }
  | ({ kind: 'ready'; error: string | null } & ModelStep)
  | ({ kind: 'loading-conversations'; request: number } & ModelStep)
  | ({ kind: 'conversations'; conv: ConversationMenuData; row: number; error: string | null } & ModelStep)
  | ({ kind: 'busy'; conv: ConversationMenuData; row: number } & ModelStep);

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

const ARROWS: Readonly<Record<string, MenuAction>> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

/** With the menu open: arrows move the cursor or the effort, held or not; the other actions take one press each. Escape steps back, M closes. */
export function menuKeyAction(e: KeyInput): MenuAction | null {
  if (hasModifier(e)) return null;
  const arrow = ARROWS[e.key];
  if (arrow) return arrow;
  if (e.repeat) return null;
  if (isConfirm(e)) return 'confirm';
  if (e.key === 'Escape') return 'back';
  if (isHotkey(e)) return 'close';
  return null;
}

type MenuEvent =
  | { type: 'open'; request: number; refresh: boolean }
  | { type: 'loaded'; request: number; data: ModelSwitchMenuData }
  | { type: 'load-failed'; request: number; error: string }
  | { type: 'rows-checked'; rows: ModelSwitchMenuData['rows'] }
  | { type: 'conversations-loaded'; request: number; conv: ConversationMenuData }
  | { type: 'conversations-failed'; request: number; error: string }
  | { type: 'key'; action: MenuAction; request: number }
  | { type: 'switched'; result: ModelSwitchResult };

const modelStep = ({ data, index, efforts }: ModelStep): ModelStep => ({ data, index, efforts });

function reduce(state: MenuState, event: MenuEvent): MenuState {
  switch (event.type) {
    case 'open':
      return state.kind === 'closed' ? { kind: 'loading', request: event.request, refresh: event.refresh } : state;
    case 'loaded':
      if (state.kind !== 'loading' || state.request !== event.request) return state;
      return { kind: 'ready', data: event.data, index: startIndex(event.data), efforts: event.data.rows.map((r) => r.start), error: null };
    case 'load-failed':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'failed', error: event.error } : state;
    case 'rows-checked': {
      // The same rows with Codex's login checked again (第 4 點): the cursor and every effort stay where they are.
      if (state.kind === 'closed' || state.kind === 'loading' || state.kind === 'failed') return state;
      const same = event.rows.length === state.data.rows.length && event.rows.every((r, i) => r.key === state.data.rows[i].key);
      return same ? { ...state, data: { ...state.data, rows: event.rows } } : state;
    }
    case 'conversations-loaded':
      if (state.kind !== 'loading-conversations' || state.request !== event.request) return state;
      return { kind: 'conversations', ...modelStep(state), conv: event.conv, row: 0, error: null };
    case 'conversations-failed':
      if (state.kind !== 'loading-conversations' || state.request !== event.request) return state;
      return { kind: 'ready', ...modelStep(state), error: event.error };
    case 'switched':
      if (state.kind !== 'busy') return state;
      return event.result.ok ? { kind: 'closed' } : { ...state, kind: 'conversations', error: event.result.error };
    case 'key':
      return onKey(state, event.action, event.request);
  }
}

/**
 * The current model's row (D4), or agy's Opus when main prefers it and lists one: a row with a High effort first,
 * else agy's first Opus (M5). Main starts every agy row that is not current on High.
 */
function startIndex(data: ModelSwitchMenuData): number {
  const at = (match: (r: ModelSwitchMenuData['rows'][number]) => boolean) => data.rows.findIndex(match);
  if (data.preferAgyOpus) {
    const isAgyOpus = (r: ModelSwitchMenuData['rows'][number]) => r.key.startsWith('agy:claude-opus-');
    const high = at((r) => isAgyOpus(r) && r.efforts.some((e) => e.effort === 'high'));
    const index = high >= 0 ? high : at(isAgyOpus);
    if (index >= 0) return index;
  }
  return Math.max(0, at((r) => r.current));
}

/** The rows after the models, in order: each closes the menu and hands over to its window. */
const EXTRA_ROWS = ['accounts', 'setup', 'help'] as const;
type ExtraRow = (typeof EXTRA_ROWS)[number];

/** The extra row under the model step's cursor, or null on a model. */
const extraRowOf = (s: ModelStep): ExtraRow | null => EXTRA_ROWS[s.index - s.data.rows.length] ?? null;

/** What Enter on the model step starts: the cursor's row at its effort now; null on an extra row. */
export const chosenModel = (s: ModelStep): ModelRowEffort | null => s.data.rows[s.index]?.efforts[s.efforts[s.index]] ?? null;

/** `index` moved one row up or down `count` rows, wrapping around. */
const step = (index: number, action: 'up' | 'down', count: number) => (index + (action === 'down' ? 1 : count - 1)) % count;

/** The cursor row's effort one step lower or higher, stopping at either end (D3); the same state when it cannot move. */
function changeEffort(state: Extract<MenuState, { kind: 'ready' }>, action: 'left' | 'right'): MenuState {
  const row = state.data.rows[state.index];
  if (row === undefined) return state;
  const now = state.efforts[state.index];
  const next = Math.min(row.efforts.length - 1, Math.max(0, now + (action === 'right' ? 1 : -1)));
  return next === now ? state : { ...state, efforts: state.efforts.map((e, i) => (i === state.index ? next : e)) };
}

/** `request` numbers the conversation list a confirm on the model step asks for. */
function onKey(state: MenuState, action: MenuAction, request: number): MenuState {
  if (state.kind === 'closed' || state.kind === 'busy') return state;
  if (action === 'close') return { kind: 'closed' };
  if (state.kind === 'loading-conversations' || state.kind === 'conversations') {
    if (action === 'back') return { kind: 'ready', ...modelStep(state), error: null };
    if (state.kind === 'loading-conversations' || action === 'left' || action === 'right') return state;
    if (action === 'confirm') return { kind: 'busy', ...modelStep(state), conv: state.conv, row: state.row };
    return { ...state, row: step(state.row, action, state.conv.rows.length) };
  }
  if (action === 'back') return { kind: 'closed' };
  if (state.kind !== 'ready') return state;
  if (action === 'confirm') {
    if (extraRowOf(state) !== null) return { kind: 'closed' };
    // A row that cannot start now (Codex logged out) says why and stays.
    const blocked = state.data.rows[state.index]?.blocked ?? null;
    return blocked !== null ? { ...state, error: blocked } : { kind: 'loading-conversations', ...modelStep(state), request };
  }
  if (action === 'left' || action === 'right') return changeEffort(state, action);
  return { ...state, index: step(state.index, action, state.data.rows.length + EXTRA_ROWS.length) };
}

function dumpMenu(state: MenuState): ModelMenuDump {
  const shown = state.kind === 'closed' || state.kind === 'loading' || state.kind === 'failed' ? null : state;
  const conv = state.kind === 'conversations' || state.kind === 'busy' ? state : null;
  const chosen = shown && chosenModel(shown);
  return {
    open: state.kind !== 'closed',
    step: shown === null || shown.kind === 'ready' ? 'model' : 'conversation',
    selectedIndex: shown?.index ?? 0,
    models: shown ? shown.data.rows.map((r) => ({ key: r.key, efforts: r.efforts.map((e) => e.effort) })) : [],
    selectedModel: shown?.data.rows[shown.index]?.key ?? null,
    selectedEffort: chosen?.effort ?? null,
    selectedController: chosen?.controller ?? null,
    selectedClaude: chosen?.claude ?? null,
    rescanned: shown?.data.rescanned ?? false,
    rows: conv ? conv.conv.rows.map((r) => r.key) : [],
    selectedRow: conv ? conv.conv.rows[conv.row].key : null,
    busy: state.kind === 'busy',
    error: state.kind === 'failed' || state.kind === 'ready' || state.kind === 'conversations' ? state.error : null,
    accountsSelected: shown !== null && extraRowOf(shown) === 'accounts',
    setupSelected: shown !== null && extraRowOf(shown) === 'setup',
    helpSelected: shown !== null && extraRowOf(shown) === 'help',
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Runs the menu over the IPC; `show` gets every new state, and `openAccounts`, `openSetup` or `openHelp` runs once Enter
 * on 「新增模型」, 「一鍵設定」 or 「使用說明」 closed the menu.
 */
export class ModelSwitchMenu {
  private readonly api: MenuApi;
  private readonly show: (state: MenuState) => void;
  private readonly openSetup: () => void;
  private readonly openHelp: () => void;
  private readonly openAccounts: () => void;
  private state: MenuState = { kind: 'closed' };
  private opens = 0;
  /** Numbers each conversation list asked for, so only the latest reply lands. */
  private requests = 0;

  constructor(api: MenuApi, show: (state: MenuState) => void, openHelp: () => void, openSetup: () => void, openAccounts: () => void = () => undefined) {
    this.api = api;
    this.show = show;
    this.openHelp = openHelp;
    this.openSetup = openSetup;
    this.openAccounts = openAccounts;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  /** What `state()` reports: null until the first open, then `open: false` once closed. */
  dump(): ModelMenuDump | null {
    return this.opens === 0 ? null : dumpMenu(this.state);
  }

  /**
   * Opens the menu and asks for a fresh list, so it always shows agy's models and the current controller. `refresh`
   * (the terminal itself was used, D7) asks main to run `agy models` again rather than answer from its cache.
   */
  open({ refresh = false }: { refresh?: boolean } = {}): void {
    if (this.isOpen) return;
    const request = ++this.opens;
    this.dispatch({ type: 'open', request, refresh });
    this.api.listModelOptions({ refresh }).then(
      (data) => {
        this.dispatch({ type: 'loaded', request, data });
        if (data.codexChecking) this.awaitCodexCheck(request);
      },
      (error: unknown) => this.dispatch({ type: 'load-failed', request, error: `could not read the model list: ${errorText(error)}` }),
    );
  }

  /** Main checks Codex again behind the menu (第 4 點): its answer updates the rows of open `request`, if still up. */
  private awaitCodexCheck(request: number): void {
    this.api.listModelOptions({ waitCodex: true }).then(
      (data) => {
        if (request === this.opens) this.dispatch({ type: 'rows-checked', rows: data.rows });
      },
      // The last check's rows stay: a switch to Codex checks it again before it opens anything.
      () => undefined,
    );
  }

  handleKey(e: KeyInput): void {
    const action = menuKeyAction(e);
    if (action === null) return;
    const before = this.state;
    this.dispatch({ type: 'key', action, request: this.requests + 1 });
    const now = this.state;
    // A conversation step always has a model under the cursor: Enter on an extra row closes the menu instead.
    const chosen = now.kind === 'closed' || now.kind === 'loading' || now.kind === 'failed' ? null : chosenModel(now);
    if (before.kind === 'ready' && now.kind === 'loading-conversations' && chosen) this.listConversations(chosen, ++this.requests);
    const extra = before.kind === 'ready' && action === 'confirm' ? extraRowOf(before) : null;
    if (extra === 'accounts') this.openAccounts();
    if (extra === 'setup') this.openSetup();
    if (extra === 'help') this.openHelp();
    if (before.kind === 'conversations' && now.kind === 'busy' && chosen) this.switchTo(chosen, now.conv.rows[now.row].choice);
  }

  private listConversations({ controller }: ModelRowEffort, request: number): void {
    this.api.listConversations(controller).then(
      (conv) => this.dispatch({ type: 'conversations-loaded', request, conv }),
      (error: unknown) => this.dispatch({ type: 'conversations-failed', request, error: `could not read the conversations: ${errorText(error)}` }),
    );
  }

  private switchTo({ controller, claude, codex }: ModelRowEffort, choice: SwitchLaunchChoice): void {
    this.api.switchController(controller, choice, claude ?? undefined, codex ?? undefined).then(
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

/** The widest effort name, so every row's effort starts in one column. */
const EFFORT_WIDTH = Math.max(...EFFORTS.map((e) => effortLabel(e).length));

/**
 * A model row: its name padded so the efforts line up (the font is monospaced), the effort now, with ◀ ▶ on the
 * cursor's row where it can still move (D3), and 「（目前）」 on the current model. A model without efforts shows none.
 */
function modelRowText(data: ModelSwitchMenuData, i: number, effort: number, selected: boolean): string {
  const row = data.rows[i];
  const width = Math.max(...data.rows.map((r) => r.label.length));
  const { effort: level } = row.efforts[effort];
  const cell =
    level === null
      ? ''.padEnd(EFFORT_WIDTH + 4)
      : `${selected && effort > 0 ? '◀' : ' '} ${effortLabel(level).padEnd(EFFORT_WIDTH)} ${selected && effort < row.efforts.length - 1 ? '▶' : ' '}`;
  return `${row.label.padEnd(width)}  ${cell}${row.current ? '（目前）' : ''}`.trimEnd();
}

/** The menu's text, one entry per line. Plain text: the view sets it with `textContent`. */
export function menuLines(state: MenuState): MenuLine[] {
  if (state.kind === 'closed') return [];
  const heading: MenuLine[] = [
    { role: 'title', text: MENU_TEXT.title },
    { role: 'about', text: MENU_TEXT.about },
  ];
  if (state.kind === 'loading') return [...heading, { role: 'info', text: state.refresh ? MENU_TEXT.rescanning : MENU_TEXT.loading }];
  if (state.kind === 'failed') return [...heading, { role: 'error', text: state.error }, { role: 'hint', text: 'Esc 關閉' }];
  const { data, index } = state;
  const project: MenuLine = { role: 'info', text: data.projectName === null ? '未綁定專案' : `專案 ${data.projectName}` };
  if (state.kind !== 'ready') return [...heading, project, ...conversationLines(state)];
  const error = state.error;
  const row = (i: number, label: string): MenuLine => ({ role: i === index ? 'selected' : 'option', text: `${i === index ? '▶' : ' '} ${label}` });
  const rows = [...data.rows.map((_, i) => row(i, modelRowText(data, i, state.efforts[i], i === index))), ...EXTRA_ROWS.map((r, i) => row(data.rows.length + i, MENU_TEXT[r]))];
  const { from, to } = rowWindow(index, rows.length);
  const more = (n: number, text: (n: number) => string): MenuLine[] => (n > 0 ? [{ role: 'info', text: text(n) }] : []);
  return [
    ...heading,
    project,
    ...more(from, MENU_TEXT.above),
    ...rows.slice(from, to),
    ...more(rows.length - to, MENU_TEXT.below),
    ...(data.warning === null ? [] : [{ role: 'warning', text: data.warning } as const]),
    ...(error === null ? [] : [{ role: 'error', text: error } as const]),
    { role: 'hint', text: { accounts: MENU_TEXT.accountsHint, setup: MENU_TEXT.setupHint, help: MENU_TEXT.helpHint, none: MENU_TEXT.modelHint }[extraRowOf(state) ?? 'none'] },
  ];
}

/** The conversation step below the project line: the picked model and effort, then its rows, or what it waits for. */
function conversationLines(state: Extract<MenuState, { kind: 'loading-conversations' | 'conversations' | 'busy' }>): MenuLine[] {
  const effort = chosenModel(state)?.effort ?? null;
  const picked: MenuLine = { role: 'info', text: `${state.data.rows[state.index].label}${effort === null ? '' : ` · ${effortLabel(effort)}`} · 選擇對話` };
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
