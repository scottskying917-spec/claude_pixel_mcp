/**
 * The file cabinet window (M3 D8, D9): which keys open and drive it, its states, and its text. Like the model switch
 * menu it never takes focus, so the scene's single keydown handler feeds it every key while it is open, and a click
 * inside it does nothing.
 * Files show as plain text: the view sets every line with `textContent`, and nothing is rendered as Markdown.
 * Its last tab is the manual (12/9 第 5 點): fixed text from `manual.ts`, read without asking main.
 */
import type { ManualChapter } from '../shared/manual.ts';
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

/** A manual chapter as a row of the manual tab. */
type ManualItem = ManualChapter & { tab: 'manual' };
/** A row of any tab: a file or skill from main, or a manual chapter. */
type ShelfItem = CabinetItem | ManualItem;
/** Main's list with the manual's chapters added. */
type ShelfData = Omit<CabinetListData, 'items'> & { items: ShelfItem[] };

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
  data: ShelfData;
  tab: CabinetTab;
  /** The selected row of `tab`; 0 on an empty tab. */
  index: number;
}

/**
 * `loading` waits for the list asked for by open number `request`, so a late reply to a closed window is dropped, and
 * then shows tab `tab`. `reading` keeps the list under it, so going back finds the same row.
 */
export type CabinetState =
  | { kind: 'closed' }
  | { kind: 'loading'; request: number; tab: CabinetTab }
  | { kind: 'failed'; error: string }
  | ({ kind: 'list' } & Shelf)
  | ({ kind: 'reading'; item: ShelfItem; page: Page } & Shelf);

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
/** Printable ASCII but the space: the letters of a word, a path or a command, kept on one line when they fit. */
const isWordChar = (ch: string) => ch > ' ' && ch <= '~';
/** Closing marks that never start a line: the character before them goes down with them. */
const CLOSERS: ReadonlySet<string> = new Set('。，、；：！？）」』】》…');

/** How many of `chars`, a full line, stay on it when `next` does not fit: a word goes down whole, and so does the character before a closing mark. */
function keptOf(chars: readonly string[], next: string): number {
  let keep = chars.length;
  if (isWordChar(chars[keep - 1]) && (isWordChar(next) || CLOSERS.has(next))) while (keep > 0 && isWordChar(chars[keep - 1])) keep--;
  else if (CLOSERS.has(next)) keep--;
  return keep > 0 ? keep : chars.length;
}

/**
 * `text` as screen lines of at most `cols` columns: CRLF or LF ends a line, a tab is four spaces, a CJK character is two
 * columns. A line breaks between words, at a space it drops, and never right before a closing mark, unless what goes down
 * would not fit either.
 */
export function wrapText(text: string, cols: number): string[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let chars: string[] = [];
    let width = 0;
    for (const ch of raw.replaceAll('\t', '    ')) {
      const w = widthOf(ch);
      if (width + w > cols && chars.length > 0 && ch === ' ') {
        // The space is the break: the next line starts with the next word.
        lines.push(chars.join(''));
        chars = [];
        width = 0;
        continue;
      }
      if (width + w > cols && chars.length > 0) {
        let keep = keptOf(chars, ch);
        const down = (from: number) => chars.slice(from).reduce((n, c) => n + widthOf(c), 0);
        if (down(keep) + w > cols) keep = chars.length;
        lines.push(chars.slice(0, keep).join(''));
        width = down(keep);
        chars = chars.slice(keep);
      }
      chars.push(ch);
      width += w;
    }
    lines.push(chars.join(''));
  }
  return lines;
}

const rowsOf = (shelf: Shelf) => shelf.data.items.filter((item) => item.tab === shelf.tab);
const clamp = (n: number, max: number) => Math.min(Math.max(0, n), Math.max(0, max));

type CabinetEvent =
  | { type: 'open'; request: number; tab: CabinetTab }
  | { type: 'listed'; request: number; data: ShelfData }
  | { type: 'list-failed'; request: number; error: string }
  | { type: 'key'; action: CabinetAction; request: number }
  | { type: 'read'; request: number; result: CabinetReadResult };

function reduce(state: CabinetState, event: CabinetEvent): CabinetState {
  switch (event.type) {
    case 'open':
      return state.kind === 'closed' ? { kind: 'loading', request: event.request, tab: event.tab } : state;
    case 'listed':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'list', data: event.data, tab: state.tab, index: 0 } : state;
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
      // A plugin skill is never read: main refuses it anyway, and its body must not reach the renderer (D8). A manual
      // chapter is here already.
      const page: Page =
        item.tab === 'plugins' ? { kind: 'plugin', lines: item.description === null ? [] : wrapText(item.description, READ_COLS), top: 0 }
        : item.tab === 'manual' ? { kind: 'text', title: item.title, lines: wrapText(item.body, READ_COLS), truncated: false, top: 0 }
        : { kind: 'loading', request };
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
  if (state.kind === 'loading') return { ...empty, tab: state.tab };
  if (state.kind === 'failed') return { ...empty, error: state.error };
  const rows = rowsOf(state);
  const shelf = { ...empty, tab: state.tab, selectedIndex: state.index, selectedId: rows[state.index]?.id ?? null, itemCount: rows.length };
  if (state.kind === 'list') return shelf;
  const { page } = state;
  return { ...shelf, viewingId: state.item.id, error: page.kind === 'error' ? page.error : null, scrollTop: page.kind === 'text' || page.kind === 'plugin' ? page.top : 0 };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs the cabinet window over the IPC; `show` gets every new state, `manual` gives the manual's chapters. */
export class FileCabinet {
  private readonly api: CabinetApi;
  private readonly show: (state: CabinetState) => void;
  private readonly manual: () => readonly ManualChapter[];
  private state: CabinetState = { kind: 'closed' };
  /** Numbers every list and read asked for, so only the newest reply is shown. */
  private requests = 0;

  constructor(api: CabinetApi, show: (state: CabinetState) => void, manual: () => readonly ManualChapter[]) {
    this.api = api;
    this.show = show;
    this.manual = manual;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  /** What `state()` reports: null while closed. */
  dump(): CabinetViewDump | null {
    return dumpCabinet(this.state);
  }

  /**
   * Opens the cabinet on `tab` and asks main for a fresh list, so it always shows what is on disk now. The manual is
   * the office's own text: opened on its tab, the cabinet shows it even when main cannot list the files.
   */
  open(tab: CabinetTab = CABINET_TABS[0]): void {
    if (this.isOpen) return;
    const request = ++this.requests;
    this.dispatch({ type: 'open', request, tab });
    const withManual = (data: CabinetListData) => ({ ...data, items: [...data.items, ...this.manual().map((c): ManualItem => ({ ...c, tab: 'manual' }))] });
    this.api.listCabinet().then(
      (data) => this.dispatch({ type: 'listed', request, data: withManual(data) }),
      (error: unknown) =>
        tab === 'manual'
          ? this.dispatch({ type: 'listed', request, data: withManual({ items: [], projectName: null, warnings: [] }) })
          : this.dispatch({ type: 'list-failed', request, error: `could not list the cabinet: ${errorText(error)}` }),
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
  role: 'title' | 'about' | 'tabs' | 'info' | 'path' | 'row' | 'selected' | 'warning' | 'error' | 'text' | 'note' | 'hint';
  text: string;
}

/** One screen line: a line break or tab in a name or description must not make a row or a title taller. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A list row: scope or plugin, name, description; a manual chapter's title and summary. Never a path. */
function rowText(item: ShelfItem): string {
  if (item.tab === 'manual') return `${item.title} · ${item.summary}`;
  const owner = item.tab === 'plugins' ? item.plugin : CABINET_TEXT.scopes[item.scope];
  return [owner, item.name, item.description].filter((part) => part !== null).map(oneLine).join(' · ');
}

/** The window's own title, and what it is for under it (12/9 第 5 點). */
const heading: readonly CabinetLine[] = [
  { role: 'title', text: CABINET_TEXT.title },
  { role: 'about', text: CABINET_TEXT.about },
];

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
    ...heading,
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
  if (item.tab === 'manual') return [title(item.title), ...(page.kind === 'text' ? pageLines(page) : []), scrollHint];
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
      return [...heading, { role: 'info', text: CABINET_TEXT.loading }];
    case 'failed':
      return [...heading, { role: 'error', text: CABINET_TEXT.listFailed }, { role: 'hint', text: CABINET_TEXT.failedHint }];
    case 'list':
      return listLines(state);
    case 'reading':
      return readingLines(state);
  }
}
