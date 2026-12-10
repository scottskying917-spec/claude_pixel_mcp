/**
 * The 「AI 找我」 log window: which keys open and drive it, its states, and its text. Like the model switch menu it
 * never takes focus or the mouse, so the scene's single keydown handler feeds it every key while it is open.
 * Summaries are plain already (D3); the view still sets every line with `textContent`.
 */
import type { FindMeEntry, LogViewDump, ModelId } from '../shared/types.ts';
import { hasModifier, isConfirm, type KeyInput } from './model-switch-menu.ts';
import { formatClock } from './visuals.ts';

export type LogApi = Pick<Window['pixelApi'], 'listFindMe'>;
export type LogAction = 'up' | 'down' | 'close';

/** `loading` waits for the list asked for by open number `request`, so a late reply to a closed window is dropped. */
export type LogState =
  | { kind: 'closed' }
  /** `pending`: calls pushed while the list was on its way, newest first; main may have read the log before them. */
  | { kind: 'loading'; request: number; pending: FindMeEntry[] }
  | { kind: 'failed'; error: string }
  | { kind: 'ready'; entries: FindMeEntry[]; index: number };

/** As many as `log:list` returns. */
const MAX_ENTRIES = 100;
/** Rows shown at once; the arrows scroll the rest into view. */
export const LOG_ROWS = 8;

/** With the window closed: Enter or Space next to the file icon, standing still. */
export const opensLog = (e: KeyInput, atFile: boolean): boolean => atFile && !e.repeat && !hasModifier(e) && isConfirm(e);

/** With the window open: arrows scroll, held or not; Escape, Enter and Space close it, one press each. */
export function logKeyAction(e: KeyInput): LogAction | null {
  if (hasModifier(e)) return null;
  if (e.key === 'ArrowUp') return 'up';
  if (e.key === 'ArrowDown') return 'down';
  if (e.repeat) return null;
  return e.key === 'Escape' || isConfirm(e) ? 'close' : null;
}

type LogEvent =
  | { type: 'open'; request: number }
  | { type: 'loaded'; request: number; entries: FindMeEntry[] }
  | { type: 'load-failed'; request: number; error: string }
  | { type: 'key'; action: LogAction }
  | { type: 'added'; entry: FindMeEntry };

function reduce(state: LogState, event: LogEvent): LogState {
  switch (event.type) {
    case 'open':
      return state.kind === 'closed' ? { kind: 'loading', request: event.request, pending: [] } : state;
    case 'loaded': {
      if (state.kind !== 'loading' || state.request !== event.request) return state;
      const listed = new Set(event.entries.map((e) => e.id));
      const entries = [...state.pending.filter((e) => !listed.has(e.id)), ...event.entries].slice(0, MAX_ENTRIES);
      return { kind: 'ready', entries, index: 0 };
    }
    case 'load-failed':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'failed', error: event.error } : state;
    case 'key':
      if (state.kind === 'closed') return state;
      if (event.action === 'close') return { kind: 'closed' };
      if (state.kind !== 'ready') return state;
      return { ...state, index: Math.min(Math.max(0, state.index + (event.action === 'down' ? 1 : -1)), Math.max(0, state.entries.length - 1)) };
    case 'added': {
      // Closed: the next list from main has it, since main logs a call before it pushes it. Loading: the list on its
      // way may have been read just before this call was logged, so keep it until the list arrives.
      if (state.kind === 'loading') {
        return state.pending.some((e) => e.id === event.entry.id) ? state : { ...state, pending: [event.entry, ...state.pending] };
      }
      if (state.kind !== 'ready' || state.entries.some((e) => e.id === event.entry.id)) return state;
      const entries = [event.entry, ...state.entries].slice(0, MAX_ENTRIES);
      // The newest stays in view at the top; any other selected row keeps its entry.
      return { kind: 'ready', entries, index: state.index === 0 ? 0 : Math.min(state.index + 1, entries.length - 1) };
    }
  }
}

function dumpLog(state: LogState): LogViewDump | null {
  if (state.kind === 'closed') return null;
  return { count: state.kind === 'ready' ? state.entries.length : 0, selectedIndex: state.kind === 'ready' ? state.index : 0, error: state.kind === 'failed' ? state.error : null };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs the log window over the IPC; `show` gets every new state. */
export class FindMeLogView {
  private readonly api: LogApi;
  private readonly show: (state: LogState) => void;
  private state: LogState = { kind: 'closed' };
  private opens = 0;

  constructor(api: LogApi, show: (state: LogState) => void) {
    this.api = api;
    this.show = show;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  /** What `state()` reports: null while closed. */
  dump(): LogViewDump | null {
    return dumpLog(this.state);
  }

  /** Opens the window and asks main for the newest calls. */
  open(): void {
    if (this.isOpen) return;
    const request = ++this.opens;
    this.dispatch({ type: 'open', request });
    this.api.listFindMe().then(
      (entries) => this.dispatch({ type: 'loaded', request, entries }),
      (error: unknown) => this.dispatch({ type: 'load-failed', request, error: `could not read the log: ${errorText(error)}` }),
    );
  }

  handleKey(e: KeyInput): void {
    const action = logKeyAction(e);
    if (action !== null) this.dispatch({ type: 'key', action });
  }

  /** A call that just came in: on top while the window shows the log. */
  add(entry: FindMeEntry): void {
    this.dispatch({ type: 'added', entry });
  }

  private dispatch(event: LogEvent): void {
    const next = reduce(this.state, event);
    if (next === this.state) return;
    this.state = next;
    this.show(next);
  }
}

export interface LogLine {
  role: 'title' | 'about' | 'info' | 'row' | 'selected' | 'error' | 'hint';
  text: string;
}

/** What the window is for, under its title (12/9 第 5 點). */
export const LOG_ABOUT: LogLine = { role: 'about', text: '角色來找你的紀錄：誰、哪個專案、發生什麼事，最新的在最上面' };

/** The window's text, one entry per line: newest first, at most `LOG_ROWS` rows around the selected one. */
export function logLines(state: LogState, nameOf: (id: ModelId) => string): LogLine[] {
  if (state.kind === 'closed') return [];
  if (state.kind === 'loading') return [{ role: 'title', text: 'AI 找我' }, LOG_ABOUT, { role: 'info', text: '讀取紀錄…' }];
  if (state.kind === 'failed') return [{ role: 'title', text: 'AI 找我' }, LOG_ABOUT, { role: 'error', text: state.error }, { role: 'hint', text: 'Esc 關閉' }];
  const { entries, index } = state;
  const title: LogLine = { role: 'title', text: `AI 找我（${entries.length}）` };
  if (entries.length === 0) return [title, LOG_ABOUT, { role: 'info', text: '還沒有人來找你' }, { role: 'hint', text: 'Esc 關閉' }];
  const top = Math.max(0, Math.min(index - Math.floor(LOG_ROWS / 2), entries.length - LOG_ROWS));
  const rows = entries.slice(top, top + LOG_ROWS).map((e, i): LogLine => {
    const selected = top + i === index;
    const text = [`${formatClock(e.ts)} ${nameOf(e.model)}`, e.project, e.summary].filter((part) => part !== null).join(' · ');
    return { role: selected ? 'selected' : 'row', text: `${selected ? '▶' : ' '} ${text}` };
  });
  return [title, LOG_ABOUT, ...rows, { role: 'hint', text: '↑↓ 捲動 · Esc 關閉' }];
}
