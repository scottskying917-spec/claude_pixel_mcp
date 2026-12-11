/**
 * 12/9 第 4 點: log in to models from the office, and Codex as a controller and reviewer. Every CLI is a fake: the
 * office finds them only on `PIXEL_OFFICE_PATH` (empty .cmd files it never runs), asks their login only through
 * `PIXEL_OFFICE_STATUS_CMD` (a Node script reading `logins.json`), and every terminal it opens is the fake one, which
 * only records the plan. Codex's quota comes from a rollout file under the data dir's `codex-sessions`.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AccountId } from '../src/shared/accounts.ts';
import { findWindowsTerminal, switchTerminalCommand } from '../src/shared/launcher.ts';
import { firstRoomTab } from '../fixtures/terminal-tab.ts';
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
if (command === 'grok') { if (inn) { process.stdout.write('You are logged in with grok.com.\\n\\ngrok-4.7\\n'); process.exit(0); } process.stderr.write('You are not logged in. Run grok login.'); process.exit(1); }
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
/** The project's own choice, kept by its folder: resolved, and in lower case on Windows (優化第 4 點). */
const savedController = () => (JSON.parse(readFileSync(controllerFile(), 'utf8')) as { projects: Record<string, unknown> }).projects[resolve(project).toLowerCase()];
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

/** Opens the menu with M on its home step (12/10 第 9 點). */
async function openMenu(): Promise<void> {
  await page.keyboard.press('m');
  await expect.poll(async () => (await menu())?.step).toBe('home');
}

/** Opens the menu with M, enters 「切換模型」, and waits for the detected rows. */
async function openModels(): Promise<void> {
  await openMenu();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await menu())?.detect, { timeout: RECHECK_TIMEOUT }).toBe('done');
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

  await test.step('Grok logged in: coming back to the office shows it at once, without waiting for the next check (12/10 第 4 點)', async () => {
    // Wait for an answer, so the next timed check is a full RECHECK_MS away.
    const checks = (await accounts())!.checks;
    await expect.poll(async () => (await accounts())!.checks, { timeout: RECHECK_TIMEOUT }).toBeGreaterThan(checks);
    setLogins({ claude: 'in', agy: 'out', codex: 'in', grok: 'in' });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(async () => (await accounts())?.accounts.find((a) => a.id === 'grok')?.login, { timeout: 3_000 }).toBe('logged_in');
    expect((await accounts())!.notice).toBe('Grok 已登入，可以在分工板的 X 研究用它');
    await expect(box()).toContainText('Grok：已登入');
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

test('12/9-4 M menu: 串接模型 opens the window; Codex switches in at its effort, with its look and quota', async () => {
  setLogins({ claude: 'in', agy: 'out', codex: 'in', grok: 'out' });
  writeCodexRollout();
  await open(['claude', 'codex']);

  await test.step('串接模型, second on the home step, opens the accounts window', async () => {
    await openMenu();
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await menu())?.homeItem).toBe('accounts');
    await expect(page.locator('#model-switch-menu .selected')).toHaveText('▶ 串接模型（登入 Claude、Gemini、ChatGPT、Grok）');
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
    await openModels();
    expect((await menu())!.models.map((m) => m.key).slice(0, 6)).toEqual(['claude:opus', 'claude:sonnet', 'claude:haiku', 'claude:fable', 'codex', 'agy:claude-opus-5-5']);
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
    const real = switchTerminalCommand({ system: terminalPrograms(), projectDir: project, wtPath: findWindowsTerminal(process.env, linkExists), controller: 'codex', cli, codex: { effort: 'high' }, tab: firstRoomTab(project) });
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

test('12/10-9 切換模型 shows the last list at once while it detects, then the new one in place: Codex logged in, and a model agy lists since', async () => {
  setLogins({ claude: 'in', agy: 'out', codex: 'out', grok: 'out' });
  await open(['claude', 'codex']);
  const menuBox = page.locator('#model-switch-menu');

  await test.step('the accounts window leaves Codex checked as logged out', async () => {
    await clickTile(office.console);
    await expect.poll(async () => (await accounts())?.accounts.find((a) => a.id === 'codex')?.login, { timeout: WALK_TIMEOUT }).toBe('logged_out');
    await page.keyboard.press('Escape');
    await expect.poll(accounts).toBeNull();
  });

  await test.step('logged in since, agy lists one more model, and the status check takes 4 s: the old list shows, detecting', async () => {
    setLogins({ claude: 'in', agy: 'out', codex: 'in', grok: 'out' });
    writeFileSync(slowFile, '4000');
    // The fake agy's second answer: isolated mode reads the data dir's list again only when the menu detects.
    appendFileSync(join(dataDir, 'agy-models.txt'), 'gemini-5-flash-high\tGemini 5 Flash (High)\n');
    const before = statusRuns().length;
    await openMenu();
    await page.keyboard.press('Enter');
    await expect(menuBox).toContainText('偵測模型中…', { timeout: 2_500 });
    await expect(menuBox).toContainText('（預設模型）（未登入）');
    expect((await menu())!.models.map((m) => m.key)).not.toContain('agy:gemini-5-flash');
    expect(await menu()).toMatchObject({ step: 'model', detect: 'running' });
    await shot('09-menu-detecting');
    await expect.poll(async () => (await menu())?.detect, { timeout: 10_000 }).toBe('done');
    await expect(menuBox).toContainText('已更新');
    await expect(menuBox).not.toContainText('（未登入）');
    expect(statusRuns().slice(before)).toEqual(['start codex', 'end codex']);
  });

  await test.step('the new model sits in agy\'s rows, and the cursor stayed on Claude Code Opus', async () => {
    const after = (await menu())!;
    expect(after.models.map((m) => m.key)).toContain('agy:gemini-5-flash');
    expect(after.selectedModel).toBe('claude:opus');
    for (let i = 0; i < after.models.findIndex((m) => m.key === 'agy:gemini-5-flash'); i++) await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await menu())?.selectedModel).toBe('agy:gemini-5-flash');
    await expect(menuBox.locator('.selected')).toContainText('agy · Gemini 5 Flash');
    await shot('10-menu-detected-new-model');
  });
});
