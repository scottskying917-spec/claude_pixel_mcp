import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEMO_AGY, DEMO_CLAUDE, DEMO_ROWS, seedDemoConversations } from '../fixtures/conversation-fixtures.ts';
import { firstRoomTab } from '../fixtures/terminal-tab.ts';
import { findWindowsTerminal, switchTerminalCommand } from '../src/shared/launcher.ts';
import { linkExists, terminalPrograms } from '../src/shared/system-exe.ts';
import { DOUBLE_CLICK_MS } from '../src/renderer/model-switch-menu.ts';
import { OFFICE_ROWS, parseOffice } from '../src/shared/office.ts';
import type { ClaudeLaunch, ControllerId, CreatureDump, Effort, ModelId, SwitchLaunchChoice, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm2.5-model-switch');
const office = parseOffice(OFFICE_ROWS);
const AGY_OPUS: ControllerId = 'agy:claude-opus-5-5-high';
const AGY_NEON: ControllerId = 'agy:gemini-4-neon-xhigh';
const ALL: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The menu from the fixture (12/9 第 2 點): one row per model, each with the efforts it offers. */
const FIXTURE_MODELS = [
  ...['opus', 'sonnet', 'haiku', 'fable'].map((m) => ({ key: `claude:${m}`, efforts: ALL })),
  { key: 'agy:claude-opus-5-5', efforts: ['low', 'medium', 'high'] },
  { key: 'agy:claude-sonnet-5-5', efforts: ['low', 'medium', 'high'] },
  { key: 'agy:gemini-4-neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { key: 'agy:gemini-4-carbon', efforts: ['low', 'medium', 'high'] },
  { key: 'agy:gemini-4-hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
  ...['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon'].map((id) => ({ key: `agy:${id}`, efforts: [null] })),
];
const rowOf = (key: string) => FIXTURE_MODELS.findIndex((m) => m.key === key);
/** The time a walking key needs to finish its step, or to prove it did nothing. */
const SETTLE_MS = 400;

let dir: string;
let dataDir: string;
let project: string;
let record: string;
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let page: Page;

function emit(args: string[]): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

/** An isolated office; every terminal it opens is the fake one, which only records the plan. */
async function open(args = ['--project', project], extraEnv: Record<string, string> = {}): Promise<void> {
  app = await electron.launch({ args: ['.', ...args], cwd: ROOT, env: { ...env, ...extraEnv } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
}

const state = () => page.evaluate(() => window.__pixelOffice.state());
const menu = async () => (await state()).modelMenu;
const tile = async () => (await state()).player.tile;
const creature = async (id: ModelId): Promise<CreatureDump> => (await state()).creatures.find((c) => c.id === id)!;
const expectCreature = (id: ModelId, fields: Partial<CreatureDump>) => expect.poll(() => creature(id), { timeout: 10_000 }).toMatchObject(fields);
const controllerFile = () => join(dataDir, 'electron-user-data', 'controller.json');
/** The project's own entry in controller.json: each room keeps its own controller (12/10 第 11 點). */
/** The project's own choice, kept by its folder: resolved, and in lower case on Windows (優化第 4 點). */
const savedController = () => (JSON.parse(readFileSync(controllerFile(), 'utf8')) as { projects: Record<string, unknown> }).projects[resolve(project).toLowerCase()];
const terminal = () => JSON.parse(readFileSync(record, 'utf8')) as { plan: { file: string; args: string[]; cwd: string }; cwd: string };
/** What the real terminal would run, in `at`: the project, or where a resumed Claude Code conversation started. */
const realPlan = (controller: ControllerId, launch?: SwitchLaunchChoice, at = project, claude: ClaudeLaunch | null = null) => ({
  // The tab is the project's, even when a resumed conversation runs where it started (12/10 分頁).
  ...switchTerminalCommand({ system: terminalPrograms(), projectDir: at, wtPath: findWindowsTerminal(process.env, linkExists), controller, launch, claude, tab: firstRoomTab(project) }),
  cwd: at,
});
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const menuBox = () => page.locator('#model-switch-menu');

/** Presses `key` and waits long enough for a step it starts to finish. */
async function press(key: string): Promise<void> {
  await page.keyboard.press(key);
  await page.waitForTimeout(SETTLE_MS);
}

/** Presses each key, then waits until the player stands on `to`, however slow the machine is. */
async function walk(keys: string[], to: Tile): Promise<void> {
  for (const key of keys) await press(key);
  await expect.poll(async () => (await state()).player, { timeout: 3_000 }).toMatchObject({ tile: to, moving: false });
}

/** Opens the menu with M, enters 「切換模型」 from its home step (12/10 第 9 點), and waits for the detected rows. */
async function openWithM(): Promise<void> {
  await page.keyboard.press('m');
  await expect.poll(async () => (await menu())?.step).toBe('home');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await menu())?.detect).toBe('done');
  await expect.poll(async () => (await menu())?.selectedController ?? null).not.toBeNull();
}

/** Moves the open menu's cursor to the row `key` with ↑↓, then its effort to `effort` with ←→ (12/9), and waits for both. */
async function toModel(key: string, effort?: Effort | null): Promise<void> {
  const { selectedIndex, models } = (await menu())!;
  const target = models.findIndex((m) => m.key === key);
  expect(target).toBeGreaterThanOrEqual(0);
  for (let i = selectedIndex; i !== target; i += i < target ? 1 : -1) await page.keyboard.press(i < target ? 'ArrowDown' : 'ArrowUp');
  await expect.poll(async () => (await menu())?.selectedModel).toBe(key);
  if (effort === undefined) return;
  const { selectedEffort } = (await menu())!;
  const { efforts } = models[target];
  const by = efforts.indexOf(effort) - efforts.indexOf(selectedEffort);
  for (let i = 0; i < Math.abs(by); i++) await page.keyboard.press(by > 0 ? 'ArrowRight' : 'ArrowLeft');
  await expect.poll(async () => (await menu())?.selectedEffort).toBe(effort);
}

/** Picks the row `key` at `effort`, then its conversation row `row` (12/8), with the keyboard, and waits for the menu to close. */
async function choose(key: string, effort: Effort | null, row = 'new'): Promise<void> {
  await openWithM();
  await toModel(key, effort);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await menu())?.rows.length ?? 0).toBeGreaterThan(0);
  const rowIndex = (await menu())!.rows.indexOf(row);
  expect(rowIndex).toBeGreaterThanOrEqual(0);
  for (let i = 0; i < rowIndex; i++) await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await menu())?.selectedRow).toBe(row);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await menu())?.open).toBe(false);
}

/** Focuses the second window, or the office (every window but that one). */
const focus = (other: boolean) =>
  app!.evaluate(({ BrowserWindow }, o) => BrowserWindow.getAllWindows().find((w) => (w.getTitle() === 'other') === o)!.focus(), other);

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  // `;` is wt's command separator: the folder must still reach it as one argument.
  project = join(dir, 'switch project; demo');
  mkdirSync(project);
  const fake = join(dir, 'fake-terminal.cjs');
  record = join(dir, 'terminal.json');
  writeFileSync(fake, `require('fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ plan: JSON.parse(process.argv[2]), cwd: process.cwd() }));\n`);
  env = { ...(process.env as Record<string, string>), PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake };
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('M2.5-U3 the terminal and M open the menu; an open menu takes every key; only the focused window acts', async () => {
  await open();
  const spawn = office.spawn;
  const beside = { x: office.terminal.x, y: office.terminal.y - 1 };

  await test.step('M is no global shortcut', async () => {
    expect(await app!.evaluate(({ globalShortcut }) => ['M', 'm', 'Enter', 'Space'].filter((k) => globalShortcut.isRegistered(k)))).toEqual([]);
  });

  await test.step('Enter and Space away from the terminal do nothing', async () => {
    expect(await tile()).toEqual(spawn);
    await press('Enter');
    await press('Space');
    expect(await menu()).toBeNull();
    expect(await tile()).toEqual(spawn);
  });

  await test.step('the terminal is solid: the player stops beside it', async () => {
    await walk(['ArrowRight', 'ArrowRight', 'ArrowRight'], beside);
    await press('ArrowDown');
    expect((await state()).player).toMatchObject({ tile: beside, facing: 'down', moving: false });
    await shot('terminal-tile');
  });

  await test.step('Enter beside the terminal opens the model step itself, which detects again: one row per model, Claude Code four ways first, the folder name only', async () => {
    await press('Enter');
    await expect.poll(menu).toEqual({
      open: true,
      step: 'model',
      homeItem: null,
      detect: 'done',
      selectedIndex: 0,
      models: FIXTURE_MODELS,
      selectedModel: 'claude:opus',
      selectedEffort: 'medium',
      selectedController: 'claude',
      selectedClaude: { model: 'opus', effort: 'medium' },
      rows: [],
      selectedRow: null,
      busy: false,
      error: null,
    });
    await expect(menuBox()).toBeVisible();
    await expect(menuBox()).toContainText('專案 switch project; demo · 已更新');
    await expect(menuBox().locator('.selected')).toHaveText(/^▶ Claude Code · Opus +◀ Medium ▶（目前）$/);
    const text = await menuBox().textContent();
    // Eleven of the twelve rows show; the last, an Orchestrator, scrolls in with the cursor.
    for (const name of ['Claude Code · Fable', 'agy · Gemini 4 Hydrogen', 'agy · Orchestrator (Carbon)', '▼ 下面還有 1 個', '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 關閉']) expect(text).toContain(name);
    for (const name of ['串接模型', '模型 hook 設定', '使用說明']) expect(text).not.toContain(name);
    expect(text).not.toContain('agy · Orchestrator (Argon)');
    expect(text).not.toMatch(/\((Low|Medium|High|XHigh)\)/);
    expect(text).not.toContain(dir);
    // Eleven rows show at once, inside the window, one line each, and the efforts start in one column.
    const fits = await menuBox().evaluate((box) => {
      const rows = [...box.querySelectorAll<HTMLElement>('.option, .selected')];
      return { rows: rows.length, oneLine: rows.every((r) => r.scrollHeight <= r.clientHeight + 1), inside: box.getBoundingClientRect().bottom <= window.innerHeight, noSpill: box.scrollWidth <= box.clientWidth };
    });
    expect(fits).toEqual({ rows: 11, oneLine: true, inside: true, noSpill: true });
    await shot('menu-open');
    // A long folder name wraps inside the border instead of running past it.
    const spills = await menuBox().evaluate((box) => {
      box.querySelector('.info')!.textContent = `專案 ${'a-very-long-project-folder-name-'.repeat(6)}`;
      return box.scrollWidth > box.clientWidth;
    });
    expect(spills).toBe(false);
    await press('Escape');
    expect(await menu()).toMatchObject({ open: false });
    await expect(menuBox()).toBeHidden();
    await press('Space');
    await expect.poll(async () => (await menu())?.open).toBe(true);
    await expect.poll(async () => (await menu())?.detect).toBe('done');
    expect((await menu())!.step).toBe('model');
    await press('Escape');
    expect(await menu()).toMatchObject({ open: false });
  });

  await test.step('M opens the home step anywhere (12/10 第 9 點); Enter on 切換模型 lists the models, Esc goes back home', async () => {
    await walk(['ArrowLeft', 'ArrowLeft', 'ArrowLeft'], spawn);
    await press('m');
    await expect.poll(menu).toMatchObject({ open: true, step: 'home', homeItem: 'model', models: [], detect: null });
    await expect(menuBox().locator('> div')).toHaveText(['選單', '選一項，Enter 進入', '▶ 切換模型', '  串接模型（登入 Claude、Gemini、ChatGPT、Grok）', '  模型 hook 設定', '  使用說明', '↑↓ 選擇 · Enter 進入 · Esc 關閉']);
    await shot('menu-home');
    await press('Enter');
    await expect.poll(async () => (await menu())?.detect).toBe('done');
    expect(await menu()).toMatchObject({ step: 'model', selectedModel: 'claude:opus' });
    await expect(menuBox().locator('.hint')).toHaveText('↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 返回');
    await press('Escape');
    expect(await menu()).toMatchObject({ open: true, step: 'home', homeItem: 'model' });
    await press('Escape');
    expect(await menu()).toMatchObject({ open: false });
    await press('Shift+M');
    await expect.poll(async () => (await menu())?.open).toBe(true);
    await press('m'); // M closes it again
    expect(await menu()).toMatchObject({ open: false });
  });

  await test.step('with another window focused no key acts, menu closed or open', async () => {
    await app!.evaluate(({ BrowserWindow }) => new BrowserWindow({ width: 200, height: 200, title: 'other' }).focus());
    await page.waitForFunction(() => !window.pixelApi.isWindowFocused());
    for (const key of ['m', 'Enter', 'ArrowUp']) await press(key);
    expect(await menu()).toMatchObject({ open: false });
    expect(await tile()).toEqual(spawn);

    await focus(false);
    await page.waitForFunction(() => window.pixelApi.isWindowFocused());
    await openWithM(); // the same key works with focus, so the check above is not vacuous
    const before = await menu();

    await focus(true);
    await page.waitForFunction(() => !window.pixelApi.isWindowFocused());
    for (const key of ['ArrowDown', 'Enter', 'Escape', 'm']) await press(key);
    expect(await menu()).toEqual(before);
    expect(existsSync(record)).toBe(false);
    await focus(false);
    await page.waitForFunction(() => window.pixelApi.isWindowFocused());
  });

  await test.step('in the menu, arrows move only the cursor and the effort; once M closes it they walk at once', async () => {
    // A burst inside one frame: each press moves the cursor once, though Phaser hands the scene some events twice.
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(SETTLE_MS);
    expect(await menu()).toMatchObject({ selectedIndex: 8, selectedModel: 'agy:gemini-4-hydrogen', selectedEffort: 'high', selectedController: 'agy:gemini-4-hydrogen-high' });
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(SETTLE_MS);
    expect(await menu()).toMatchObject({ selectedIndex: FIXTURE_MODELS.length - 1, selectedModel: 'agy:gemini-pro-orchestrator-argon' }); // the last model, then the top
    await press('ArrowDown'); // wraps to the top
    await press('ArrowDown');
    expect(await menu()).toMatchObject({ selectedIndex: 1, selectedModel: 'claude:sonnet', selectedEffort: 'medium' });
    // The same burst on ←→ moves the effort a step per press and stops at the end (12/9 D3).
    for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(SETTLE_MS);
    expect(await menu()).toMatchObject({ selectedEffort: 'xhigh', selectedClaude: { model: 'sonnet', effort: 'xhigh' } });
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(SETTLE_MS);
    expect(await menu()).toMatchObject({ selectedIndex: 1, selectedEffort: 'low' });
    expect((await state()).player).toMatchObject({ tile: spawn, moving: false });
    await press('m');
    await walk(['ArrowUp'], { x: spawn.x, y: spawn.y - 1 });
  });

  await test.step('opening the menu mid-walk drops the held arrow, so it does not walk on after closing', async () => {
    const start = await tile();
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction((x) => window.__pixelOffice.state().player.tile.x > x, start.x);
    await page.keyboard.press('m');
    await page.waitForTimeout(SETTLE_MS); // the step under way finishes
    const stopped = await tile();
    await page.waitForTimeout(800); // four steps' worth of time with the key still down
    expect((await state()).player).toMatchObject({ tile: stopped, moving: false });
    await page.keyboard.up('ArrowRight');
    await press('Escape');
    await page.waitForTimeout(800);
    expect((await state()).player).toMatchObject({ tile: stopped, moving: false });
  });
});

test('M2.5 (12/11 第 3、4 點) Escape opens the menu; a left click on a row picks it: an item, a model, 「▼ 還有」, a conversation', async () => {
  await open();
  /** The middle of the menu line that reads `text` (whole, or as a pattern), once it shows. */
  const lineAt = async (text: string | RegExp) => {
    const line = menuBox().locator('> div').filter({ hasText: text }).first();
    await expect(line).toBeVisible();
    const r = (await line.boundingBox())!;
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  /** Left-clicks that line, past the double-click time of the click before, as a person's next click would be. */
  const clickLine = async (text: string | RegExp) => {
    await page.waitForTimeout(DOUBLE_CLICK_MS + 50);
    const { x, y } = await lineAt(text);
    await page.mouse.click(x, y);
  };

  await test.step('Escape with nothing open opens the home step; Escape again closes it', async () => {
    await press('Escape');
    await expect.poll(menu).toMatchObject({ open: true, step: 'home', homeItem: 'model' });
    await shot('esc-opens-menu');
    await press('Escape');
    expect(await menu()).toMatchObject({ open: false });
    expect(await tile()).toEqual(office.spawn);
  });

  await test.step('a click on 「串接模型」 closes the menu and opens 模型帳號, like Enter on it', async () => {
    await press('Escape');
    await expect.poll(async () => (await menu())?.step).toBe('home');
    // A row shows it takes the pointer.
    expect(await menuBox().locator('> div').filter({ hasText: '串接模型' }).evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer');
    await clickLine('串接模型');
    await expect.poll(async () => (await state()).accounts !== null).toBe(true);
    expect(await menu()).toMatchObject({ open: false });
    expect((await state()).player).toMatchObject({ tile: office.spawn, moving: false, route: null });
    await press('Escape');
    await expect.poll(async () => (await state()).accounts).toBeNull();
  });

  await test.step('「切換模型」 by click enters the model step; 「▼ 下面還有」 scrolls to the model out of sight and enters nothing', async () => {
    await press('m');
    await clickLine('切換模型');
    await expect.poll(async () => (await menu())?.detect).toBe('done');
    expect(await menu()).toMatchObject({ step: 'model', selectedIndex: 0 });
    await clickLine(/^▼ 下面還有 1 個$/);
    await expect.poll(async () => (await menu())?.selectedIndex).toBe(FIXTURE_MODELS.length - 1);
    expect(await menu()).toMatchObject({ step: 'model', rows: [] });
    await expect(menuBox()).toContainText('▲ 上面還有 1 個');
    await shot('click-more-scrolled');
  });

  await test.step('a double-click on Claude Code · Sonnet picks it once, at the effort its row shows: its second click opens no conversation (審查第 1 點)', async () => {
    await page.waitForTimeout(DOUBLE_CLICK_MS + 50);
    const { x, y } = await lineAt(/Claude Code · Sonnet/);
    await page.mouse.dblclick(x, y);
    await expect.poll(async () => (await menu())?.rows.length ?? 0).toBeGreaterThan(0);
    await page.waitForTimeout(DOUBLE_CLICK_MS);
    expect(await menu()).toMatchObject({ open: true, step: 'conversation', selectedModel: 'claude:sonnet', selectedEffort: 'medium', busy: false });
    expect(existsSync(record)).toBe(false);
    await shot('click-conversation-step');
  });

  await test.step('then a click on 開新對話 opens its terminal', async () => {
    await clickLine(/^\s*▶?\s*開新對話$/);
    await expect.poll(async () => (await menu())?.open).toBe(false);
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan('claude', { kind: 'new' }, project, { model: 'sonnet', effort: 'medium' }), cwd: project });
    expect((await state()).player).toMatchObject({ tile: office.spawn, moving: false, route: null });
  });
});

test('M2.5-U3 switching from the menu: agy Opus with its badge and quota, back to Claude Code, and a restart keeps agy', async () => {
  emit(['quota', '--model', 'opus', '--used', '10']); // statusline: Opus reads 45% (the fixture's 7d window is tighter)
  // A fresh agy file, so Neon and Hydrogen (one agy group) have a reading that an agy-claude emit could disturb.
  emit(['quota', '--model', 'neon', '--remaining', '40']);
  await open();
  await expectCreature('opus', { quotaColor: 'normal', remainingPct: 45 });
  await expectCreature('neon', { quotaColor: 'normal', remainingPct: 40 });
  await expectCreature('hydrogen', { quotaColor: 'normal', remainingPct: 40 });
  const others = async () => Promise.all((['neon', 'hydrogen'] as const).map(async (id) => ({ ...(await creature(id)) })));
  const othersBefore = await others();

  await test.step('choosing agy Opus 5.5 High opens its terminal in the project, saves it, and moves Opus to agy', async () => {
    await choose('agy:claude-opus-5-5', 'high');
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan(AGY_OPUS), cwd: project });
    expect(savedController()).toEqual({ controller: AGY_OPUS });
    await expect.poll(async () => (await state()).controller).toBe(AGY_OPUS);
    // The fixture's agy Claude group has only 1970 resets: no reading, so gray.
    await expectCreature('opus', { quotaColor: 'gray', remainingPct: null });
    await shot('badge-agy-gray');
  });

  await test.step('emit drives Opus from agy: yellow, then red with a countdown; Neon and Hydrogen do not move', async () => {
    emit(['quota', '--model', 'agy-claude', '--remaining', '5']);
    await expectCreature('opus', { quotaColor: 'yellow', remainingPct: 5 });
    await shot('badge-agy-yellow');
    await page.screenshot({ path: join(SHOTS, 'badge-agy-yellow-closeup.png'), clip: { x: 150, y: 120, width: 240, height: 180 } });
    emit(['quota', '--model', 'agy-claude', '--remaining', '0']);
    await expectCreature('opus', { state: 'exhausted', quotaColor: 'red', remainingPct: 0 });
    expect((await creature('opus')).countdownSec).toBeGreaterThan(0);
    await shot('badge-agy-red');
    await page.screenshot({ path: join(SHOTS, 'badge-agy-red-closeup.png'), clip: { x: 150, y: 90, width: 240, height: 210 } });
    expect(await others()).toEqual(othersBefore);
  });

  await test.step('the menu opens on the current model at its current effort', async () => {
    await openWithM();
    expect(await menu()).toMatchObject({ selectedModel: 'agy:claude-opus-5-5', selectedEffort: 'high', selectedController: AGY_OPUS, selectedIndex: rowOf('agy:claude-opus-5-5') });
    await expect(menuBox().locator('.selected')).toHaveText(/^▶ agy · Claude Opus 5\.5 +◀ High +（目前）$/);
    await shot('menu-current-agy');
    await press('m');
  });

  await test.step('choosing Claude Code Sonnet at XHigh opens claude with that model and effort, and Opus reads the statusline again, without the badge', async () => {
    rmSync(record);
    await choose('claude:sonnet', 'xhigh');
    await expect.poll(() => existsSync(record)).toBe(true);
    const sonnet = { model: 'sonnet', effort: 'xhigh' } as const;
    expect(terminal()).toEqual({ plan: realPlan('claude', undefined, project, sonnet), cwd: project });
    expect(terminal().plan.args.at(-1)).toBe('claude --model sonnet --effort xhigh');
    expect(savedController()).toEqual({ controller: 'claude', claude: sonnet });
    await expect.poll(async () => (await state()).controller).toBe('claude');
    await expectCreature('opus', { quotaColor: 'normal', remainingPct: 45 });
    await shot('badge-gone');
  });

  await test.step('Claude Code\'s row starts on its saved effort next time', async () => {
    await openWithM();
    expect(await menu()).toMatchObject({ selectedModel: 'claude:sonnet', selectedEffort: 'xhigh' });
    await expect(menuBox().locator('.selected')).toHaveText(/^▶ Claude Code · Sonnet +◀ XHigh +▶（目前）$/);
    await press('m');
  });

  await test.step('after a restart on the same data dir, agy is still the controller, and Claude Code\'s launch is kept', async () => {
    await choose('agy:claude-opus-5-5', 'high');
    await expect.poll(async () => (await state()).controller).toBe(AGY_OPUS);
    expect(savedController()).toEqual({ controller: AGY_OPUS, claude: { model: 'sonnet', effort: 'xhigh' } });
    await app!.close();
    await open();
    expect((await state()).controller).toBe(AGY_OPUS);
    await expectCreature('opus', { quotaColor: 'red', remainingPct: 0 });
    await openWithM();
    expect((await menu())!.selectedController).toBe(AGY_OPUS);
  });
});

test('M2.5-U3 without wt the switch opens a console window with the project only as its cwd; refused ids change nothing', async () => {
  await open(['--project', project], { PIXEL_OFFICE_NO_WT: '1' });

  await test.step('no wt: cmd start powershell with the effort ←→ picked (agy Neon XHigh), and no argument names the project', async () => {
    await choose('agy:gemini-4-neon', 'xhigh');
    await expect.poll(() => existsSync(record)).toBe(true);
    const { plan, cwd } = terminal();
    expect(plan).toEqual({ ...switchTerminalCommand({ system: terminalPrograms(), projectDir: project, wtPath: null, controller: AGY_NEON }), cwd: project });
    // By full path, never a bare name the project folder could answer (審查第 1 點).
    expect(plan.file).toMatch(/^[A-Z]:\\.+\\System32\\cmd\.exe$/i);
    expect(plan.args.slice(0, 4)).toEqual(['/d', '/c', 'start', 'agy gemini-4-neon-xhigh']);
    expect(plan.args[4]).toMatch(/^[A-Z]:\\.+\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
    expect(plan.args.at(-1)).toContain('agy --model gemini-4-neon-xhigh -i ');
    expect(plan.args.filter((a) => a.includes('switch project'))).toEqual([]);
    expect(cwd).toBe(project);
    expect(savedController()).toEqual({ controller: AGY_NEON });
  });

  await test.step('ids the menu never lists are refused straight from the page: no terminal, no saved change', async () => {
    rmSync(record);
    for (const bad of ['agy:gemini-4-neon-max', 'agy:gemini-pro-orchestrator-high', 'agy:claude-opus;calc', 'claude; calc', 'agy:claude-opus-9-9-high', '']) {
      expect(await page.evaluate((c) => window.pixelApi.switchController(c as ControllerId), bad), bad).toEqual({ ok: false, error: expect.any(String) });
    }
    // Choices (12/8): an id the menu never showed, one that is no UUID, a kind gone in v2, Claude Code's picker for agy,
    // and a Claude Code resume while the last list shown was agy's.
    await page.evaluate(() => window.pixelApi.listConversations('agy:gemini-4-neon-xhigh'));
    for (const [controller, choice] of [
      [AGY_NEON, { kind: 'resume', id: DEMO_AGY.recent }],
      [AGY_NEON, { kind: 'resume', id: `${DEMO_AGY.recent}; calc` }],
      [AGY_NEON, { kind: 'continue' }],
      [AGY_NEON, { kind: 'resume-picker' }],
      ['claude', { kind: 'resume', id: DEMO_CLAUDE.current }],
    ] as const) {
      expect(await page.evaluate(([c, k]) => window.pixelApi.switchController(c as ControllerId, k as SwitchLaunchChoice), [controller, choice] as const), JSON.stringify(choice)).toEqual({
        ok: false,
        error: expect.any(String),
      });
    }
    expect(existsSync(record)).toBe(false);
    expect(savedController()).toEqual({ controller: AGY_NEON });
    expect((await state()).controller).toBe(AGY_NEON);
  });
});

test('M2.5-U3 with no project and no agy list the menu still works: warning, busy, and a kept error', async () => {
  rmSync(join(dataDir, 'agy-models.txt'));
  await open([]);

  await test.step('only Claude Code is listed, four ways, with the warning', async () => {
    await openWithM();
    expect(await menu()).toMatchObject({ models: FIXTURE_MODELS.slice(0, 4), selectedModel: 'claude:opus', selectedController: 'claude', error: null });
    await expect(menuBox().locator('.warning')).toHaveText('agy models unavailable');
    await expect(menuBox()).toContainText('未綁定專案');
  });

  await test.step('a refused switch keeps the conversation step open with the error', async () => {
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.rows ?? []).toEqual(['new', 'resume-picker']);
    expect((await menu())!.selectedRow).toBe('new');
    await page.keyboard.press('Enter');
    await expect.poll(menu).toMatchObject({ open: true, step: 'conversation', busy: false, error: expect.stringContaining('no project is bound') });
    await expect(menuBox().locator('.error')).toContainText('no project is bound');
    expect(existsSync(record)).toBe(false);
    await shot('menu-error');
  });

  await test.step('while a switch is under way the menu is busy and ignores Enter, Space and Escape', async () => {
    // Stands in for a slow terminal start: the real handler answers too fast to watch. It spawns nothing.
    await app!.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('model-switch:select');
      ipcMain.handle('model-switch:select', () => new Promise((done) => setTimeout(() => done({ ok: false, error: 'stub: the terminal did not start' }), 2500)));
    });
    await page.keyboard.press('Enter');
    await expect.poll(menu).toMatchObject({ open: true, busy: true, error: null });
    await expect(menuBox()).toContainText('切換中…');
    await shot('menu-busy');
    for (const key of ['Enter', 'Space', 'Escape', 'ArrowDown']) await page.keyboard.press(key);
    expect(await menu()).toMatchObject({ open: true, busy: true });
    await expect.poll(menu, { timeout: 5_000 }).toMatchObject({ open: true, busy: false, error: 'stub: the terminal did not start' });
    await press('Escape'); // back to the models
    expect(await menu()).toMatchObject({ open: true, step: 'model', error: null });
    await press('Escape'); // back home
    expect(await menu()).toMatchObject({ open: true, step: 'home' });
    await press('Escape');
    expect(await menu()).toMatchObject({ open: false });
  });
});

test('M2.5-U3 (12/8 v2) the conversation step: this project conversations by what the user last said, Esc goes back; Claude Code resumes the one in use where it started', async () => {
  const start = join(dir, 'launched here; 起點');
  seedDemoConversations({ dataDir, projectDir: project, startDir: start, otherDir: join(dir, 'other project') });
  await open();
  const AGY_ROWS = [`resume:${DEMO_AGY.recent}`, 'new', `resume:${DEMO_AGY.handoff}`, `resume:${DEMO_AGY.subfolder}`];

  await test.step('Enter on agy Opus lists this project newest first by what the user last said, the cursor on the newest', async () => {
    await openWithM();
    await toModel('agy:claude-opus-5-5', 'high');
    await expect.poll(async () => (await menu())?.selectedController).toBe(AGY_OPUS);
    await page.keyboard.press('Enter');
    await expect.poll(menu).toMatchObject({ open: true, step: 'conversation', selectedController: AGY_OPUS, rows: AGY_ROWS, selectedRow: AGY_ROWS[0], busy: false, error: null });
    await expect(menuBox()).toContainText('agy · Claude Opus 5.5 · High · 選擇對話');
    await expect(menuBox()).toContainText(`▶ ${DEMO_ROWS[DEMO_AGY.recent]}（`);
    await expect(menuBox()).toContainText(' · 進行中）');
    await expect(menuBox()).toContainText('開新對話（讀 STATE.md）');
    await expect(menuBox()).toContainText('接手未完成的工作（');
    await expect(menuBox()).toContainText(DEMO_ROWS[DEMO_AGY.subfolder]);
    for (const never of ['/plan', '別的專案', 'untitled', 'Resume']) await expect(menuBox()).not.toContainText(never);
    expect(existsSync(record)).toBe(false);
    await shot('menu-agy-conversations');
    // Long rows stay on one line each and inside the window.
    const fits = await menuBox().evaluate((box) => {
      for (const row of box.querySelectorAll('.option, .selected')) row.textContent = `  ${'a-very-long-conversation-title-'.repeat(6)}`;
      const rows = [...box.querySelectorAll<HTMLElement>('.option, .selected')];
      return { oneLine: rows.every((r) => r.scrollHeight <= r.clientHeight + 1), inside: box.getBoundingClientRect().bottom <= window.innerHeight, noSpill: box.scrollWidth <= box.clientWidth };
    });
    expect(fits).toEqual({ oneLine: true, inside: true, noSpill: true });
  });

  await test.step('Escape goes back to the models with the cursor on agy Opus; Enter comes back on the newest', async () => {
    await press('Escape');
    expect(await menu()).toMatchObject({ open: true, step: 'model', selectedController: AGY_OPUS, rows: [], selectedRow: null });
    await expect(menuBox().locator('.selected')).toHaveText(/^▶ agy · Claude Opus 5\.5 +◀ High$/);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.selectedRow ?? null).toBe(AGY_ROWS[0]);
  });

  await test.step('picking an older conversation resumes it by id in the project, with no hand-off prompt', async () => {
    for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await menu())?.selectedRow).toBe(`resume:${DEMO_AGY.handoff}`);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.open).toBe(false);
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan(AGY_OPUS, { kind: 'resume', id: DEMO_AGY.handoff }), cwd: project });
    expect(savedController()).toEqual({ controller: AGY_OPUS });
  });

  await test.step('Claude Code lists the conversation in use first, and Enter resumes it in the folder it started in, as Opus at Medium', async () => {
    rmSync(record);
    await openWithM();
    await toModel('claude:opus', 'medium');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.rows ?? []).toEqual([`resume:${DEMO_CLAUDE.current}`, 'new', `resume:${DEMO_CLAUDE.older}`, 'resume-picker']);
    expect((await menu())!.selectedRow).toBe(`resume:${DEMO_CLAUDE.current}`);
    await expect(menuBox()).toContainText(`▶ ${DEMO_ROWS[DEMO_CLAUDE.current]}（`);
    await expect(menuBox()).toContainText(DEMO_ROWS[DEMO_CLAUDE.older]);
    await expect(menuBox()).toContainText('從 Claude 的對話清單挑…');
    await shot('menu-claude-conversations');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.open).toBe(false);
    await expect.poll(() => existsSync(record)).toBe(true);
    const opus = { model: 'opus', effort: 'medium' } as const;
    expect(terminal()).toEqual({ plan: realPlan('claude', { kind: 'resume', id: DEMO_CLAUDE.current }, start, opus), cwd: start });
    expect(terminal().plan.args.at(-1)).toBe(`claude --model opus --effort medium --resume ${DEMO_CLAUDE.current}`);
  });

  await test.step("with agy's index unreadable, agy still offers a new conversation, with the warning", async () => {
    writeFileSync(join(dataDir, 'agy', 'conversation_summaries.db'), 'not a database');
    await openWithM();
    await toModel('agy:claude-opus-5-5', 'high');
    await expect.poll(async () => (await menu())?.selectedController).toBe(AGY_OPUS);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.rows ?? []).toEqual(['new']);
    await expect(menuBox().locator('.warning')).toHaveText('讀不到 agy 的對話清單，只能開新對話');
    await press('m');
  });
});
