import { describe, expect, it } from 'vitest';
import { ACCOUNTS, ACCOUNT_IDS, actionFor, controllerOfAccount, defaultAgyModel, findOnPath, isAccountAction, isAccountId, lookupPath, pickDefaultController, refusedProgramText, type AccountStatus, type StatusRun } from './accounts.ts';
import type { ControllerId } from './types.ts';

const run = (code: number | null, stdout = '', timedOut = false, stderr = ''): StatusRun => ({ code, stdout, stderr, timedOut });

describe('reading a status command (L3)', () => {
  it('Claude Code: only loggedIn counts; the rest of its answer is never read', () => {
    const read = ACCOUNTS.claude.read;
    expect(read(run(0, '{"loggedIn": true, "email": "someone@example.com", "orgName": "Org"}'))).toBe('logged_in');
    expect(read(run(1, '{"loggedIn": false}'))).toBe('logged_out');
    expect(read(run(0, '{"loggedIn": "yes"}'))).toBe('unknown');
    expect(read(run(0, 'not json'))).toBe('unknown');
    expect(read(run(0, '[true]'))).toBe('unknown');
    expect(read(run(null, '{"loggedIn": true}', true))).toBe('unknown');
  });

  it('reads JSON from stdout only: a warning on stderr never spoils it (審查第 4 點)', () => {
    const warning = '(node:123) ExperimentalWarning: something\n';
    expect(ACCOUNTS.claude.read(run(0, '{"loggedIn": true}', false, warning))).toBe('logged_in');
    expect(ACCOUNTS.agy.read(run(0, '{"status": "SUCCESS"}', false, warning))).toBe('logged_in');
    // The words that ask for a login count on either stream.
    expect(ACCOUNTS.agy.read(run(1, '', false, 'Error: not logged in'))).toBe('logged_out');
    expect(ACCOUNTS.grok.read(run(1, '', false, 'Please log in first'))).toBe('logged_out');
  });

  it('agy: usage answering SUCCESS is logged in; a failure asking to sign in is logged out; anything else unknown', () => {
    const read = ACCOUNTS.agy.read;
    expect(read(run(0, '{"status": "SUCCESS", "buckets": []}'))).toBe('logged_in');
    expect(read(run(1, 'Error: not logged in. Run agy to sign in.'))).toBe('logged_out');
    expect(read(run(1, 'network unreachable'))).toBe('unknown');
    expect(read(run(0, '{"status": "ERROR"}'))).toBe('unknown');
  });

  it('Codex: exit 0 is logged in, exit 1 logged out, a crash unknown, a timeout unknown', () => {
    const read = ACCOUNTS.codex.read;
    expect(read(run(0, 'Logged in using ChatGPT'))).toBe('logged_in');
    expect(read(run(1, 'Not logged in'))).toBe('logged_out');
    expect(read(run(3, 'panic'))).toBe('unknown');
    expect(read(run(null, '', true))).toBe('unknown');
  });

  it('Grok: models saying 「You are logged in」 is logged in; words saying it is not, or asking to log in, logged out (12/10 第 4 點)', () => {
    const read = ACCOUNTS.grok.read;
    expect(ACCOUNTS.grok.status).toEqual(['models']);
    expect(read(run(0, 'You are logged in with grok.com.\n\ngrok-4.7\ngrok-4.7-mini\n'))).toBe('logged_in');
    expect(read(run(0, 'You are not logged in. Run `grok login` to sign in.'))).toBe('logged_out');
    expect(read(run(0, 'Run grok login first'))).toBe('logged_out');
    expect(read(run(1, 'Unauthorized: please run grok login'))).toBe('logged_out');
    // A list with no word on the login, or a crash, says nothing.
    expect(read(run(0, 'grok-4.7\n'))).toBe('unknown');
    expect(read(run(2, 'boom'))).toBe('unknown');
    expect(read(run(null, 'You are logged in with grok.com.', true))).toBe('unknown');
  });

  it('every account has a status command, a login command and fixed text for the window', () => {
    for (const id of ACCOUNT_IDS) {
      const spec = ACCOUNTS[id];
      expect(spec.status.length).toBeGreaterThan(0);
      expect(spec.actions.login).toMatch(new RegExp(`^${spec.command}\\b`));
      expect(spec.name && spec.installHint && spec.usedFor).toBeTruthy();
    }
    expect(ACCOUNTS.codex.actions.install).toBe('npm install -g @openai/codex');
    expect(ACCOUNTS.agy.actions.logout).toBeUndefined();
  });
});

describe('actionFor', () => {
  it('installs only Codex, logs in until logged in, logs out once logged in, and agy has no logout', () => {
    expect(actionFor({ id: 'codex', installed: false, login: 'unknown' })).toBe('install');
    expect(actionFor({ id: 'claude', installed: false, login: 'unknown' })).toBeNull();
    expect(actionFor({ id: 'codex', installed: true, login: 'logged_out' })).toBe('login');
    expect(actionFor({ id: 'grok', installed: true, login: 'unknown' })).toBe('login');
    expect(actionFor({ id: 'claude', installed: true, login: 'logged_in' })).toBe('logout');
    expect(actionFor({ id: 'agy', installed: true, login: 'logged_in' })).toBeNull();
  });
});

it('isAccountId and isAccountAction accept only the fixed names', () => {
  expect(ACCOUNT_IDS.every(isAccountId)).toBe(true);
  expect([undefined, 'deepseek', 'claude ', 7].some(isAccountId)).toBe(false);
  expect(['login', 'logout', 'install'].every(isAccountAction)).toBe(true);
  expect(['rm', 'Login', null].some(isAccountAction)).toBe(false);
});

describe('the default controller (L4)', () => {
  it('takes Neon High from agy when listed, else its first Gemini, else its first model', () => {
    expect(defaultAgyModel(['claude-opus-5-5-high', 'gemini-4-carbon-high', 'gemini-4-neon-high'])).toBe('gemini-4-neon-high');
    expect(defaultAgyModel(['claude-opus-5-5-high', 'gemini-4-carbon-high'])).toBe('gemini-4-carbon-high');
    expect(defaultAgyModel(['claude-opus-5-5-high'])).toBe('claude-opus-5-5-high');
    expect(defaultAgyModel([])).toBeNull();
  });

  it('names the controller each account takes over as', () => {
    expect(controllerOfAccount('claude', null)).toBe('claude');
    expect(controllerOfAccount('codex', null)).toBe('codex');
    expect(controllerOfAccount('agy', 'gemini-4-neon-high')).toBe('agy:gemini-4-neon-high');
    expect(controllerOfAccount('agy', null)).toBeNull();
  });

  /** Picks with the given statuses (missing ones: not installed), recording which accounts were checked. */
  async function pick(statuses: Partial<Record<AccountStatus['id'], Omit<AccountStatus, 'id'>>>, agyModel: string | null = 'gemini-4-neon-high') {
    const checked: string[] = [];
    const controller = await pickDefaultController(
      async (id) => {
        checked.push(id);
        return { id, ...(statuses[id] ?? { installed: false, login: 'unknown' }) };
      },
      async (id): Promise<ControllerId | null> => controllerOfAccount(id, agyModel),
    );
    return { controller, checked };
  }
  const IN = { installed: true, login: 'logged_in' } as const;
  const OUT = { installed: true, login: 'logged_out' } as const;
  const UNREAD = { installed: true, login: 'unknown' } as const;

  it('takes the first logged in, passing over only an account that is missing or logged out', async () => {
    expect(await pick({ claude: IN, agy: IN })).toEqual({ controller: 'claude', checked: ['claude'] });
    expect(await pick({ agy: IN })).toEqual({ controller: 'agy:gemini-4-neon-high', checked: ['claude', 'agy'] });
    expect(await pick({ claude: OUT, agy: OUT, codex: IN })).toEqual({ controller: 'codex', checked: ['claude', 'agy', 'codex'] });
    expect(await pick({ claude: OUT, agy: IN, codex: IN }, null)).toEqual({ controller: 'codex', checked: ['claude', 'agy', 'codex'] });
    expect(await pick({})).toEqual({ controller: null, checked: ['claude', 'agy', 'codex'] });
  });

  it('stops at a login it cannot read: Claude Code unread and agy logged in stays Claude Code (審查第 5 點)', async () => {
    expect(await pick({ claude: UNREAD, agy: IN })).toEqual({ controller: null, checked: ['claude'] });
    expect(await pick({ claude: OUT, agy: UNREAD, codex: IN })).toEqual({ controller: null, checked: ['claude', 'agy'] });
  });
});

describe('a program the accounts window cannot run (審查第 6 點, 第 2 輪第 1 點)', () => {
  it('says what to install when it is missing: Node.js for Codex\'s install, else the CLI\'s own hint', () => {
    expect(refusedProgramText('codex', 'install', 'missing')).toContain('Node.js');
    expect(refusedProgramText('grok', 'login', 'missing')).toBe(`找不到 grok：${ACCOUNTS.grok.installHint}`);
  });

  it('says the path cannot be carried, not that it is missing, when its path is unsafe', () => {
    for (const [id, action, program] of [['codex', 'install', 'npm'], ['grok', 'login', 'grok']] as const) {
      const text = refusedProgramText(id, action, 'unsafe');
      expect(text).toMatch(/^這個路徑不能安全地帶進終端機/);
      expect(text).toContain(program);
      expect(text).not.toContain('找不到');
    }
  });
});

describe('finding a command on PATH', () => {
  const files = new Set(['C:\\tools\\codex.cmd', 'C:\\bin\\claude.exe', 'C:\\bin\\claude.cmd']);
  const exists = (p: string) => files.has(p);

  it('tries each folder in order with each PATHEXT extension, quoted folders and trailing slashes too', () => {
    expect(findOnPath('codex', 'C:\\nothing;"C:\\tools\\"', '.EXE;.CMD', exists)).toBe('C:\\tools\\codex.cmd');
    expect(findOnPath('claude', 'C:\\bin', '.COM;.EXE;.CMD', exists)).toBe('C:\\bin\\claude.exe');
    expect(findOnPath('grok', 'C:\\bin;C:\\tools', '.EXE;.CMD', exists)).toBeNull();
    expect(findOnPath('codex', '', '.CMD', exists)).toBeNull();
  });

  it('skips a folder that is not a full path: Windows would read it against the current folder (審查第 7 點)', () => {
    const anywhere = () => true;
    expect(findOnPath('codex', '.;bin;\\tools;C:tools', '.EXE', anywhere)).toBeNull();
    expect(findOnPath('codex', '.;C:\\tools', '.EXE', anywhere)).toBe('C:\\tools\\codex.exe');
    expect(findOnPath('codex', '\\\\server\\share', '.EXE', anywhere)).toBe('\\\\server\\share\\codex.exe');
  });

  it('never matches a .ps1, whatever PATHEXT says: the default execution policy refuses it (審查第 6 點)', () => {
    const npm = new Set(['C:\\npm\\codex.ps1', 'C:\\npm\\codex.cmd']);
    expect(findOnPath('codex', 'C:\\npm', '.PS1;.CMD', (p) => npm.has(p))).toBe('C:\\npm\\codex.cmd');
    expect(findOnPath('codex', 'C:\\npm', '.PS1', (p) => npm.has(p))).toBeNull();
  });

  it('isolated mode looks only at PIXEL_OFFICE_PATH, and finds nothing without it', () => {
    expect(lookupPath({ PIXEL_OFFICE_DATA_DIR: 'D:\\data', Path: 'C:\\real', PIXEL_OFFICE_PATH: 'D:\\data\\bin' }).path).toBe('D:\\data\\bin');
    expect(lookupPath({ PIXEL_OFFICE_DATA_DIR: 'D:\\data', PATH: 'C:\\real' }).path).toBe('');
    expect(lookupPath({ Path: 'C:\\real', PIXEL_OFFICE_PATH: 'D:\\ignored' }).path).toBe('C:\\real');
    expect(lookupPath({}).pathext).toBe('.COM;.EXE;.BAT;.CMD');
  });
});
