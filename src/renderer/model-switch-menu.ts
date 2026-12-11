/**
 * The model switch menu: which keys open and drive it, its states, and a thin DOM view. The menu never takes
 * focus, so the scene's single keydown handler feeds it every key while it is open. A left click on one of its rows
 * (12/11 第 3 點) comes from the click-outside listener, which swallows every click while a window is open.
 * All text goes in with `textContent`: labels, warnings and errors come from the main process.
 * Three steps since 12/10 (第 9 點): M, or Escape since 12/11 (第 4 點), opens the home step, which picks 「切換模型」, 「串接模型」 (the accounts window),
 * 「模型 hook 設定」 or 「使用說明」. The model step shows main's last list at once and asks main to detect again, then takes
 * the new list in place. Enter on a model asks for its conversations (12/8); Enter on one of those opens the terminal.
 * The terminal, the Opus banner and its toast open the model step directly, where Escape closes the menu.
 * One row per model since 12/9 (第 2 點): ←→ picks the row's effort, and each row keeps its own while the menu is open.
 */
import { effortLabel } from '../shared/model-switch.ts';
import { EFFORTS, MENU_HOME_ITEMS, type ConversationMenuData, type MenuDetect, type MenuHomeItem, type ModelMenuDump, type ModelRowEffort, type ModelSwitchMenuData, type ModelSwitchResult, type SwitchLaunchChoice } from '../shared/types.ts';

export type KeyInput = Pick<KeyboardEvent, 'key' | 'code' | 'repeat' | 'ctrlKey' | 'altKey' | 'metaKey'>;
export type MenuAction = 'up' | 'down' | 'left' | 'right' | 'confirm' | 'back' | 'close';
export type MenuApi = Pick<Window['pixelApi'], 'listModelOptions' | 'listConversations' | 'switchController'>;

/** The menu's own words, besides what main sends. */
export const MENU_TEXT = {
  homeTitle: '選單',
  homeAbout: '選一項，Enter 進入',
  homeHint: '↑↓ 選擇 · Enter 進入 · Esc 關閉',
  home: {
    model: '切換模型',
    accounts: '串接模型（登入 Claude、Gemini、ChatGPT、Grok）',
    setup: '模型 hook 設定',
    help: '使用說明',
  } satisfies Record<MenuHomeItem, string>,
  title: '切換主控',
  about: '選一個模型，開新的終端機接手目前的工作',
  detect: {
    running: '偵測模型中…',
    done: '已更新',
    failed: '偵測失敗，先用上次的清單',
  } satisfies Record<MenuDetect, string>,
  modelHint: (back: string) => `↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc ${back}`,
  back: (viaHome: boolean) => (viaHome ? '返回' : '關閉'),
  above: (n: number) => `▲ 上面還有 ${n} 個`,
  below: (n: number) => `▼ 下面還有 ${n} 個`,
} as const;

/**
 * At most this many of the model step's rows show at once: with the heading, the project line, a warning, an error, the
 * two 還有 lines and the hint, the menu still ends inside the window. The rest scroll with the cursor.
 */
export const MENU_VISIBLE_ROWS = 11;

/** The rows `[from, to)` shown out of `count`: all when they fit, else `visible` of them with `index` near the middle. */
export function rowWindow(index: number, count: number, visible = MENU_VISIBLE_ROWS): { from: number; to: number } {
  if (count <= visible) return { from: 0, to: count };
  const from = Math.min(Math.max(0, index - Math.floor(visible / 2)), count - visible);
  return { from, to: from + visible };
}

/**
 * How the model step was entered: `scan` numbers its detection, so an answer to a step left since is dropped, and
 * `viaHome` says Escape goes back to the home step rather than closing.
 */
interface ModelEntry {
  scan: number;
  viaHome: boolean;
}

/**
 * The model step: main's rows, the row under the cursor (`index`), each row's effort now (`efforts[i]` indexes
 * `rows[i].efforts`), and its detection. The conversation step keeps it whole for Escape, and `later` holds a new list
 * that came while it was open, shown in place when Escape goes back (審查 F3).
 */
export interface ModelStep extends ModelEntry {
  data: ModelSwitchMenuData;
  index: number;
  efforts: readonly number[];
  detect: MenuDetect;
  later?: ModelSwitchMenuData;
}

/**
 * `home` is the first step, its cursor on `MENU_HOME_ITEMS[item]`. `loading` is a model step with no list yet: it
 * waits for main's last answer or the new one, and `failed` holds the first of them to fail. `failed` is a model step
 * whose lists both failed. `ready` is the model step, `loading-conversations` waits for the conversation list asked for
 * by request number `request`, and `conversations` is the conversation step (row `row`). `busy` waits for a switch and
 * ignores every key, so the reply always finds it.
 */
export type MenuState =
  | { kind: 'closed' }
  | { kind: 'home'; item: number }
  | ({ kind: 'loading'; failed: string | null } & ModelEntry)
  | ({ kind: 'failed'; error: string } & ModelEntry)
  | ({ kind: 'ready'; error: string | null } & ModelStep)
  | ({ kind: 'loading-conversations'; request: number } & ModelStep)
  | ({ kind: 'conversations'; conv: ConversationMenuData; row: number; error: string | null } & ModelStep)
  | ({ kind: 'busy'; conv: ConversationMenuData; row: number } & ModelStep);

type StepState = Extract<MenuState, ModelStep>;

// `code` catches the key with a Chinese IME on, where `key` reads `Process`.
const isHotkey = (e: KeyInput) => e.key === 'm' || e.key === 'M' || e.code === 'KeyM';
const isEscape = (e: KeyInput) => e.key === 'Escape' || e.code === 'Escape';
export const isConfirm = (e: KeyInput) => e.key === 'Enter' || e.key === ' ' || e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter';
// Ctrl/Alt/Win combinations belong to the OS.
export const hasModifier = (e: KeyInput) => e.ctrlKey || e.altKey || e.metaKey;

/**
 * With the menu closed: `M` or Escape (12/11 第 4 點) opens it anywhere, Enter or Space only when `atTerminal` (next to
 * it, standing still).
 */
export function opensMenu(e: KeyInput, atTerminal: boolean): boolean {
  if (e.repeat || hasModifier(e)) return false;
  return isHotkey(e) || isEscape(e) || (atTerminal && isConfirm(e));
}

const ARROWS: Readonly<Record<string, MenuAction>> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

/** With the menu open: arrows move the cursor or the effort, held or not; the other actions take one press each. Escape steps back, M closes. */
export function menuKeyAction(e: KeyInput): MenuAction | null {
  if (hasModifier(e)) return null;
  const arrow = ARROWS[e.key];
  if (arrow) return arrow;
  if (e.repeat) return null;
  if (isConfirm(e)) return 'confirm';
  if (isEscape(e)) return 'back';
  if (isHotkey(e)) return 'close';
  return null;
}

type MenuEvent =
  | { type: 'open'; entry: ModelEntry | null }
  | { type: 'listed'; scan: number; data: ModelSwitchMenuData }
  | { type: 'list-failed'; scan: number; fresh: boolean; error: string }
  | { type: 'conversations-loaded'; request: number; conv: ConversationMenuData }
  | { type: 'conversations-failed'; request: number; error: string }
  | { type: 'key'; action: MenuAction; request: number; scan: number }
  | { type: 'point'; row: number }
  | { type: 'switched'; result: ModelSwitchResult };

const modelStep = ({ scan, viaHome, data, index, efforts, detect, later }: ModelStep): ModelStep => ({ scan, viaHome, data, index, efforts, detect, ...(later === undefined ? {} : { later }) });

/** The model step again, from the conversation step: with the list that came meanwhile, if one did, and `error`. */
function backToModels(state: StepState, error: string | null = null): MenuState {
  const { later, ...step } = modelStep(state);
  const ready: StepState = { kind: 'ready', ...step, error: null };
  const shown = later === undefined ? ready : detected(ready, later);
  return error === null || shown.kind !== 'ready' ? shown : { ...shown, error };
}

const inStep = (state: MenuState): state is StepState => 'data' in state;

function reduce(state: MenuState, event: MenuEvent): MenuState {
  switch (event.type) {
    case 'open':
      if (state.kind !== 'closed') return state;
      return event.entry === null ? { kind: 'home', item: 0 } : { kind: 'loading', ...event.entry, failed: null };
    case 'listed':
      return listed(state, event.scan, event.data);
    case 'list-failed':
      if (state.kind === 'loading' && state.scan === event.scan) {
        return state.failed === null ? { ...state, failed: event.error } : { kind: 'failed', scan: state.scan, viaHome: state.viaHome, error: state.failed };
      }
      // A step showing main's last list keeps it when the new one fails.
      return inStep(state) && state.scan === event.scan && event.fresh ? { ...state, detect: 'failed' } : state;
    case 'conversations-loaded':
      if (state.kind !== 'loading-conversations' || state.request !== event.request) return state;
      return { kind: 'conversations', ...modelStep(state), conv: event.conv, row: 0, error: null };
    case 'conversations-failed':
      if (state.kind !== 'loading-conversations' || state.request !== event.request) return state;
      return backToModels(state, event.error);
    case 'switched':
      if (state.kind !== 'busy') return state;
      return event.result.ok ? { kind: 'closed' } : { ...state, kind: 'conversations', error: event.result.error };
    case 'key':
      return onKey(state, event.action, event.request, event.scan);
    case 'point':
      return pointAt(state, event.row);
  }
}

/** The cursor on row `row` of the step on screen (a click, 12/11 第 3 點); the same state with no such row or no cursor. */
function pointAt(state: MenuState, row: number): MenuState {
  const within = (count: number) => Number.isInteger(row) && row >= 0 && row < count;
  if (state.kind === 'home') return within(MENU_HOME_ITEMS.length) && row !== state.item ? { ...state, item: row } : state;
  if (state.kind === 'ready') return within(state.data.rows.length) && row !== state.index ? { ...state, index: row } : state;
  if (state.kind === 'conversations') return within(state.conv.rows.length) && row !== state.row ? { ...state, row } : state;
  return state;
}

/**
 * A list for model step `scan`. The first to come shows; main's last list then waits for the new one, which only
 * a list that failed before it leaves for good. The new one replaces whatever shows, in place (`detected`).
 */
function listed(state: MenuState, scan: number, data: ModelSwitchMenuData): MenuState {
  if (state.kind === 'loading' && state.scan === scan) {
    const detect: MenuDetect = data.rescanned ? 'done' : state.failed === null ? 'running' : 'failed';
    return { kind: 'ready', scan, viaHome: state.viaHome, data, index: startIndex(data), efforts: data.rows.map((r) => r.start), detect, error: null };
  }
  if (!inStep(state) || state.scan !== scan || !data.rescanned) return state;
  return detected(state, data);
}

/**
 * The new list in place of the one shown: each row that stays keeps its effort, and the cursor stays on its row.
 * A new row starts on main's effort. When the cursor's row is gone, the cursor stays where it was on the list. The
 * conversation step keeps the list and the effort it was opened with, since its model is picked (a switch to it is
 * checked again in main); the new list waits in `later` for Escape (審查 F3). A row's 「未登入」 shown on Enter
 * follows the new list: gone once the row can start.
 */
function detected(state: StepState, data: ModelSwitchMenuData): MenuState {
  if (state.kind !== 'ready') return { ...state, detect: 'done', later: data };
  const old = state.data.rows;
  const at = data.rows.findIndex((r) => r.key === old[state.index]?.key);
  const efforts = data.rows.map((row) => {
    const i = old.findIndex((r) => r.key === row.key);
    const kept = i < 0 ? -1 : row.efforts.findIndex((e) => e.effort === old[i].efforts[state.efforts[i]].effort);
    return kept < 0 ? row.start : kept;
  });
  const index = at >= 0 ? at : Math.max(0, Math.min(state.index, data.rows.length - 1));
  const wasBlocked = state.error !== null && state.error === old[state.index]?.blocked;
  const error = wasBlocked ? (data.rows[index]?.blocked ?? null) : state.error;
  return { ...state, data, index, efforts, detect: 'done', error };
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

/** What Enter on the model step starts: the cursor's row at its effort now; null with no row. */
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

/** Escape from the model step: back to the home step it came from, else closed. */
const leaveModels = ({ viaHome }: ModelEntry): MenuState => (viaHome ? { kind: 'home', item: MENU_HOME_ITEMS.indexOf('model') } : { kind: 'closed' });

/** `request` numbers the conversation list a confirm on the model step asks for, `scan` the model step the home step enters. */
function onKey(state: MenuState, action: MenuAction, request: number, scan: number): MenuState {
  if (state.kind === 'closed' || state.kind === 'busy') return state;
  if (action === 'close') return { kind: 'closed' };
  if (state.kind === 'home') {
    if (action === 'back') return { kind: 'closed' };
    if (action === 'up' || action === 'down') return { ...state, item: step(state.item, action, MENU_HOME_ITEMS.length) };
    if (action !== 'confirm') return state;
    // 「串接模型」, 「模型 hook 設定」 and 「使用說明」 close the menu and hand over to their window.
    return MENU_HOME_ITEMS[state.item] === 'model' ? { kind: 'loading', scan, viaHome: true, failed: null } : { kind: 'closed' };
  }
  if (state.kind === 'loading-conversations' || state.kind === 'conversations') {
    if (action === 'back') return backToModels(state);
    if (state.kind === 'loading-conversations' || action === 'left' || action === 'right') return state;
    if (action === 'confirm') return { kind: 'busy', ...modelStep(state), conv: state.conv, row: state.row };
    return { ...state, row: step(state.row, action, state.conv.rows.length) };
  }
  if (action === 'back') return leaveModels(state);
  if (state.kind !== 'ready') return state;
  if (action === 'confirm') {
    // A row that cannot start now (Codex logged out) says why and stays.
    const blocked = state.data.rows[state.index]?.blocked ?? null;
    return blocked !== null ? { ...state, error: blocked } : { kind: 'loading-conversations', ...modelStep(state), request };
  }
  if (action === 'left' || action === 'right') return changeEffort(state, action);
  return { ...state, index: step(state.index, action, state.data.rows.length) };
}

function dumpMenu(state: MenuState): ModelMenuDump {
  const shown = inStep(state) ? state : null;
  const conv = state.kind === 'conversations' || state.kind === 'busy' ? state : null;
  const chosen = shown && chosenModel(shown);
  return {
    open: state.kind !== 'closed',
    step: state.kind === 'home' ? 'home' : shown === null || shown.kind === 'ready' ? 'model' : 'conversation',
    homeItem: state.kind === 'home' ? MENU_HOME_ITEMS[state.item] : null,
    detect: state.kind === 'loading' ? 'running' : state.kind === 'failed' ? 'failed' : (shown?.detect ?? null),
    selectedIndex: shown?.index ?? 0,
    models: shown ? shown.data.rows.map((r) => ({ key: r.key, efforts: r.efforts.map((e) => e.effort) })) : [],
    selectedModel: shown?.data.rows[shown.index]?.key ?? null,
    selectedEffort: chosen?.effort ?? null,
    selectedController: chosen?.controller ?? null,
    selectedClaude: chosen?.claude ?? null,
    rows: conv ? conv.conv.rows.map((r) => r.key) : [],
    selectedRow: conv ? conv.conv.rows[conv.row].key : null,
    busy: state.kind === 'busy',
    error: state.kind === 'failed' || state.kind === 'ready' || state.kind === 'conversations' ? state.error : null,
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Enter, as a click on a row presses it. */
const ENTER: KeyInput = { key: 'Enter', code: 'Enter', repeat: false, ctrlKey: false, altKey: false, metaKey: false };

/**
 * A row click this soon after the last one taken is the rest of a double-click (審查第 1 點, 12/11): the step the first
 * click opened may have drawn another row under the pointer, one the player never chose. Windows' own default.
 */
export const DOUBLE_CLICK_MS = 500;

/** The row the cursor is on in the step on screen; null on a step with no cursor. */
const cursorOf = (state: MenuState): number | null => (state.kind === 'home' ? state.item : state.kind === 'ready' ? state.index : state.kind === 'conversations' ? state.row : null);

/**
 * Runs the menu over the IPC; `show` gets every new state, and `openAccounts`, `openSetup` or `openHelp` runs once Enter
 * on 「串接模型」, 「模型 hook 設定」 or 「使用說明」 closed the menu.
 */
export class ModelSwitchMenu {
  private readonly api: MenuApi;
  private readonly show: (state: MenuState) => void;
  private readonly openSetup: () => void;
  private readonly openHelp: () => void;
  private readonly openAccounts: () => void;
  private readonly now: () => number;
  private state: MenuState = { kind: 'closed' };
  /** When the last row click was taken, to drop a double-click's second one. */
  private chosenAt = -Infinity;
  private opened = false;
  /** Numbers each model step entered, so only the lists asked for by the step on screen land. */
  private scans = 0;
  /** Numbers each conversation list asked for, so only the latest reply lands. */
  private requests = 0;

  constructor(api: MenuApi, show: (state: MenuState) => void, openHelp: () => void, openSetup: () => void, openAccounts: () => void = () => undefined, now: () => number = () => Date.now()) {
    this.api = api;
    this.show = show;
    this.openHelp = openHelp;
    this.openSetup = openSetup;
    this.openAccounts = openAccounts;
    this.now = now;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  /** What `state()` reports: null until the first open, then `open: false` once closed. */
  dump(): ModelMenuDump | null {
    return this.opened ? dumpMenu(this.state) : null;
  }

  /** Opens the home step (M). */
  open(): void {
    if (this.isOpen) return;
    this.opened = true;
    this.dispatch({ type: 'open', entry: null });
  }

  /** Opens the model step with no home step behind it (the terminal, the Opus banner and toast): Escape closes it. */
  openModels(): void {
    if (this.isOpen) return;
    this.opened = true;
    const scan = ++this.scans;
    this.dispatch({ type: 'open', entry: { scan, viaHome: false } });
    this.detect(scan);
  }

  /**
   * Asks main for its last list, which shows at once, and for a new one (12/10 第 9 點): `agy models` past its cache and
   * Codex's login, which takes the shown list's place when it comes.
   */
  private detect(scan: number): void {
    for (const refresh of [false, true]) {
      this.api.listModelOptions({ refresh }).then(
        (data) => this.dispatch({ type: 'listed', scan, data }),
        (error: unknown) => this.dispatch({ type: 'list-failed', scan, fresh: refresh, error: `could not read the model list: ${errorText(error)}` }),
      );
    }
  }

  /**
   * A left click on a line that stands for a row (12/11 第 3 點): the cursor goes there, then Enter when `enter` (a
   * home item, a model at the effort its row shows, a conversation), and only once the cursor is on that row.
   * 「▲／▼ 還有」 only move the cursor. A click within DOUBLE_CLICK_MS of the last one taken does nothing.
   */
  choose(row: number, enter: boolean): void {
    const now = this.now();
    if (now - this.chosenAt < DOUBLE_CLICK_MS) return;
    this.chosenAt = now;
    this.dispatch({ type: 'point', row });
    if (enter && cursorOf(this.state) === row) this.handleKey(ENTER);
  }

  handleKey(e: KeyInput): void {
    const action = menuKeyAction(e);
    if (action === null) return;
    const before = this.state;
    this.dispatch({ type: 'key', action, request: this.requests + 1, scan: this.scans + 1 });
    const now = this.state;
    if (before.kind === 'home' && action === 'confirm') {
      const item = MENU_HOME_ITEMS[before.item];
      if (item === 'model') this.detect(++this.scans);
      if (item === 'accounts') this.openAccounts();
      if (item === 'setup') this.openSetup();
      if (item === 'help') this.openHelp();
      return;
    }
    const chosen = inStep(now) ? chosenModel(now) : null;
    if (before.kind === 'ready' && now.kind === 'loading-conversations' && chosen) this.listConversations(chosen, ++this.requests);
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
  /** What a left click on the line does (12/11 第 3 點): the cursor to row `row`, then Enter when `enter`. */
  pick?: LinePick;
}

/** A clickable line's row in its step, and whether the click also presses Enter. */
export interface LinePick {
  row: number;
  enter: boolean;
}

/** The widest effort name, so every row's effort starts in one column. */
const EFFORT_WIDTH = Math.max(...EFFORTS.map((e) => effortLabel(e).length));

/**
 * A model row: its name padded so the efforts line up (the font is monospaced, and names are half-width), the effort
 * now, with ◀ ▶ on the cursor's row where it can still move (D3), then its note and 「（目前）」 on the current model.
 * A model without efforts shows none.
 */
function modelRowText(data: ModelSwitchMenuData, i: number, effort: number, selected: boolean): string {
  const row = data.rows[i];
  const width = Math.max(...data.rows.map((r) => r.label.length));
  const { effort: level } = row.efforts[effort];
  const cell =
    level === null
      ? ''.padEnd(EFFORT_WIDTH + 4)
      : `${selected && effort > 0 ? '◀' : ' '} ${effortLabel(level).padEnd(EFFORT_WIDTH)} ${selected && effort < row.efforts.length - 1 ? '▶' : ' '}`;
  return `${row.label.padEnd(width)}  ${cell}${row.note}${row.current ? '（目前）' : ''}`.trimEnd();
}

/** The menu's text, one entry per line. Plain text: the view sets it with `textContent`. */
export function menuLines(state: MenuState): MenuLine[] {
  if (state.kind === 'closed') return [];
  const option = (selected: boolean, label: string, row: number): MenuLine => ({ role: selected ? 'selected' : 'option', text: `${selected ? '▶' : ' '} ${label}`, pick: { row, enter: true } });
  if (state.kind === 'home') {
    return [
      { role: 'title', text: MENU_TEXT.homeTitle },
      { role: 'about', text: MENU_TEXT.homeAbout },
      ...MENU_HOME_ITEMS.map((item, i) => option(i === state.item, MENU_TEXT.home[item], i)),
      { role: 'hint', text: MENU_TEXT.homeHint },
    ];
  }
  const heading: MenuLine[] = [
    { role: 'title', text: MENU_TEXT.title },
    { role: 'about', text: MENU_TEXT.about },
  ];
  const back = MENU_TEXT.back(state.viaHome);
  if (state.kind === 'loading') return [...heading, { role: 'info', text: MENU_TEXT.detect.running }];
  if (state.kind === 'failed') return [...heading, { role: 'error', text: state.error }, { role: 'hint', text: `Esc ${back}` }];
  const { data, index } = state;
  // The detection rides on the project line, so the model step's height stays as it was.
  const project = data.projectName === null ? '未綁定專案' : `專案 ${data.projectName}`;
  const detect = state.detect === 'done' && data.warning !== null ? '' : ` · ${MENU_TEXT.detect[state.detect]}`;
  const projectLine: MenuLine = { role: 'info', text: `${project}${detect}` };
  if (state.kind !== 'ready') return [...heading, projectLine, ...conversationLines(state)];
  const error = state.error;
  const rows = data.rows.map((_, i) => option(i === index, modelRowText(data, i, state.efforts[i], i === index), i));
  const { from, to } = rowWindow(index, rows.length);
  // A click on 「還有」 moves the cursor to the nearest row out of sight, which scrolls it in.
  const more = (n: number, text: (n: number) => string, row: number): MenuLine[] => (n > 0 ? [{ role: 'info', text: text(n), pick: { row, enter: false } }] : []);
  return [
    ...heading,
    projectLine,
    ...more(from, MENU_TEXT.above, from - 1),
    ...rows.slice(from, to),
    ...more(rows.length - to, MENU_TEXT.below, to),
    ...(data.warning === null ? [] : [{ role: 'warning', text: data.warning } as const]),
    ...(error === null ? [] : [{ role: 'error', text: error } as const]),
    { role: 'hint', text: MENU_TEXT.modelHint(back) },
  ];
}

/** The conversation step below the project line: the picked model and effort, then its rows, or what it waits for. */
function conversationLines(state: Extract<MenuState, { kind: 'loading-conversations' | 'conversations' | 'busy' }>): MenuLine[] {
  const effort = chosenModel(state)?.effort ?? null;
  const picked: MenuLine = { role: 'info', text: `${state.data.rows[state.index].label}${effort === null ? '' : ` · ${effortLabel(effort)}`}${state.data.rows[state.index].note} · 選擇對話` };
  if (state.kind === 'loading-conversations') return [picked, { role: 'info', text: '讀取對話清單…' }];
  const error = state.kind === 'conversations' ? state.error : null;
  return [
    picked,
    ...state.conv.rows.map((r, i): MenuLine => ({ role: i === state.row ? 'selected' : 'option', text: `${i === state.row ? '▶' : ' '} ${r.label}`, ...(state.kind === 'busy' ? {} : { pick: { row: i, enter: true } }) })),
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

/**
 * Hidden with no lines, else one `div` per line with its role as its class, set with `textContent` only. A line with a
 * `pick` carries it as `data-row` and `data-enter`, which the click-outside listener reads.
 */
export function renderLines(el: HTMLElement, lines: readonly { role: string; text: string; pick?: LinePick }[]): void {
  el.hidden = lines.length === 0;
  el.replaceChildren(
    ...lines.map((line) => {
      const div = document.createElement('div');
      div.className = line.role;
      div.textContent = line.text;
      if (line.pick) {
        div.dataset.row = String(line.pick.row);
        div.dataset.enter = String(line.pick.enter);
      }
      return div;
    }),
  );
}
