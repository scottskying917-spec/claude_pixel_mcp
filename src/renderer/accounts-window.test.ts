import { describe, expect, it } from 'vitest';
import type { AccountAction, AccountId, AccountStatus, LoginState } from '../shared/accounts.ts';
import { dismiss } from './click-outside.ts';
import { ACCOUNTS_TEXT, AccountsWindow, RECHECK_MS, accountsKeyAction, accountsLines, opensAccounts, type AccountsState, type Timer } from './accounts-window.ts';
import type { KeyInput } from './model-switch-menu.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });
const flush = () => new Promise<void>((done) => setTimeout(done, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

const status = (id: AccountId, installed: boolean, login: LoginState): AccountStatus => ({ id, installed, login });
/** Claude logged out, agy logged in, Codex missing, Grok unknown. */
const FIRST = [status('claude', true, 'logged_out'), status('agy', true, 'logged_in'), status('codex', false, 'unknown'), status('grok', true, 'unknown')];

/** A window over a fake IPC and a timer the test fires by hand. */
function setup() {
  const checks: ReturnType<typeof deferred<AccountStatus[]>>[] = [];
  const runs: { id: AccountId; action: AccountAction; reply: ReturnType<typeof deferred<{ ok: true } | { ok: false; error: string }>> }[] = [];
  const timers: { run: () => void; ms: number; cleared: boolean }[] = [];
  const timer: Timer = {
    set: (run, ms) => (timers.push({ run, ms, cleared: false }), timers.length - 1),
    clear: (handle) => {
      if (typeof handle === 'number') timers[handle].cleared = true;
    },
  };
  const shown: AccountsState[] = [];
  const win = new AccountsWindow(
    {
      checkAccounts: () => {
        const d = deferred<AccountStatus[]>();
        checks.push(d);
        return d.promise;
      },
      runAccountAction: (id, action) => {
        const reply = deferred<{ ok: true } | { ok: false; error: string }>();
        runs.push({ id, action, reply });
        return reply.promise;
      },
    },
    (state) => shown.push(state),
    timer,
  );
  const press = (k: string) => win.handleKey(key(k));
  const lines = () => accountsLines(shown.at(-1)!);
  /** Fires the newest timer that is still set. */
  const tick = () => {
    const live = timers.filter((t) => !t.cleared);
    const t = live.at(-1)!;
    t.cleared = true;
    t.run();
  };
  return { win, checks, runs, timers, shown, press, lines, tick };
}

async function opened(statuses = FIRST) {
  const t = setup();
  t.win.open();
  t.checks[0].resolve(statuses);
  await flush();
  return t;
}

describe('keys', () => {
  it('opens with Enter or Space beside the control panel only, never held or with a modifier', () => {
    expect(opensAccounts(key('Enter'), true)).toBe(true);
    expect(opensAccounts(key(' '), true)).toBe(true);
    expect(opensAccounts(key('Enter'), false)).toBe(false);
    expect(opensAccounts(key('Enter', { repeat: true }), true)).toBe(false);
    expect(opensAccounts(key('Enter', { ctrlKey: true }), true)).toBe(false);
  });

  it('maps arrows (held too), Enter and Esc; nothing else', () => {
    expect(accountsKeyAction(key('ArrowDown', { repeat: true }))).toBe('down');
    expect(accountsKeyAction(key('ArrowUp'))).toBe('up');
    expect(accountsKeyAction(key('Enter'))).toBe('confirm');
    expect(accountsKeyAction(key('Enter', { repeat: true }))).toBeNull();
    expect(accountsKeyAction(key('Escape'))).toBe('close');
    expect(accountsKeyAction(key('ArrowLeft'))).toBeNull();
    expect(accountsKeyAction(key('m'))).toBeNull();
  });
});

describe('the window', () => {
  it('asks on open, lists the four accounts with what each can do, and says nothing of who is logged in', async () => {
    const t = setup();
    t.win.open();
    expect(t.win.dump()).toMatchObject({ step: 'loading', accounts: [] });
    expect(t.lines()).toContainEqual({ role: 'info', text: ACCOUNTS_TEXT.loading });
    t.checks[0].resolve(FIRST);
    await flush();
    expect(t.win.dump()).toEqual({ step: 'list', row: 'claude', accounts: FIRST, action: null, checks: 1, notice: null, error: null });
    expect(t.lines().slice(2, 6)).toEqual([
      { role: 'selected', text: '▶ Claude（Claude Code）：未登入 → Enter 登入' },
      { role: 'row', text: '  Gemini（agy）：已登入 · 可用在：切換主控選單的 agy 模型、分工板的 Gemini 席位' },
      { role: 'row muted', text: '  ChatGPT（Codex）：沒有安裝 → Enter 安裝' },
      { role: 'row muted', text: '  Grok：讀不到登入狀態 → Enter 開終端機登入' },
    ]);
    expect(t.lines().at(-1)).toEqual({ role: 'hint', text: ACCOUNTS_TEXT.hint });
  });

  it('says to log in a controller first when none of Claude, agy and Codex is logged in', async () => {
    const t = await opened([status('claude', true, 'logged_out'), status('agy', false, 'unknown'), status('codex', false, 'unknown'), status('grok', true, 'logged_in')]);
    expect(t.lines()).toContainEqual({ role: 'info', text: ACCOUNTS_TEXT.nobody });
  });

  it('Enter asks first; a second Enter opens the terminal once; the answer says what happens next', async () => {
    const t = await opened();
    t.press('Enter');
    expect(t.win.dump()).toMatchObject({ step: 'confirm', row: 'claude', action: 'login' });
    expect(t.lines().at(-2)).toEqual({ role: 'notice', text: ACCOUNTS_TEXT.confirm.login('claude auth login') });
    expect(t.runs).toEqual([]);
    t.press('Enter');
    t.press('Enter');
    t.press('Escape');
    expect(t.win.dump()).toMatchObject({ step: 'busy' });
    expect(t.runs.map((r) => [r.id, r.action])).toEqual([['claude', 'login']]);
    t.runs[0].reply.resolve({ ok: true });
    await flush();
    expect(t.win.dump()).toMatchObject({ step: 'list', notice: ACCOUNTS_TEXT.opened.login, error: null });
  });

  it('Esc on the question steps back to the list without opening anything; a failed open shows main’s reason', async () => {
    const t = await opened();
    t.press('ArrowDown');
    t.press('ArrowDown');
    t.press('Enter');
    expect(t.win.dump()).toMatchObject({ step: 'confirm', row: 'codex', action: 'install' });
    t.press('Escape');
    expect(t.win.dump()).toMatchObject({ step: 'list', row: 'codex' });
    t.press('Enter');
    t.press('Enter');
    expect(t.runs.map((r) => [r.id, r.action])).toEqual([['codex', 'install']]);
    t.runs[0].reply.resolve({ ok: false, error: '開不了終端機' });
    await flush();
    expect(t.win.dump()).toMatchObject({ step: 'list', error: '開不了終端機', notice: null });
  });

  it('agy logged in has nothing to open and says why; a missing CLI the office does not install shows how to get it', async () => {
    const t = await opened([status('claude', false, 'unknown'), ...FIRST.slice(1)]);
    t.press('Enter');
    expect(t.win.dump()).toMatchObject({ step: 'list', notice: expect.stringContaining('照 Claude Code 的官方說明安裝') });
    t.press('ArrowDown');
    t.press('Enter');
    expect(t.win.dump()).toMatchObject({ step: 'list', row: 'agy', notice: ACCOUNTS_TEXT.noLogout });
    expect(t.runs).toEqual([]);
  });

  it('checks again RECHECK_MS after each answer while open, says when one logs in, and stops on close', async () => {
    const t = await opened();
    expect(t.timers.map((x) => x.ms)).toEqual([RECHECK_MS]);
    t.tick();
    expect(t.checks).toHaveLength(2);
    t.checks[1].resolve([status('claude', true, 'logged_in'), ...FIRST.slice(1)]);
    await flush();
    expect(t.win.dump()).toMatchObject({ checks: 2, notice: ACCOUNTS_TEXT.nowLoggedIn('claude') });
    expect(t.win.dump()!.notice).toBe('Claude（Claude Code） 已登入，可以在 M 選單選它當主控');
    t.press('Escape');
    expect(t.win.isOpen).toBe(false);
    expect(t.timers.every((x) => x.cleared)).toBe(true);
    expect(t.checks).toHaveLength(2);
  });

  it('asks at once when the office gets the focus back, not again while a check runs, and never while closed (12/10 第 4 點)', async () => {
    const t = await opened();
    t.win.recheckNow();
    expect(t.checks).toHaveLength(2);
    expect(t.timers[0].cleared).toBe(true);
    // A check runs: the focus asks nothing more.
    t.win.recheckNow();
    expect(t.checks).toHaveLength(2);
    t.checks[1].resolve([...FIRST.slice(0, 3), status('grok', true, 'logged_in')]);
    await flush();
    expect(t.win.dump()).toMatchObject({ checks: 2, notice: ACCOUNTS_TEXT.nowLoggedIn('grok') });
    expect(t.timers.filter((x) => !x.cleared).map((x) => x.ms)).toEqual([RECHECK_MS]);
    t.press('Escape');
    t.win.recheckNow();
    expect(t.checks).toHaveLength(2);
  });

  it('an answer that comes after the window closed is dropped and starts no new check', async () => {
    const t = await opened();
    t.tick();
    t.press('Escape');
    t.checks[1].resolve(FIRST);
    await flush();
    expect(t.win.dump()).toBeNull();
    expect(t.timers.filter((x) => !x.cleared)).toEqual([]);
  });

  it('a failed first check says so, keeps asking, and shows the list once an answer comes', async () => {
    const t = setup();
    t.win.open();
    t.checks[0].reject(new Error('ipc down'));
    await flush();
    expect(t.win.dump()).toMatchObject({ step: 'failed', error: 'ipc down' });
    t.press('Enter');
    expect(t.win.dump()).toMatchObject({ step: 'failed' });
    t.tick();
    t.checks[1].resolve(FIRST);
    await flush();
    expect(t.win.dump()).toMatchObject({ step: 'list', checks: 1 });
  });

  it('opening twice asks once', () => {
    const t = setup();
    t.win.open();
    t.win.open();
    expect(t.checks).toHaveLength(1);
  });
});

describe('a click outside the window (12/10 第 8 點)', () => {
  it('closes it from the confirm step, and leaves it open while a terminal opens', async () => {
    const t = await opened();
    t.press('Enter');
    expect(t.win.dump()).toMatchObject({ step: 'confirm' });
    expect(dismiss(t.win)).toBe(true);
    expect(t.win.isOpen).toBe(false);

    const busy = await opened();
    busy.press('Enter');
    busy.press('Enter');
    expect(busy.win.dump()).toMatchObject({ step: 'busy' });
    expect(dismiss(busy.win)).toBe(false);
    expect(busy.win.dump()).toMatchObject({ step: 'busy' });
    busy.runs[0].reply.resolve({ ok: true });
    await flush();
    expect(dismiss(busy.win)).toBe(true);
  });
});
