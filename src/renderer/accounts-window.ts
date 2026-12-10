/**
 * The accounts window (12/9 第 4 點): opened from the control panel or the menu's 「新增模型」, one row per account with
 * whether its CLI is installed and logged in. Enter on a row opens a new terminal running the official command (log in,
 * log out, or install Codex), only after a confirm step; the office never sees a password or a token. While the window
 * is open main checks every account again five seconds after each answer, one command at a time, and at once when the
 * player comes back to the office from the terminal or the browser (12/10 第 4 點). Like the other
 * windows it never takes focus or the mouse: the scene feeds it every key while it is open.
 */
import { ACCOUNTS, ACCOUNT_IDS, DEFAULT_CONTROLLER_ORDER, actionFor, type AccountAction, type AccountId, type AccountStatus } from '../shared/accounts.ts';
import type { AccountsWindowDump } from '../shared/types.ts';
import { hasModifier, isConfirm, type KeyInput } from './model-switch-menu.ts';

export type AccountsApi = Pick<Window['pixelApi'], 'checkAccounts' | 'runAccountAction'>;
export type AccountsAction = 'up' | 'down' | 'confirm' | 'close';

/** How long after an answer the window asks again. */
export const RECHECK_MS = 5_000;

export const ACCOUNTS_TEXT = {
  title: '模型帳號',
  about: '登入 Claude、Gemini（agy）、ChatGPT（Codex）、Grok。登入在新的終端機和瀏覽器完成，辦公室不碰帳號密碼。',
  loading: '檢查各家的登入狀態…',
  failed: (error: string) => `讀不到登入狀態：${error}`,
  notInstalled: '沒有安裝',
  installCodex: '沒有安裝 → Enter 安裝',
  loggedIn: (usedFor: string) => `已登入 · 可用在：${usedFor}`,
  loggedOut: '未登入 → Enter 登入',
  unknown: '讀不到登入狀態 → Enter 開終端機登入',
  nobody: '還沒有登入任何能當主控的模型：先登入 Claude、Gemini 或 ChatGPT 其中一個',
  confirm: {
    login: (command: string) => `要開新的終端機執行 ${command} 嗎？在終端機和瀏覽器完成登入。`,
    logout: (command: string) => `要開新的終端機執行 ${command} 登出嗎？`,
    install: (command: string) => `要開新的終端機執行 ${command} 安裝 Codex 嗎？`,
  } as Readonly<Record<AccountAction, (command: string) => string>>,
  opened: {
    login: '已開新的終端機：在終端機和瀏覽器完成登入，登入後這裡會自動更新',
    logout: '已開新的終端機登出：登出後這裡會自動更新',
    install: '已開新的終端機安裝 Codex：裝好後這裡會自動更新，再按 Enter 登入',
  } as Readonly<Record<AccountAction, string>>,
  noLogout: '已登入。agy 沒有登出指令：要換帳號，請在 agy 裡登出',
  nowLoggedIn: (id: AccountId) => `${ACCOUNTS[id].name} 已登入，${id === 'grok' ? '可以在分工板的 X 研究用它' : '可以在 M 選單選它當主控'}`,
  busy: '開終端機中…',
  hint: '↑↓ 選擇 · Enter 執行 · Esc 關閉',
  confirmHint: 'Enter 確定 · Esc 返回',
  closeHint: 'Esc 關閉',
} as const;

interface View {
  statuses: AccountStatus[];
  /** Index into `ACCOUNT_IDS`. */
  row: number;
  notice: string | null;
  error: string | null;
  /** Answers since the window opened. */
  checks: number;
}

/** `loading` waits for the first answer; `confirm` asks before a terminal opens; `busy` waits for it and ignores every key. */
export type AccountsState =
  | { kind: 'closed' }
  | { kind: 'loading' }
  | { kind: 'failed'; error: string }
  | ({ kind: 'list' } & View)
  | ({ kind: 'confirm'; action: AccountAction } & View)
  | ({ kind: 'busy'; action: AccountAction; request: number } & View);

type AccountsEvent =
  | { type: 'open' }
  | { type: 'checked'; statuses: AccountStatus[] }
  | { type: 'check-failed'; error: string }
  | { type: 'key'; action: AccountsAction; request: number }
  | { type: 'done'; request: number; result: { ok: true } | { ok: false; error: string } };

const ARROWS: ReadonlyMap<string, AccountsAction> = new Map([
  ['ArrowUp', 'up'],
  ['ArrowDown', 'down'],
]);

/** Arrows move, held or not; Enter or Space acts and Escape closes or steps back, one press each. */
export function accountsKeyAction(e: KeyInput): AccountsAction | null {
  if (hasModifier(e)) return null;
  const arrow = ARROWS.get(e.key) ?? ARROWS.get(e.code);
  if (arrow) return arrow;
  if (e.repeat) return null;
  if (isConfirm(e)) return 'confirm';
  return e.key === 'Escape' || e.code === 'Escape' ? 'close' : null;
}

/** With every window closed: Enter or Space beside the control panel opens it. */
export const opensAccounts = (e: KeyInput, atConsole: boolean): boolean => atConsole && !e.repeat && !hasModifier(e) && isConfirm(e);

const view = ({ statuses, row, notice, error, checks }: View): View => ({ statuses, row, notice, error, checks });
const statusOf = (v: View): AccountStatus => v.statuses.find((s) => s.id === ACCOUNT_IDS[v.row])!;

/** The notice for an account that a new answer shows logged in where the last did not. */
function newLogin(before: readonly AccountStatus[], after: readonly AccountStatus[]): string | null {
  const id = after.find((s) => s.login === 'logged_in' && before.find((b) => b.id === s.id)?.login !== 'logged_in')?.id;
  return id === undefined ? null : ACCOUNTS_TEXT.nowLoggedIn(id);
}

function reduce(state: AccountsState, event: AccountsEvent): AccountsState {
  switch (event.type) {
    case 'open':
      return state.kind === 'closed' ? { kind: 'loading' } : state;
    case 'checked': {
      if (state.kind === 'closed') return state;
      // A first answer, or one after a failed first check: the list.
      if (state.kind === 'loading' || state.kind === 'failed') return { kind: 'list', statuses: event.statuses, row: 0, notice: null, error: null, checks: 1 };
      const notice = newLogin(state.statuses, event.statuses) ?? state.notice;
      return { ...state, statuses: event.statuses, notice, checks: state.checks + 1 };
    }
    case 'check-failed':
      return state.kind === 'loading' ? { kind: 'failed', error: event.error } : state;
    case 'done':
      if (state.kind !== 'busy' || state.request !== event.request) return state;
      return { kind: 'list', ...view(state), ...(event.result.ok ? { notice: ACCOUNTS_TEXT.opened[state.action], error: null } : { notice: null, error: event.result.error }) };
    case 'key':
      return onKey(state, event.action, event.request);
  }
}

function onKey(state: AccountsState, action: AccountsAction, request: number): AccountsState {
  switch (state.kind) {
    case 'closed':
    case 'busy':
      return state;
    case 'loading':
    case 'failed':
      return action === 'close' ? { kind: 'closed' } : state;
    case 'confirm':
      if (action === 'confirm') return { kind: 'busy', ...view(state), action: state.action, request };
      return action === 'close' ? { kind: 'list', ...view(state) } : state;
    case 'list':
      break;
  }
  if (action === 'close') return { kind: 'closed' };
  if (action === 'up' || action === 'down') return { ...state, row: (state.row + (action === 'down' ? 1 : ACCOUNT_IDS.length - 1)) % ACCOUNT_IDS.length, notice: null, error: null };
  const status = statusOf(state);
  const next = actionFor(status);
  if (next !== null) return { kind: 'confirm', ...view(state), action: next, notice: null, error: null };
  // Nothing to open: a missing CLI the office does not install, or agy logged in.
  return { ...state, error: null, notice: status.installed ? ACCOUNTS_TEXT.noLogout : ACCOUNTS[status.id].installHint };
}

function dumpAccounts(state: AccountsState): AccountsWindowDump | null {
  if (state.kind === 'closed') return null;
  if (state.kind === 'loading' || state.kind === 'failed') {
    return { step: state.kind, row: null, accounts: [], action: null, checks: 0, notice: null, error: state.kind === 'failed' ? state.error : null };
  }
  return {
    step: state.kind,
    row: ACCOUNT_IDS[state.row],
    accounts: state.statuses.map(({ id, installed, login }) => ({ id, installed, login })),
    action: state.kind === 'list' ? null : state.action,
    checks: state.checks,
    notice: state.notice,
    error: state.error,
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface Timer {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const windowTimer: Timer = { set: (run, ms) => window.setTimeout(run, ms), clear: (handle) => window.clearTimeout(handle as number) };

/** Runs the window over the IPC; `show` gets every new state. */
export class AccountsWindow {
  private readonly api: AccountsApi;
  private readonly show: (state: AccountsState) => void;
  private readonly timer: Timer;
  private state: AccountsState = { kind: 'closed' };
  private requests = 0;
  /** Numbers each opening, so a check answered after a close (or for an earlier opening) is dropped. */
  private opening = 0;
  /** The timer of the next check; null while a check runs (or the window is closed). */
  private pending: unknown = null;

  constructor(api: AccountsApi, show: (state: AccountsState) => void, timer: Timer = windowTimer) {
    this.api = api;
    this.show = show;
    this.timer = timer;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  dump(): AccountsWindowDump | null {
    return dumpAccounts(this.state);
  }

  open(): void {
    if (this.isOpen) return;
    this.dispatch({ type: 'open' });
    this.check(++this.opening);
  }

  handleKey(e: KeyInput): void {
    const action = accountsKeyAction(e);
    if (action === null) return;
    const request = ++this.requests;
    this.dispatch({ type: 'key', action, request });
    const { state } = this;
    if (state.kind === 'closed') {
      this.timer.clear(this.pending);
      this.pending = null;
      return;
    }
    if (state.kind !== 'busy' || state.request !== request) return;
    this.api.runAccountAction(ACCOUNT_IDS[state.row], state.action).then(
      (result) => this.dispatch({ type: 'done', request, result }),
      (error: unknown) => this.dispatch({ type: 'done', request, result: { ok: false, error: errorText(error) } }),
    );
  }

  /**
   * The office window got the focus back (the player is done in the terminal or the browser): while open, asks now
   * instead of at the next timer. A check already under way is enough.
   */
  recheckNow(): void {
    if (!this.isOpen || this.pending === null) return;
    this.timer.clear(this.pending);
    this.check(this.opening);
  }

  /** Asks main, then again `RECHECK_MS` after the answer while this opening lasts. */
  private check(opening: number): void {
    this.pending = null;
    const again = () => {
      if (opening === this.opening && this.isOpen) this.pending = this.timer.set(() => this.check(opening), RECHECK_MS);
    };
    this.api.checkAccounts().then(
      (statuses) => {
        if (opening !== this.opening) return;
        this.dispatch({ type: 'checked', statuses });
        again();
      },
      (error: unknown) => {
        if (opening !== this.opening) return;
        this.dispatch({ type: 'check-failed', error: errorText(error) });
        again();
      },
    );
  }

  private dispatch(event: AccountsEvent): void {
    const next = reduce(this.state, event);
    if (next === this.state) return;
    if (next.kind === 'closed') this.opening++;
    this.state = next;
    this.show(next);
  }
}

// ---- Text ----

export interface AccountsLine {
  role: string;
  text: string;
}

function rowText(status: AccountStatus): string {
  if (!status.installed) return status.id === 'codex' ? ACCOUNTS_TEXT.installCodex : ACCOUNTS_TEXT.notInstalled;
  if (status.login === 'logged_in') return ACCOUNTS_TEXT.loggedIn(ACCOUNTS[status.id].usedFor);
  return status.login === 'logged_out' ? ACCOUNTS_TEXT.loggedOut : ACCOUNTS_TEXT.unknown;
}

const HEADING: AccountsLine[] = [
  { role: 'title', text: ACCOUNTS_TEXT.title },
  { role: 'about', text: ACCOUNTS_TEXT.about },
];

/** The window's text, one entry per line. Plain text: the view sets it with `textContent`. */
export function accountsLines(state: AccountsState): AccountsLine[] {
  switch (state.kind) {
    case 'closed':
      return [];
    case 'loading':
      return [...HEADING, { role: 'info', text: ACCOUNTS_TEXT.loading }];
    case 'failed':
      return [...HEADING, { role: 'error', text: ACCOUNTS_TEXT.failed(state.error) }, { role: 'hint', text: ACCOUNTS_TEXT.closeHint }];
    default:
      break;
  }
  const selected = ACCOUNT_IDS[state.row];
  const rows = ACCOUNT_IDS.map((id): AccountsLine => {
    const status = state.statuses.find((s) => s.id === id)!;
    const on = id === selected;
    return { role: on ? 'selected' : status.login === 'logged_in' ? 'row' : 'row muted', text: `${on ? '▶' : ' '} ${ACCOUNTS[id].name}：${rowText(status)}` };
  });
  const nobody = DEFAULT_CONTROLLER_ORDER.every((id) => state.statuses.find((s) => s.id === id)?.login !== 'logged_in');
  if (state.kind === 'confirm' || state.kind === 'busy') {
    const command = ACCOUNTS[selected].actions[state.action]!;
    return [
      ...HEADING,
      ...rows,
      { role: 'notice', text: ACCOUNTS_TEXT.confirm[state.action](command) },
      { role: 'hint', text: state.kind === 'busy' ? ACCOUNTS_TEXT.busy : ACCOUNTS_TEXT.confirmHint },
    ];
  }
  return [
    ...HEADING,
    ...rows,
    ...(nobody ? [{ role: 'info', text: ACCOUNTS_TEXT.nobody }] : []),
    ...(state.notice === null ? [] : [{ role: 'notice', text: state.notice }]),
    ...(state.error === null ? [] : [{ role: 'error', text: state.error }]),
    { role: 'hint', text: ACCOUNTS_TEXT.hint },
  ];
}
