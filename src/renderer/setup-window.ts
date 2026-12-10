/**
 * The one-click setup window (12/9 第 1 點 S4): which keys drive it, its states, and its text. Like the workflow board
 * it never takes focus or the mouse, so the scene's single keydown handler feeds it every key while it is open. Every
 * write asks twice: Enter on the items shows the files it will change, and only a second Enter writes them. Main does
 * the reading and writing; the window only asks over IPC, naming items, never a file.
 */
import { CODEX_HOOK_EVENTS, HOOK_EVENTS } from '../shared/hook-snippet.ts';
import type { SetupData, SetupFileId, SetupItem, SetupItemId, SetupResult } from '../shared/setup.ts';
import type { StatuslineShell } from '../shared/statusline.ts';
import type { SetupWindowDump } from '../shared/types.ts';
import { hasModifier, type KeyInput } from './model-switch-menu.ts';

export type SetupApi = Pick<Window['pixelApi'], 'getSetup' | 'installSetup' | 'removeSetup' | 'dismissSetup'>;
export type SetupAction = 'up' | 'down' | 'toggle' | 'confirm' | 'close';
export type SetupOp = 'install' | 'remove';

/** The cursor's rows: one per item, then the three actions. */
export type SetupRow = SetupItemId | SetupOp | 'later';
const ACTIONS: readonly SetupRow[] = ['install', 'remove', 'later'];

const ITEM_NAMES: Readonly<Record<SetupItemId, string>> = { hooks: 'Claude Code hook', statusline: 'Claude Code 狀態列', agy: 'agy hook', codex: 'Codex hook' };
const ITEM_FILE: Readonly<Record<SetupItemId, SetupFileId>> = { hooks: 'claudeSettings', statusline: 'claudeSettings', agy: 'agyHooks', codex: 'codexHooks' };

export const SETUP_TEXT = {
  title: '模型 hook 設定',
  about: '讓辦公室看得到 Claude Code、agy 和 Codex 在做什麼。寫入前會先備份，只加辦公室自己的設定。',
  loading: '讀取設定…',
  unavailable: '從原始碼執行時不提供模型 hook 設定，請用 npm run hook-snippet',
  actions: { install: '寫入勾選的項目', remove: '全部拿掉', later: '以後再說' } as Readonly<Record<SetupOp | 'later', string>>,
  nothingChecked: '沒有勾選要寫入的項目',
  nothingToRemove: '設定裡沒有辦公室的東西可以拿掉',
  confirmInstall: '要寫入這些檔案（會先備份）：',
  confirmRemove: '要從這些檔案拿掉辦公室的設定（會先備份）：',
  confirmShell: (shell: StatuslineShell) => `狀態列會用 ${shell === 'bash' ? 'Git Bash' : 'PowerShell'} 執行（Claude Code 會用的 shell）`,
  installed: (names: string) => `已寫入：${names}`,
  removed: (names: string) => `已拿掉：${names}`,
  unchanged: '沒有改任何設定',
  backup: (path: string) => `備份：${path}`,
  restart: '重新開 Claude Code／agy／Codex 之後生效',
  /** Codex skips a new hook until the user trusts it (https://learn.chatgpt.com/docs/hooks.md); the office never does it for them. */
  codexTrust: '到 Codex 裡輸入 /hooks，把 Pixel Office 的 hook 設成信任（Codex 規定新的 hook 要先信任才會執行）',
  busy: '寫入中…',
  hint: '↑↓ 選擇 · 空白鍵 勾選 · Enter 執行 · Esc 關閉',
  confirmHint: { install: 'Enter 確定寫入 · Esc 返回', remove: 'Enter 確定拿掉 · Esc 返回' } as Readonly<Record<SetupOp, string>>,
  closeHint: 'Esc 關閉',
} as const;

/** What one item says now and what a write would do, with the files as the user knows them. */
export function itemText(item: SetupItem, files: Record<SetupFileId, string>): string {
  const file = files[ITEM_FILE[item.id]];
  switch (item.status) {
    case 'not-installed':
      return item.id === 'agy' ? '沒有安裝 agy' : item.id === 'codex' ? `沒有安裝 Codex（沒有 ${file.replace(/[\\/]hooks\.json$/, '')}）` : '還沒用過 Claude Code（沒有 ~/.claude）';
    case 'unreadable':
      return `讀不懂 ${file}（${item.reason}），不會改它`;
    case 'unsupported':
      return item.id === 'codex' ? (item.reason ?? '') : `${item.reason}：請把辦公室裝到別的資料夾`;
    case 'missing':
      return item.id === 'agy' ? `未設定 → 加入 pixel-office 區塊到 ${file}` : `未設定 → 加入 ${(item.id === 'codex' ? CODEX_HOOK_EVENTS : HOOK_EVENTS).length} 個事件到 ${file}`;
    case 'partial':
      return `缺 ${item.missingEvents.length} 個事件 → 補上`;
    case 'installed':
      return '已設定';
    case 'stale':
      return '和現在的安裝不一致 → 改成現在的寫法';
    case 'none':
      return '沒有狀態列 → 裝辦公室的（顯示模型和額度，並記錄 Opus 額度）';
    case 'ours':
      return '已設定（辦公室的狀態列）';
    case 'wrapped':
      return '已設定（照樣顯示你原本的狀態列，並記錄額度）';
    case 'other':
      return '你的狀態列沒有記錄額度 → 包起來：照樣顯示原本的內容，並記錄額度';
    case 'other-has-quota':
      return '你的狀態列已經會記錄額度，不用改（勾選的話會包起來）';
    case 'disabled':
      return '你停用了它（"enabled": false），不用改（勾選的話只把路徑改成現在的位置，仍然停用）';
  }
}

interface View {
  data: SetupData;
  /** Index into `rowsOf(data)`. */
  row: number;
  checked: SetupItemId[];
  error: string | null;
  /** The last write and what it was. */
  last: { op: SetupOp; result: SetupResult } | null;
}

/**
 * `loading` waits for the state asked for by request number `request`; `confirm` shows the files a write would change
 * and waits for a second Enter; `busy` waits for the write and ignores every key, so the reply always finds it.
 */
export type SetupState =
  | { kind: 'closed' }
  | { kind: 'loading'; request: number }
  | { kind: 'failed'; error: string }
  | ({ kind: 'ready' } & View)
  | ({ kind: 'confirm'; op: SetupOp } & View)
  | ({ kind: 'busy'; op: SetupOp; request: number } & View);

const rowsOf = (data: SetupData): SetupRow[] => [...data.items.map((i) => i.id), ...ACTIONS];
const rowOf = (v: View): SetupRow => rowsOf(v.data)[v.row];
const itemOf = (v: View, id: SetupItemId) => v.data.items.find((i) => i.id === id)!;
const isItem = (row: SetupRow): row is SetupItemId => !ACTIONS.includes(row);
const suggested = (data: SetupData) => data.items.filter((i) => i.suggested).map((i) => i.id);

/** The checked items a write would change. */
export const toInstall = (v: Pick<View, 'data' | 'checked'>): SetupItemId[] => v.data.items.filter((i) => i.installable && v.checked.includes(i.id)).map((i) => i.id);
const toRemove = (v: Pick<View, 'data'>): SetupItemId[] => v.data.items.filter((i) => i.removable).map((i) => i.id);

/** Each file a write would change, and which items change in it: the confirm step's list. */
export function filesFor(v: Pick<View, 'data' | 'checked'>, op: SetupOp): string[] {
  const ids = op === 'install' ? toInstall(v) : toRemove(v);
  const files = [...new Set(ids.map((id) => ITEM_FILE[id]))];
  return files.map((f) => `${v.data.files[f]}（${ids.filter((id) => ITEM_FILE[id] === f).map((id) => ITEM_NAMES[id]).join('、')}）`);
}

// A Map, so no key can find a prototype entry. `code` catches the key with a Chinese IME on, where `key` reads `Process`.
const MOVES: ReadonlyMap<string, SetupAction> = new Map([
  ['ArrowUp', 'up'],
  ['ArrowDown', 'down'],
]);

/** Arrows move, held or not; Space checks, Enter acts, Escape closes or steps back, one press each. */
export function setupKeyAction(e: KeyInput): SetupAction | null {
  if (hasModifier(e)) return null;
  const move = MOVES.get(e.key) ?? MOVES.get(e.code);
  if (move) return move;
  if (e.repeat) return null;
  if (e.key === ' ' || e.code === 'Space') return 'toggle';
  if (e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter') return 'confirm';
  if (e.key === 'Escape' || e.code === 'Escape') return 'close';
  return null;
}

type SetupEvent =
  | { type: 'open'; request: number }
  | { type: 'loaded'; request: number; data: SetupData }
  | { type: 'load-failed'; request: number; error: string }
  | { type: 'key'; action: SetupAction; request: number }
  | { type: 'done'; request: number; result: SetupResult };

const viewOf = (data: SetupData): View => ({ data, row: 0, checked: suggested(data), error: null, last: null });
const view = ({ data, row, checked, error, last }: View): View => ({ data, row, checked, error, last });

function reduce(state: SetupState, event: SetupEvent): SetupState {
  switch (event.type) {
    case 'open':
      return state.kind === 'closed' ? { kind: 'loading', request: event.request } : state;
    case 'loaded':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'ready', ...viewOf(event.data) } : state;
    case 'load-failed':
      return state.kind === 'loading' && state.request === event.request ? { kind: 'failed', error: event.error } : state;
    case 'done':
      if (state.kind !== 'busy' || state.request !== event.request) return state;
      return { kind: 'ready', ...view(state), data: event.result.data, checked: suggested(event.result.data), last: { op: state.op, result: event.result } };
    case 'key':
      if (state.kind === 'ready') return onKey(state, event.action);
      if (state.kind === 'confirm') {
        if (event.action === 'confirm') return { kind: 'busy', ...view(state), op: state.op, request: event.request };
        return event.action === 'close' ? { kind: 'ready', ...view(state) } : state;
      }
      return (state.kind === 'failed' || state.kind === 'loading') && event.action === 'close' ? { kind: 'closed' } : state;
  }
}

function onKey(state: Extract<SetupState, { kind: 'ready' }>, action: SetupAction): SetupState {
  if (action === 'close' || !state.data.available) return action === 'close' || action === 'confirm' ? { kind: 'closed' } : state;
  const rows = rowsOf(state.data);
  const row = rowOf(state);
  switch (action) {
    case 'up':
    case 'down':
      return { ...state, row: Math.min(rows.length - 1, Math.max(0, state.row + (action === 'down' ? 1 : -1))) };
    case 'toggle':
      if (!isItem(row)) return onKey(state, 'confirm');
      if (!itemOf(state, row).installable) return state;
      return { ...state, error: null, checked: state.checked.includes(row) ? state.checked.filter((id) => id !== row) : [...state.checked, row] };
    case 'confirm': {
      if (row === 'later') return { kind: 'closed' };
      const op: SetupOp = row === 'remove' ? 'remove' : 'install';
      const empty = op === 'install' ? toInstall(state).length === 0 : toRemove(state).length === 0;
      if (empty) return { ...state, error: op === 'install' ? SETUP_TEXT.nothingChecked : SETUP_TEXT.nothingToRemove };
      return { kind: 'confirm', ...view(state), error: null, op };
    }
  }
}

function dumpSetup(state: SetupState): SetupWindowDump | null {
  if (state.kind === 'closed') return null;
  const empty: SetupWindowDump = { step: state.kind === 'loading' ? 'loading' : 'failed', available: false, row: null, items: [], op: null, files: [], changed: [], backups: [], errors: [], error: null };
  if (state.kind === 'loading') return empty;
  if (state.kind === 'failed') return { ...empty, error: state.error };
  const op = state.kind === 'ready' ? null : state.op;
  return {
    step: state.kind === 'ready' ? 'items' : state.kind,
    available: state.data.available,
    row: state.data.available ? rowOf(state) : null,
    items: state.data.items.map((i) => ({ id: i.id, status: i.status, checked: state.checked.includes(i.id), installable: i.installable, removable: i.removable })),
    op,
    files: op === null ? [] : filesFor(state, op),
    changed: state.last?.result.changed ?? [],
    backups: state.last?.result.backups ?? [],
    errors: state.last?.result.errors ?? [],
    error: state.error,
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs the window over the IPC; `show` gets every new state. */
export class SetupWindow {
  private readonly api: SetupApi;
  private readonly show: (state: SetupState) => void;
  private state: SetupState = { kind: 'closed' };
  /** Numbers every request, so only the newest reply is taken. */
  private requests = 0;

  constructor(api: SetupApi, show: (state: SetupState) => void) {
    this.api = api;
    this.show = show;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  /** What `state()` reports: null while closed. */
  dump(): SetupWindowDump | null {
    return dumpSetup(this.state);
  }

  /** Opens on a fresh read from main. */
  open(): void {
    if (this.isOpen) return;
    const request = ++this.requests;
    this.dispatch({ type: 'open', request });
    this.api.getSetup().then(
      (data) => this.dispatch({ type: 'loaded', request, data }),
      (error: unknown) => this.dispatch({ type: 'load-failed', request, error: `could not read the settings: ${errorText(error)}` }),
    );
  }

  handleKey(e: KeyInput): void {
    const action = setupKeyAction(e);
    if (action === null) return;
    const before = this.state;
    const request = ++this.requests;
    this.dispatch({ type: 'key', action, request });
    const { state } = this;
    // Closed with the items on screen: main remembers the state, so the window opens by itself only once it changes.
    if (state.kind === 'closed' && before.kind === 'ready') void this.api.dismissSetup().catch(() => undefined);
    if (state.kind !== 'busy' || state.request !== request) return;
    const call = state.op === 'install' ? this.api.installSetup(toInstall(state)) : this.api.removeSetup();
    call.then(
      (result) => this.dispatch({ type: 'done', request, result }),
      (error: unknown) => this.dispatch({ type: 'done', request, result: { data: state.data, changed: [], backups: [], errors: [errorText(error)] } }),
    );
  }

  private dispatch(event: SetupEvent): void {
    const next = reduce(this.state, event);
    if (next === this.state) return;
    this.state = next;
    this.show(next);
  }
}

// ---- Text ----

export interface SetupLine {
  role: string;
  text: string;
}

/**
 * One item: the cursor, its check box (`[-]`: nothing to install), its name and what it says. No padded columns:
 * Consolas and the CJK font are not two to one wide, so they would not line up.
 */
function itemLine(v: View, item: SetupItem, selected: boolean): SetupLine {
  const box = !item.installable ? '[-]' : v.checked.includes(item.id) ? '[x]' : '[ ]';
  return { role: selected ? 'selected' : item.installable ? 'row' : 'row muted', text: `${selected ? '▶' : ' '} ${box} ${ITEM_NAMES[item.id]}：${itemText(item, v.data.files)}` };
}

/** What the last write did, in a few lines. */
function resultLines({ op, result }: NonNullable<View['last']>): SetupLine[] {
  const names = result.changed.map((id) => ITEM_NAMES[id]).join('、');
  return [
    ...(result.changed.length > 0 ? [{ role: 'notice', text: op === 'install' ? SETUP_TEXT.installed(names) : SETUP_TEXT.removed(names) }] : result.errors.length === 0 ? [{ role: 'notice', text: SETUP_TEXT.unchanged }] : []),
    ...result.backups.map((b) => ({ role: 'info', text: SETUP_TEXT.backup(b) })),
    ...result.errors.map((e) => ({ role: 'error', text: e })),
    ...(result.changed.length > 0 ? [{ role: 'notice', text: SETUP_TEXT.restart }] : []),
  ];
}

const HEADING: SetupLine[] = [
  { role: 'title', text: SETUP_TEXT.title },
  { role: 'about', text: SETUP_TEXT.about },
];

/** The window's text, one entry per line. Plain text: the view sets it with `textContent`. */
export function setupLines(state: SetupState): SetupLine[] {
  switch (state.kind) {
    case 'closed':
      return [];
    case 'loading':
      return [...HEADING, { role: 'info', text: SETUP_TEXT.loading }];
    case 'failed':
      return [...HEADING, { role: 'error', text: state.error }, { role: 'hint', text: SETUP_TEXT.closeHint }];
    default:
      break;
  }
  if (!state.data.available) return [...HEADING, { role: 'info', text: SETUP_TEXT.unavailable }, { role: 'hint', text: SETUP_TEXT.closeHint }];
  if (state.kind === 'confirm' || state.kind === 'busy') {
    return [
      ...HEADING,
      { role: 'info', text: state.op === 'install' ? SETUP_TEXT.confirmInstall : SETUP_TEXT.confirmRemove },
      ...filesFor(state, state.op).map((f) => ({ role: 'row', text: `  ・${f}` })),
      ...(state.op === 'install' && state.data.shell !== null && toInstall(state).includes('statusline') ? [{ role: 'info', text: SETUP_TEXT.confirmShell(state.data.shell) }] : []),
      { role: 'hint', text: state.kind === 'busy' ? SETUP_TEXT.busy : SETUP_TEXT.confirmHint[state.op] },
    ];
  }
  const row = rowOf(state);
  return [
    ...HEADING,
    ...state.data.items.map((item) => itemLine(state, item, item.id === row)),
    ...ACTIONS.map((a) => ({ role: a === row ? 'selected' : 'row', text: `${a === row ? '▶' : ' '} ${SETUP_TEXT.actions[a as SetupOp | 'later']}` })),
    ...(state.error === null ? [] : [{ role: 'error', text: state.error }]),
    ...(state.last === null ? [] : resultLines(state.last)),
    ...(state.data.items.some((i) => i.id === 'codex' && i.status === 'installed') ? [{ role: 'notice', text: SETUP_TEXT.codexTrust }] : []),
    { role: 'hint', text: SETUP_TEXT.hint },
  ];
}
