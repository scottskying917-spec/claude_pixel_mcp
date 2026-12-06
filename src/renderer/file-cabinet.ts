/**
 * The file cabinet window (M3 D8, D9): which keys open and drive it, its states, and its text. Like the model switch
 * menu it never takes focus or the mouse, so the scene's single keydown handler feeds it every key while it is open.
 * Files show as plain text: the view sets every line with `textContent`, and nothing is rendered as Markdown.
 */
import { CABINET_TEXT } from '../shared/plain-text.ts';
import { CABINET_TABS, type CabinetItem, type CabinetListData, type CabinetReadResult, type CabinetTab, type CabinetViewDump } from '../shared/types.ts';
import { hasModifier, isConfirm, type KeyInput } from './model-switch-menu.ts';

export type CabinetApi = Pick<Window['pixelApi'], 'listCabinet' | 'readCabinetItem'>;
export type CabinetAction = 'left' | 'right' | 'up' | 'down' | 'page-up' | 'page-down' | 'open' | 'escape' | 'back';

/** List rows shown at once; the arrows bring the rest into view. */
export const LIST_ROWS = 10;
/** Lines of an open file shown at once: PageUp and PageDown move by this many. */
export const READ_ROWS = 18;
/** Columns a line of an open file wraps at, a CJK character taking two. Fits the window's width in Consolas. */
export const READ_COLS = 76;

/**
 * What the reading view shows; `loading` waits for the read asked for by key press number `request`. A plugin skill
 * shows its description, wrapped and scrolled like a file's text, since a description can run long.
 */
type Page =
  | { kind: 'loading'; request: number }
  | { kind: 'plugin'; lines: string[]; top: number }
  | { kind: 'text'; title: string; lines: string[]; truncated: boolean; top: number }
  | { kind: 'error'; error: string };

interface Shelf {
  data: CabinetListData;
  tab: CabinetTab;
  /** The selected row of `tab`; 0 on an empty tab. */
  index: number;
}

/**
 * `loading` waits for the list asked for by open number `request`, so a late reply to a closed window is dropped.
 * `reading` keeps the list under it, so going back finds the same row.
 */
export type CabinetState =
  | { kind: 'closed' }
  | { kind: 'loading'; request: number }
  | { kind: 'failed'; error: string }
  | ({ kind: 'list' } & Shelf)
  | ({ kind: 'reading'; item: CabinetItem; page: Page } & Shelf);

/** With the cabinet closed: Enter or Space next to a cabinet tile, standing still. Never a letter (D9). */
export const opensCabinet = (e: KeyInput, atCabinet: boolean): boolean => atCabinet && !e.repeat && !hasModifier(e) && isConfirm(e);

// A Map, so no key can find a prototype entry. `code` catches the key with a Chinese IME on, where `key` reads `Process`.
const MOVES: ReadonlyMap<string, CabinetAction> = new Map([
  ['ArrowLeft', 'left'],
  ['ArrowRight', 'right'],
  ['ArrowUp', 'up'],
  ['ArrowDown', 'down'],
  ['PageUp', 'page-up'],
  ['PageDown', 'page-down'],
]);
const isNamed = (e: KeyInput, name: string) => e.key === name || e.code === name;

/** With the cabinet open: arrows and page keys move, held or not; the other actions take one press each. */
export function cabinetKeyAction(e: KeyInput): CabinetAction | null {
  if (hasModifier(e)) return null;
  const move = MOVES.get(e.key) ?? MOVES.get(e.code);
  if (move) return move;
  if (e.repeat) return null;
  if (isConfirm(e)) return 'open';
  if (isNamed(e, 'Escape')) return 'escape';
  if (isNamed(e, 'Backspace')) return 'back';
  return null;
}

const widthOf = (ch: string) => (ch.codePointAt(0)! >= 0x1100 ? 2 : 1);

/** `text` as screen lines of at most `cols` columns: CRLF or LF ends a line, a tab is four spaces, a CJK character is two columns. */
export function wrapText(text: string, cols: number): string[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = '';
    let width = 0;
    for (const ch of raw.replaceAll('\t', '    ')) {
      const w = widthOf(ch);
      if (width + w > cols) {
        lines.push(line);
        line = '';
        width = 0;
      }
      line += ch;
      width += w;
    }
    lines.push(line);
  }
  return lines;
}

const rowsOf = (shelf: Shelf) => shelf.data.items.filter((item) => item.tab === shelf.tab);
const clamp = (n: number, max: number) => Math.min(Math.max(0, n), Math.max(0, max));

type CabinetEvent =
  | { type: 'open'; request: number }
  | { type: 'listed'; request: number; data: CabinetListData }
  | { type: 'list-failed'; request: number; error: string }
  | { type: 'key'; action: CabinetAction; request: number }
  | { type: 'read'; request: number; result: CabinetReadResult };

function reduce(state: CabinetState, event: CabinetEvent): CabinetState {
  switch (event.type) {
    case 'open':
      return state.kind === 'closed' ? { kind: 'loading', request: event.request } : state;
    case 'listed':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'list', data: event.data, tab: CABINET_TABS[0], index: 0 } : state;
    case 'list-failed':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'failed', error: event.error } : state;
    case 'read': {
      if (state.kind !== 'reading' || state.page.kind !== 'loading' || state.page.request !== event.request) return state;
      const { result } = event;
      const page: Page = result.ok ? { kind: 'text', title: result.title, lines: wrapText(result.content, READ_COLS), truncated: result.truncated, top: 0 } : { kind: 'error', error: result.error };
      return { ...state, page };
    }
    case 'key':
      if (state.kind === 'list') return onListKey(state, event.action, event.request);
      if (state.kind === 'reading') return onReadingKey(state, event.action);
      return state.kind !== 'closed' && event.action === 'escape' ? { kind: 'closed' } : state;
  }
}

function onListKey(state: Extract<CabinetState, { kind: 'list' }>, action: CabinetAction, request: number): CabinetState {
  const rows = rowsOf(state);
  switch (action) {
    case 'escape':
      return { kind: 'closed' };
    case 'left':
    case 'right': {
      const at = CABINET_TABS.indexOf(state.tab);
      const tab = CABINET_TABS[clamp(at + (action === 'right' ? 1 : -1), CABINET_TABS.length - 1)];
      return tab === state.tab ? state : { ...state, tab, index: 0 };
    }
    case 'up':
    case 'down':
      return { ...state, index: clamp(state.index + (action === 'down' ? 1 : -1), rows.length - 1) };
    case 'open': {
      const item = rows[state.index];
      if (!item) return state;
      // A plugin skill is never read: main refuses it anyway, and its body must not reach the renderer (D8).
      const page: Page = item.tab === 'plugins' ? { kind: 'plugin', lines: item.description === null ? [] : wrapText(item.description, READ_COLS), top: 0 } : { kind: 'loading', request };
      return { kind: 'reading', data: state.data, tab: state.tab, index: state.index, item, page };
    }
    default:
      return state;
  }
}

const SCROLL: Partial<Record<CabinetAction, number>> = { up: -1, down: 1, 'page-up': -READ_ROWS, 'page-down': READ_ROWS };

function onReadingKey(state: Extract<CabinetState, { kind: 'reading' }>, action: CabinetAction): CabinetState {
  if (action === 'escape' || action === 'back') return { kind: 'list', data: state.data, tab: state.tab, index: state.index };
  const by = SCROLL[action];
  const { page } = state;
  if (by === undefined || (page.kind !== 'text' && page.kind !== 'plugin')) return state;
  return { ...state, page: { ...page, top: clamp(page.top + by, page.lines.length - READ_ROWS) } };
}

function dumpCabinet(state: CabinetState): CabinetViewDump | null {
  if (state.kind === 'closed') return null;
  const empty: CabinetViewDump = { tab: CABINET_TABS[0], selectedIndex: 0, selectedId: null, viewingId: null, itemCount: 0, error: null, scrollTop: 0 };
  if (state.kind === 'loading') return empty;
  if (state.kind === 'failed') return { ...empty, error: state.error };
  const rows = rowsOf(state);
  const shelf = { ...empty, tab: state.tab, selectedIndex: state.index, selectedId: rows[state.index]?.id ?? null, itemCount: rows.length };
  if (state.kind === 'list') return shelf;
  const { page } = state;
  return { ...shelf, viewingId: state.item.id, error: page.kind === 'error' ? page.error : null, scrollTop: page.kind === 'text' || page.kind === 'plugin' ? page.top : 0 };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs the cabinet window over the IPC; `show` gets every new state. */
export class FileCabinet {
  private readonly api: CabinetApi;
  private readonly show: (state: CabinetState) => void;
  private state: CabinetState = { kind: 'closed' };
  /** Numbers every list and read asked for, so only the newest reply is shown. */
  private requests = 0;

  constructor(api: CabinetApi, show: (state: CabinetState) => void) {
    this.api = api;
    this.show = show;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  /** What `state()` reports: null while closed. */
  dump(): CabinetViewDump | null {
    return dumpCabinet(this.state);
  }

  /** Opens the cabinet and asks main for a fresh list, so it always shows what is on disk now. */
  open(): void {
    if (this.isOpen) return;
    const request = ++this.requests;
    this.dispatch({ type: 'open', request });
    this.api.listCabinet().then(
      (data) => this.dispatch({ type: 'listed', request, data }),
      (error: unknown) => this.dispatch({ type: 'list-failed', request, error: `could not list the cabinet: ${errorText(error)}` }),
    );
  }

  handleKey(e: KeyInput): void {
    const action = cabinetKeyAction(e);
    if (action === null) return;
    const request = ++this.requests;
    this.dispatch({ type: 'key', action, request });
    const { state } = this;
    if (state.kind !== 'reading' || state.page.kind !== 'loading' || state.page.request !== request) return;
    this.api.readCabinetItem(state.item.id).then(
      (result) => this.dispatch({ type: 'read', request, result }),
      (error: unknown) => this.dispatch({ type: 'read', request, result: { ok: false, error: `could not read the item: ${errorText(error)}` } }),
    );
  }

  private dispatch(event: CabinetEvent): void {
    const next = reduce(this.state, event);
    if (next === this.state) return;
    this.state = next;
    this.show(next);
  }
}

export interface CabinetLine {
  role: 'title' | 'tabs' | 'info' | 'path' | 'row' | 'selected' | 'warning' | 'error' | 'text' | 'note' | 'hint';
  text: string;
}

/** One screen line: a line break or tab in a name or description must not make a row or a title taller. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A list row: scope or plugin, name, description. Never a path. */
function rowText(item: CabinetItem): string {
  const owner = item.tab === 'plugins' ? item.plugin : CABINET_TEXT.scopes[item.scope];
  return [owner, item.name, item.description].filter((part) => part !== null).map(oneLine).join(' · ');
}

/** The lines of a scrolled page that fit the window. */
const pageLines = ({ lines, top }: { lines: string[]; top: number }) => lines.slice(top, top + READ_ROWS).map((text): CabinetLine => ({ role: 'text', text }));

function listLines(state: Extract<CabinetState, { kind: 'list' }>): CabinetLine[] {
  const { data, tab, index } = state;
  const rows = rowsOf(state);
  const top = clamp(index - Math.floor(LIST_ROWS / 2), rows.length - LIST_ROWS);
  const shown = rows.slice(top, top + LIST_ROWS).map((item, i): CabinetLine => {
    const selected = top + i === index;
    return { role: selected ? 'selected' : 'row', text: `${selected ? '▶' : ' '} ${rowText(item)}` };
  });
  return [
    { role: 'title', text: CABINET_TEXT.title },
    { role: 'tabs', text: CABINET_TABS.map((t) => (t === tab ? `【${CABINET_TEXT.tabs[t]}】` : CABINET_TEXT.tabs[t])).join('  ') },
    { role: 'info', text: data.projectName === null ? CABINET_TEXT.noProject : CABINET_TEXT.project(data.projectName) },
    ...(data.warnings.length === 0 ? [] : [{ role: 'warning', text: CABINET_TEXT.skipped(data.warnings.length) } as const]),
    ...(rows.length === 0 ? [{ role: 'info', text: CABINET_TEXT.empty } as const] : shown),
    { role: 'hint', text: CABINET_TEXT.listHint },
  ];
}

function readingLines({ item, page }: Extract<CabinetState, { kind: 'reading' }>): CabinetLine[] {
  const title = (text: string): CabinetLine => ({ role: 'title', text: oneLine(text) });
  // Only a page with text offers the scroll keys; one that loads or failed offers only the way back.
  const scrollHint: CabinetLine = { role: 'hint', text: CABINET_TEXT.readHint };
  const backHint: CabinetLine = { role: 'hint', text: CABINET_TEXT.backHint };
  if (item.tab === 'plugins') {
    const about = page.kind === 'plugin' ? pageLines(page) : [];
    return [title(item.name), { role: 'info', text: oneLine(item.plugin) }, ...about, { role: 'note', text: CABINET_TEXT.pluginOnly }, scrollHint];
  }
  const path: CabinetLine = { role: 'path', text: item.displayPath };
  if (page.kind === 'loading') return [title(item.name), path, { role: 'info', text: CABINET_TEXT.loading }, backHint];
  if (page.kind !== 'text') return [title(item.name), path, { role: 'error', text: CABINET_TEXT.readFailed }, backHint];
  return [title(page.title), path, ...(page.truncated ? [{ role: 'note', text: CABINET_TEXT.truncated } as const] : []), ...pageLines(page), scrollHint];
}

/** The window's text, one entry per line. Plain text: the view sets it with `textContent`. */
export function cabinetLines(state: CabinetState): CabinetLine[] {
  switch (state.kind) {
    case 'closed':
      return [];
    case 'loading':
      return [{ role: 'title', text: CABINET_TEXT.title }, { role: 'info', text: CABINET_TEXT.loading }];
    case 'failed':
      return [{ role: 'title', text: CABINET_TEXT.title }, { role: 'error', text: CABINET_TEXT.listFailed }, { role: 'hint', text: CABINET_TEXT.failedHint }];
    case 'list':
      return listLines(state);
    case 'reading':
      return readingLines(state);
  }
}
