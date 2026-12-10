/**
 * Logging in to models from the office (12/9 第 4 點): the four accounts, the official commands behind each, how a
 * status command's answer reads, and where a command is found on PATH. Pure: main runs the commands, the accounts
 * window shows what this says. The office never stores or shows account data: Claude Code's status answers
 * `loggedIn` and nothing else is read from it. No Node or DOM imports: main and renderer share it.
 */
import type { ControllerId } from './types.ts';

export const ACCOUNT_IDS = ['claude', 'agy', 'codex', 'grok'] as const;
export type AccountId = (typeof ACCOUNT_IDS)[number];

/** `unknown`: not installed, a status command that failed in a way that says nothing, or one that timed out. */
export type LoginState = 'logged_in' | 'logged_out' | 'unknown';

export interface AccountStatus {
  id: AccountId;
  /** Its command is on PATH. */
  installed: boolean;
  login: LoginState;
}

/** What Enter on an account can open a terminal for, after the window asks. */
export const ACCOUNT_ACTIONS = ['login', 'logout', 'install'] as const;
export type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

/** What a status command did: its exit code (null when it never exited), what it printed on each stream, and whether it ran out of time. */
export interface StatusRun {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface AccountSpec {
  /** Plain text for the window. */
  name: string;
  /** The command on PATH. */
  command: string;
  /** Its arguments for a status check that spends no tokens. */
  status: readonly string[];
  /** The command line a new terminal runs for each action it offers. Fixed text: never user input. */
  actions: Readonly<Partial<Record<AccountAction, string>>>;
  /** How to install it when it is missing, in words; the office installs only Codex itself. */
  installHint: string;
  /** Where a logged-in account can be used in the office. */
  usedFor: string;
  /** What its status command's answer means. */
  read(run: StatusRun): LoginState;
}

/** A status run's stdout as JSON, or null. A warning on stderr never spoils it. */
function jsonOf(run: StatusRun): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(run.stdout.trim());
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A failed run whose words, on either stream, say it needs a login. */
const asksLogin = (run: StatusRun) => run.code !== 0 && /not logged in|log ?in|sign ?in|unauthori[sz]ed|unauthenticated/i.test(`${run.stdout}\n${run.stderr}`);

/** Claude Code: `claude auth status --json`, of which only `loggedIn` is read. */
function readClaude(run: StatusRun): LoginState {
  const loggedIn = jsonOf(run)?.loggedIn;
  return loggedIn === true ? 'logged_in' : loggedIn === false ? 'logged_out' : 'unknown';
}

/** agy has no status command: `agy usage --json` answering `SUCCESS` means signed in. */
function readAgy(run: StatusRun): LoginState {
  if (jsonOf(run)?.status === 'SUCCESS') return 'logged_in';
  return asksLogin(run) ? 'logged_out' : 'unknown';
}

/** Codex: `codex login status` exits 0 when logged in, and 1 with 「Not logged in」 when not. */
function readCodex(run: StatusRun): LoginState {
  if (run.code === 0) return 'logged_in';
  return run.code === 1 || asksLogin(run) ? 'logged_out' : 'unknown';
}

/**
 * Grok: `grok models` says 「You are logged in with grok.com.」 above its list when logged in (12/10 第 4 點: `grok usage`
 * fails on some plans even when logged in, 「can't show your plan's usage here yet」). Words that say it is not, or ask
 * for a login, read logged out; anything else unknown.
 */
function readGrok(run: StatusRun): LoginState {
  const text = `${run.stdout}\n${run.stderr}`;
  if (/not logged in|logged out/i.test(text)) return 'logged_out';
  if (run.code === 0 && /you are logged in/i.test(text)) return 'logged_in';
  return asksLogin(run) || /grok login/i.test(text) ? 'logged_out' : 'unknown';
}

export const CODEX_INSTALL = 'npm install -g @openai/codex';

export const ACCOUNTS: Readonly<Record<AccountId, AccountSpec>> = {
  claude: {
    name: 'Claude（Claude Code）',
    command: 'claude',
    status: ['auth', 'status', '--json'],
    actions: { login: 'claude auth login', logout: 'claude auth logout' },
    installHint: '照 Claude Code 的官方說明安裝（例如 npm install -g @anthropic-ai/claude-code），裝好再回來登入',
    usedFor: '切換主控選單的 Claude Code、分工板的子代理席位',
    read: (run) => (run.timedOut ? 'unknown' : readClaude(run)),
  },
  agy: {
    name: 'Gemini（agy）',
    command: 'agy',
    status: ['usage', '--json'],
    // agy has no login command: its first start signs in in the browser.
    actions: { login: 'agy' },
    installHint: '照 Antigravity CLI（agy）的官方說明安裝，裝好再回來登入',
    usedFor: '切換主控選單的 agy 模型、分工板的 Gemini 席位',
    read: (run) => (run.timedOut ? 'unknown' : readAgy(run)),
  },
  codex: {
    name: 'ChatGPT（Codex）',
    command: 'codex',
    status: ['login', 'status'],
    actions: { login: 'codex login', logout: 'codex logout', install: CODEX_INSTALL },
    installHint: `按 Enter 開終端機執行 ${CODEX_INSTALL}（要先裝 Node.js）`,
    usedFor: '切換主控選單的 ChatGPT（Codex）、分工板的分析、審查、讀檔席位',
    read: (run) => (run.timedOut ? 'unknown' : readCodex(run)),
  },
  grok: {
    name: 'Grok',
    command: 'grok',
    status: ['models'],
    actions: { login: 'grok login', logout: 'grok logout' },
    installHint: '照 Grok Build CLI 的官方說明安裝，裝好再回來登入',
    usedFor: '分工板的 X 研究',
    read: (run) => (run.timedOut ? 'unknown' : readGrok(run)),
  },
};

export const isAccountId = (value: unknown): value is AccountId => (ACCOUNT_IDS as readonly unknown[]).includes(value);
export const isAccountAction = (value: unknown): value is AccountAction => (ACCOUNT_ACTIONS as readonly unknown[]).includes(value);

/**
 * What Enter on an account opens a terminal for, from what the window knows: install when it is missing (Codex only),
 * log in until it is logged in, log out once it is. Null: nothing to open (a missing CLI the office does not install,
 * or agy, which has no logout).
 */
export function actionFor(status: AccountStatus): AccountAction | null {
  const { actions } = ACCOUNTS[status.id];
  const wanted: AccountAction = !status.installed ? 'install' : status.login === 'logged_in' ? 'logout' : 'login';
  return actions[wanted] === undefined ? null : wanted;
}

/**
 * What the window says when the program of `action` cannot run: not on PATH (審查第 6 點; Codex's install needs npm,
 * the rest their CLI), or found where a new terminal cannot safely carry its path (第 2 輪第 1 點).
 */
export function refusedProgramText(id: AccountId, action: AccountAction, reason: 'missing' | 'unsafe'): string {
  const program = action === 'install' ? 'npm' : ACCOUNTS[id].command;
  if (reason === 'unsafe') return `這個路徑不能安全地帶進終端機：${program} 所在的資料夾名稱有彎引號、% & ^ 這類字元，裝到別的資料夾再試`;
  return action === 'install' ? '找不到 npm：要先裝 Node.js，裝好再回來安裝 Codex' : `找不到 ${program}：${ACCOUNTS[id].installHint}`;
}

/** The order a start with no saved controller looks for a logged-in one (L4): Claude Code, agy, Codex. */
export const DEFAULT_CONTROLLER_ORDER = ['claude', 'agy', 'codex'] as const satisfies readonly AccountId[];
export type DefaultControllerAccount = (typeof DEFAULT_CONTROLLER_ORDER)[number];

/** The agy model a logged-in agy takes over with: Neon at High when agy lists it, else its first Gemini, else its first. */
export function defaultAgyModel(ids: readonly string[]): string | null {
  return ids.find((id) => id === 'gemini-4-neon-high') ?? ids.find((id) => id.startsWith('gemini-')) ?? ids[0] ?? null;
}

/** The controller a logged-in account takes over as; agy needs its model. */
export const controllerOfAccount = (id: DefaultControllerAccount, agyModel: string | null): ControllerId | null =>
  id === 'agy' ? (agyModel === null ? null : `agy:${agyModel}`) : id;

/**
 * The default controller (L4), checking one account at a time in `DEFAULT_CONTROLLER_ORDER`: the first logged in that
 * `controllerOf` can name. Only an account that is plainly missing or logged out passes the turn on; one whose login
 * cannot be read stops the search, so Claude Code stays (null) rather than an account further down taking over.
 */
export async function pickDefaultController(check: (id: DefaultControllerAccount) => Promise<AccountStatus>, controllerOf: (id: DefaultControllerAccount) => Promise<ControllerId | null>): Promise<ControllerId | null> {
  for (const id of DEFAULT_CONTROLLER_ORDER) {
    const { installed, login } = await check(id);
    if (installed && login === 'unknown') return null;
    if (login !== 'logged_in') continue;
    const controller = await controllerOf(id);
    if (controller !== null) return controller;
  }
  return null;
}

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

/** Windows env names are case-insensitive; a plain copy of the env may spell them `Path` or `SystemRoot`. */
export const envValue = (env: Record<string, string | undefined>, name: string) => Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];

/** A full Windows path: drive and root (`C:\`) or a share (`\\server`). Never relative to, or on the drive of, the current folder. */
export const isFullPath = (path: string) => /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/.test(path);

/** An npm shim (`.cmd`, `.bat`): it runs only through cmd. */
export const runsThroughCmd = (file: string) => /\.(?:cmd|bat)$/i.test(file);

/**
 * Characters cmd reads even inside double quotes (`%`, `!`, `"`) or that a quoting slip would turn into a second
 * command (`^`, `&`, `|`, `<`, `>`). A path holding one never reaches a cmd command line.
 */
export const CMD_UNSAFE = /[%!"^&|<>]/;

/**
 * Where `command` is on `pathValue` (Windows: each folder with each PATHEXT extension), or null. Isolated mode passes
 * `PIXEL_OFFICE_PATH` here, never the real PATH. A folder that is not a full path is skipped: Windows would read it
 * against the current folder, which may be a project's. `.ps1` is never a match: PowerShell's default execution policy
 * refuses the npm scripts, while their `.cmd` shim always runs.
 */
export function findOnPath(command: string, pathValue: string, pathext: string, exists: (path: string) => boolean): string | null {
  const exts = pathext.split(';').map((e) => e.trim().toLowerCase()).filter((e) => e.startsWith('.') && e !== '.ps1');
  const dirs = pathValue.split(';').map((dir) => dir.trim().replace(/^"(.*)"$/, '$1')).filter(isFullPath);
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = `${dir.replace(/[\\/]+$/, '')}\\${command}${ext}`;
      if (exists(file)) return file;
    }
  }
  return null;
}

/**
 * The PATH and PATHEXT a lookup uses: the user's in default mode; in isolated mode only `PIXEL_OFFICE_PATH` (none:
 * nothing is installed), so a test never finds the real CLIs.
 */
export function lookupPath(env: Record<string, string | undefined>): { path: string; pathext: string } {
  const isolated = Boolean(env.PIXEL_OFFICE_DATA_DIR);
  return { path: (isolated ? env.PIXEL_OFFICE_PATH : envValue(env, 'PATH')) ?? '', pathext: envValue(env, 'PATHEXT') || DEFAULT_PATHEXT };
}
