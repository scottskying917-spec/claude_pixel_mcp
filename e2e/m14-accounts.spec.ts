/**
 * 12/9 第 4 點: log in to models from the office, and Codex as a controller and reviewer. Every CLI is a fake: the
 * office finds them only on `PIXEL_OFFICE_PATH` (empty .cmd files it never runs), asks their login only through
 * `PIXEL_OFFICE_STATUS_CMD` (a Node script reading `logins.json`), and every terminal it opens is the fake one, which
 * only records the plan. Codex's quota comes from a rollout file under the data dir's `codex-sessions`.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { AccountId } from '../src/shared/accounts.ts';
import { findWindowsTerminal, switchTerminalCommand } from '../src/shared/launcher.ts';
import { linkExists, terminalPrograms } from '../src/shared/system-exe.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { OfficeStateDump, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm14-accounts');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const WALK_TIMEOUT = 15_000;
/** A recheck comes 5 s after each answer, and each check runs four fake commands one after another. */
const RECHECK_TIMEOUT = 20_000;

type Logins = Partial<Record<AccountId, 'in' | 'out'>>;

let dir: string;
let dataDir: string;
let project: string;
let bin: string;
let loginsFile: string;
let statusLog: string;
/** Holds how long the fake Codex status takes, in ms, when it exists. */
let slowFile: string;
let terminalLog: string;
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let page: Page;

const setLogins = (logins: Logins) => writeFileSync(loginsFile, JSON.stringify(logins));

/** The fake status command: answers as the real CLI would for the login in `logins.json`, and logs each run's start and end. */
function writeFakeStatus(): string {
  const script = join(dir, 'fake-status.cjs');
  writeFileSync(
    script,
    `const fs = require('fs');
const [command] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(statusLog)}, 'start ' + command + '\\n');
const slow = command === 'codex' && fs.existsSync(${JSON.stringify(slowFile)}) ? Number(fs.readFileSync(${JSON.stringify(slowFile)}, 'utf8')) : 0;
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 + slow);
const login = JSON.parse(fs.readFileSync(${JSON.stringify(loginsFile)}, 'utf8'))[command];
fs.appendFileSync(${JSON.stringify(statusLog)}, 'end ' + command + '\\n');
const inn = login === 'in';
if (command === 'claude') { process.stdout.write(JSON.stringify({ loggedIn: inn, authMethod: 'claude.ai' })); process.exit(0); }
if (command === 'agy') { if (inn) { process.stdout.write('{"status":"SUCCESS"}'); process.exit(0); } process.stderr.write('Error: not logged in'); process.exit(1); }
if (command === 'codex') { process.stdout.write(inn ? 'Logged in using ChatGPT' : 'Not logged in'); process.exit(inn ? 0 : 1); }
if (command === 'grok') { if (inn) { process.stdout.write('weekly 12%'); process.exit(0); } process.stderr.write('Please log in first'); process.exit(1); }
process.exit(2);
`,
  );
  return script;
}

/** An isolated office over the fakes. `installed` are the CLIs on its PATH. */
async function open(installed: AccountId[] = ['claude', 'agy', 'codex', 'grok'], args = ['--project', project]): Promise<void> {
  for (const id of installed) writeFileSync(join(bin, `${id}.cmd`), '');
  app = await electron.launch({ args: ['.', ...args], cwd: ROOT, env });
  await app.evaluate(({ Notification }) => {
    Notification.prototype.show = () => undefined;
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      this.muted = true;
      return play.call(this);
    };
  });
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const accounts = async () => (await state()).accounts;
const menu = async () => (await state()).modelMenu;
const box = () => page.locator('#accounts-window');
const label = (id: string) => page.locator(`#desk-labels .desk-label[data-desk="${id}"]`);
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const clickTile = (tile: Tile) => page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM);
const terminals = () => (existsSync(terminalLog) ? readFileSync(terminalLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { plan: { file: string; args: string[]; cwd: string }; cwd: string }) : []);
const statusRuns = () => (existsSync(statusLog) ? readFileSync(statusLog, 'utf8').trim().split('\n') : []);
const controllerFile = () => join(dataDir, 'electron-user-data', 'controller.json');
/** The project's own entry in controller.json: each room keeps its own controller (12/10 第 11 點). */
const savedController = () => (JSON.parse(readFileSync(controllerFile(), 'utf8')) as { projects: Record<string, unknown> }).projects[basename(project)];
const rulesFile = () => join(dataDir, 'claude-rules', 'pixel-office-workflow.md');

/** A Codex rollout as Codex writes them: 5 h window 10% used, weekly 70% used. */
function writeCodexRollout(): void {
  const day = join(dataDir, 'codex-sessions', '2026', '12', '10');
  mkdirSync(day, { recursive: true });
  const limits = {
    primary: { used_percent: 10, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 },
    secondary: { used_percent: 70, window_minutes: 10080, resets_at: Math.floor(Date.now() / 1000) + 3 * 86400 },
  };
  appendFileSync(join(day, 'rollout-2026-12-10T08-00-00-demo.jsonl'), `${JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: limits } })}\n`);
}

/** Opens the menu with M, and waits for its rows. */
async function openMenu(): Promise<void> {
  await page.keyboard.press('m');
  await expect.poll(async () => (await menu())?.models.length ?? 0).toBeGreaterThan(0);
}

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-accounts-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  project = join(dir, 'accounts project');
  mkdirSync(project);
  bin = join(dataDir, 'bin');
  mkdirSync(bin);
  loginsFile = join(dir, 'logins.json');
  statusLog = join(dir, 'status.log');
  slowFile = join(dir, 'slow-codex.txt');
  terminalLog = join(dir, 'terminals.jsonl');
  const fakeTerminal = join(dir, 'fake-terminal.cjs');
  writeFileSync(fakeTerminal, `require('fs').appendFileSync(${JSON.stringify(terminalLog)}, JSON.stringify({ plan: JSON.parse(process.argv[2]), cwd: process.cwd() }) + '\\n');\n`);
  env = {
    ...(process.env as Record<string, string>),
    PIXEL_OFFICE_DATA_DIR: dataDir,
    PIXEL_OFFICE_TERMINAL: fakeTerminal,
    PIXEL_OFFICE_PATH: bin,
    PIXEL_OFFICE_STATUS_CMD: writeFakeStatus(),
  };
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('12/9-4 the control panel opens 模型帳號; Codex logs in through a confirmed terminal and the window follows', async () => {
  setLogins({ claude: 'in', agy: 'out', codex: 'out', grok: 'out' });
  await open(['claude', 'agy', 'codex', 'grok']);

  await test.step('a click on the control panel walks there and opens the window; desk labels hide while it is open', async () => {
    await expect(label('opus')).toBeVisible();
    await clickTile(office.console);
    await expect.poll(async () => (await accounts())?.step, { timeout: WALK_TIMEOUT }).toBe('list');
    await expect(box()).toBeVisible();
    await expect(label('opus')).toBeHidden();
    expect((await accounts())!.accounts).toEqual([
      { id: 'claude', installed: true, login: 'logged_in' },
      { id: 'agy', installed: true, login: 'logged_out' },
      { id: 'codex', installed: true, login: 'logged_out' },
      { id: 'grok', installed: true, login: 'logged_out' },
    ]);
    await expect(box()).toContainText('模型帳號');
    await expect(box()).toContainText('Claude（Claude Code）：已登入 · 可用在：');
    await expect(box()).toContainText('ChatGPT（Codex）：未登入 → Enter 登入');
    // The checks ran one at a time: every start is followed by its own end.
    const runs = statusRuns();
    for (let i = 0; i < runs.length; i += 2) expect(runs[i + 1]).toBe(runs[i].replace('start', 'end'));
    await shot('01-accounts-window');
  });

  await test.step('Enter on ChatGPT asks first; nothing opens until the second Enter', async () => {
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await accounts())?.row).toBe('codex');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await accounts())?.step).toBe('confirm');
    await expect(box()).toContainText('要開新的終端機執行 codex login 嗎？');
    await shot('02-confirm');
    expect(terminals()).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(async () => terminals().length).toBe(1);
    const real = switchTerminalCommand({ system: terminalPrograms(), projectDir: dataDir, wtPath: findWindowsTerminal(process.env, linkExists), controller: 'claude' });
    const { plan, cwd } = terminals()[0];
    // The CLI by its full path, never as the .ps1 a Restricted execution policy refuses; in the home folder, which isolated mode keeps in the data dir.
    expect(plan.args.at(-1)).toBe(`& '${join(bin, 'codex.cmd')}' login`);
    expect(plan.file).toBe(real.file);
    expect(cwd).toBe(dataDir);
    await expect.poll(async () => (await accounts())?.notice).toContain('已開新的終端機');
  });

  await test.step('once the fake says logged in, the next check shows it and says where to use it', async () => {
    setLogins({ claude: 'in', agy: 'out', codex: 'in', grok: 'out' });
    await expect.poll(async () => (await accounts())?.accounts.find((a) => a.id === 'codex')?.login, { timeout: RECHECK_TIMEOUT }).toBe('logged_in');
    expect((await accounts())!.notice).toBe('ChatGPT（Codex） 已登入，可以在 M 選單選它當主控');
    await expect(box()).toContainText('ChatGPT（Codex）：已登入');
    await shot('03-codex-logged-in');
  });

  await test.step('Esc closes it, the labels come back, and no more checks run', async () => {
    await page.keyboard.press('Escape');
    await expect.poll(accounts).toBeNull();
    await expect(box()).toBeHidden();
    await expect(label('opus')).toBeVisible();
    const count = statusRuns().length;
    await page.waitForTimeout(6_500);
    expect(statusRuns().length).toBe(count);
  });
});

test('12/9-4 M menu: 新增模型 opens the window; Codex switches in at its effort, with its look and quota', async () => {
  setLogins({ claude: 'in', agy: 'out', codex: 'in', grok: 'out' });
  writeCodexRollout();
  await open(['claude', 'codex']);

  await test.step('新增模型 sits above 一鍵設定 and opens the accounts window', async () => {
    await openMenu();
    const { models } = (await menu())!;
    expect(models.map((m) => m.key).slice(0, 6)).toEqual(['claude:opus', 'claude:sonnet', 'claude:haiku', 'claude:fable', 'codex', 'agy:claude-opus-5-5']);
    for (let i = 0; i <= models.length; i++) {
      if ((await menu())!.accountsSelected) break;
      await page.keyboard.press('ArrowUp');
    }
    await expect.poll(async () => (await menu())?.accountsSelected).toBe(true);
    await expect(page.locator('#model-switch-menu .selected')).toHaveText('▶ 新增模型（登入 Claude、Gemini、ChatGPT、Grok）');
    await shot('04-menu-accounts-row');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.open).toBe(false);
    await expect.poll(async () => (await accounts())?.step).toBe('list');
    expect((await accounts())!.accounts.map((a) => [a.id, a.installed])).toEqual([['claude', true], ['agy', false], ['codex', true], ['grok', false]]);
    await expect(box()).toContainText('Gemini（agy）：沒有安裝');
    await page.keyboard.press('Escape');
    await expect.poll(accounts).toBeNull();
  });

  await test.step('Codex at High, a new conversation: the fake terminal gets the codex command, the controller desk turns Codex', async () => {
    await openMenu();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await menu())?.selectedModel).toBe('codex');
    expect((await menu())!.selectedEffort).toBe('medium');
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await menu())?.selectedEffort).toBe('high');
    await shot('05-menu-codex-row');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.rows).toEqual(['new', 'resume-picker']);
    await expect(page.locator('#model-switch-menu')).toContainText('從 Codex 的對話清單挑…');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await state()).controller).toBe('codex');
    await expect.poll(() => terminals().length).toBe(1);
    const { plan, cwd } = terminals()[0];
    const cli = `& '${join(bin, 'codex.cmd')}'`;
    const real = switchTerminalCommand({ system: terminalPrograms(), projectDir: project, wtPath: findWindowsTerminal(process.env, linkExists), controller: 'codex', cli, codex: { effort: 'high' } });
    expect(plan).toEqual({ ...real, cwd: project });
    expect(cwd).toBe(project);
    expect(plan.args.at(-1)!.startsWith(`${cli} -c model_reasoning_effort=high '`)).toBe(true);
    expect(savedController()).toEqual({ controller: 'codex', codex: { effort: 'high' } });
    const opus = (await state()).creatures.find((c) => c.id === 'opus')!;
    expect(opus.look).toBe('codex');
    // Codex's weekly window is the tighter one: 30% left.
    await expect.poll(async () => (await state()).creatures.find((c) => c.id === 'opus')!.remainingPct).toBe(30);
    await shot('06-codex-controller');
  });
});

test('12/9-4 M menu shows a logged-out Codex at once, and takes a slow recheck in place (第 2 輪第 3 點)', async () => {
  setLogins({ claude: 'in', agy: 'out', codex: 'out', grok: 'out' });
  await open(['claude', 'codex']);
  const menuBox = page.locator('#model-switch-menu');

  await test.step('the accounts window leaves Codex checked as logged out', async () => {
    await clickTile(office.console);
    await expect.poll(async () => (await accounts())?.accounts.find((a) => a.id === 'codex')?.login, { timeout: WALK_TIMEOUT }).toBe('logged_out');
    await page.keyboard.press('Escape');
    await expect.poll(accounts).toBeNull();
  });

  await test.step('logged in since, with a 4 s status check: the menu opens on the last check, then its row follows', async () => {
    setLogins({ claude: 'in', agy: 'out', codex: 'in', grok: 'out' });
    writeFileSync(slowFile, '4000');
    const before = statusRuns().length;
    await page.keyboard.press('m');
    await expect(menuBox).toContainText('Codex（預設模型）（未登入）', { timeout: 2_500 });
    await shot('09-menu-codex-checking');
    await expect(menuBox).toContainText('Codex（預設模型）', { timeout: 10_000 });
    await expect(menuBox).not.toContainText('（未登入）', { timeout: 10_000 });
    expect(statusRuns().slice(before)).toEqual(['start codex', 'end codex']);
    await shot('10-menu-codex-rechecked');
  });
});

test('12/9-4 L4 with no controller saved, the first logged-in of Claude, agy, Codex shows as the controller', async () => {
  setLogins({ claude: 'out', agy: 'in', codex: 'in', grok: 'out' });
  await open(['claude', 'agy', 'codex']);
  await expect.poll(async () => (await state()).controller, { timeout: 15_000 }).toBe('agy:gemini-4-neon-high');
  expect(existsSync(controllerFile())).toBe(false);
  expect(terminals()).toEqual([]);
  // Only the start check ran: Claude, then agy, which was logged in.
  expect(statusRuns().filter((l) => l.startsWith('start'))).toEqual(['start claude', 'start agy']);
});

test('12/9-4 the board offers Codex（唯讀）, grayed while Codex is not installed, and writes it into the rules file', async () => {
  setLogins({});
  await open([]);
  await clickTile(office.board[0]);
  await expect.poll(async () => (await state()).workflowBoard?.row, { timeout: WALK_TIMEOUT }).toBe('analysis');
  const board = page.locator('#workflow-board');
  // Codex is each read-only role's last option: one step left from the first wraps to it.
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await state()).workflowBoard?.draft?.analysis).toBe('codex');
  await expect(board.locator('.selected')).toContainText('Codex（唯讀）');
  await expect(board.locator('.selected')).toContainText('（Codex 沒有安裝）');
  await expect(board).toContainText('這個選項現在用不了');
  await shot('07-board-codex-option');
  await page.keyboard.press('Enter');
  await expect.poll(() => (existsSync(rulesFile()) ? readFileSync(rulesFile(), 'utf8') : '')).toContain('| 三階段的階段 1 分析（寫 `.ai/plan.md`） | Codex（唯讀） | Codex：`codex exec -s read-only "<prompt>"`');
  expect(readFileSync(rulesFile(), 'utf8')).toContain('- Codex 只讀、不改檔。');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await state()).workflowBoard).toBeNull();
  await expect.poll(async () => (await state()).deskLabels.sonnet).toBe('Codex：分析');
  await expect(label('sonnet')).toHaveText('Codex：分析');
  await shot('08-desk-label-codex');
});
