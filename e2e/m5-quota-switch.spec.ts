import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findWindowsTerminal, switchTerminalCommand } from '../src/shared/launcher.ts';
import { firstRoomTab } from '../fixtures/terminal-tab.ts';
import { linkExists, terminalPrograms } from '../src/shared/system-exe.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { ControllerId, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm5-quota-switch');
const AGY_OPUS: ControllerId = 'agy:claude-opus-5-5-high';
const OUT = { model: 'opus', summary: '額度用完了，可以改用 agy Opus', offersSwitch: true, offersWorkflow: false, offersRoom: null };
const ZOOM = 3;
const office = parseOffice(OFFICE_ROWS);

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

/** An isolated office bound to `project`; every terminal it opens is the fake one, which only records the plan. */
async function open(): Promise<void> {
  app = await electron.launch({ args: ['.', '--project', project], cwd: ROOT, env });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
}

const state = () => page.evaluate(() => window.__pixelOffice.state());
const menu = async () => (await state()).modelMenu;
const banner = () => page.locator('#find-me-banner');
const terminal = () => JSON.parse(readFileSync(record, 'utf8')) as { plan: { file: string; args: string[]; cwd: string }; cwd: string };
/** The project's own entry in controller.json: each room keeps its own controller (12/10 第 11 點). */
/** The project's own choice, kept by its folder: resolved, and in lower case on Windows (優化第 4 點). */
const savedController = () => (JSON.parse(readFileSync(controllerFile(), 'utf8')) as { projects: Record<string, unknown> }).projects[resolve(project).toLowerCase()];
const controllerFile = () => join(dataDir, 'electron-user-data', 'controller.json');
const realPlan = (controller: ControllerId) => ({ ...switchTerminalCommand({ system: terminalPrograms(), projectDir: project, wtPath: findWindowsTerminal(process.env, linkExists), controller, tab: firstRoomTab(project) }), cwd: project });
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const clickTile = (tile: Tile) => page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM);

/** Runs Opus's quota out and waits for its banner. */
async function runOut(): Promise<void> {
  emit(['quota', '--model', 'opus', '--used', '100']);
  await expect.poll(async () => (await state()).banner, { timeout: 10_000 }).toEqual(OUT);
}

/** What main does after a toast click for Opus running out (the real toast never shows in isolated mode). */
const toastClicked = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('office:open-model-menu'));

const waitOpen = (controller: ControllerId) => expect.poll(async () => (await menu())?.selectedController ?? null).toBe(controller);
const waitClosed = () => expect.poll(async () => (await menu())?.open).toBe(false);

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  project = join(dir, 'alpha');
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

test('M5 Opus runs out under Claude Code: the banner offers agy Opus, a click opens the menu on it, Enter twice switches', async () => {
  await open();

  await test.step('the banner says so, with a hint line, and takes the mouse', async () => {
    await runOut();
    await expect(banner()).toBeVisible();
    await expect(banner()).toContainText('額度用完了，可以改用 agy Opus');
    await expect(banner().locator('.hint')).toHaveText('點這裡（或按 M）打開切換選單');
    expect(await banner().evaluate((el) => [getComputedStyle(el).pointerEvents, getComputedStyle(el).cursor])).toEqual(['auto', 'pointer']);
    await shot('01-banner');
  });

  await test.step('a click opens the menu with agy Opus (High) picked, and switches nothing yet', async () => {
    await banner().click();
    await waitOpen(AGY_OPUS);
    expect(await menu()).toMatchObject({ open: true, busy: false, error: null });
    expect(existsSync(record)).toBe(false);
    await shot('02-menu-on-agy-opus');
    await page.keyboard.press('Escape');
    await waitClosed();
  });

  await test.step('M, then 切換模型, also starts on agy Opus while it is out; Enter picks it, a second Enter opens a new agy conversation and saves the controller', async () => {
    await page.keyboard.press('m');
    await expect.poll(async () => (await menu())?.step).toBe('home');
    await page.keyboard.press('Enter');
    await waitOpen(AGY_OPUS);
    await page.keyboard.press('Enter');
    // The conversation step (12/8): nothing is remembered for this project yet, so the cursor is on a new conversation.
    await expect.poll(async () => (await menu())?.selectedRow ?? null).toBe('new');
    expect(existsSync(record)).toBe(false);
    await page.keyboard.press('Enter');
    await waitClosed();
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan(AGY_OPUS), cwd: project });
    expect(savedController()).toEqual({ controller: AGY_OPUS });
  });
});

test('M5 a toast click for Opus running out opens the menu on agy Opus; with a window already open it changes nothing', async () => {
  await open();
  await runOut();

  await test.step('with the log window open, a toast click changes nothing, and a banner click only closes the log (12/10 第 8 點)', async () => {
    // The click walks the player over to the file icon first, then opens the log.
    await clickTile(office.file);
    await expect.poll(async () => (await state()).logView, { timeout: 10_000 }).not.toBeNull();
    await toastClicked();
    await page.waitForTimeout(300);
    expect(await menu()).toBeNull();
    expect((await state()).logView).not.toBeNull();
    await banner().click();
    await expect.poll(async () => (await state()).logView).toBeNull();
    await page.waitForTimeout(300);
    expect(await menu()).toBeNull();
  });

  await test.step('with nothing open, it opens the menu on agy Opus', async () => {
    await toastClicked();
    await waitOpen(AGY_OPUS);
    await shot('03-toast-click-menu');
  });

  await test.step('with the menu already open, a second click neither reopens it nor moves the cursor', async () => {
    await page.keyboard.press('ArrowDown');
    const moved = (await menu())!.selectedController;
    expect(moved).not.toBe(AGY_OPUS);
    await toastClicked();
    await page.waitForTimeout(300);
    expect(await menu()).toMatchObject({ open: true, selectedController: moved });
    await page.keyboard.press('Escape');
    await waitClosed();
    expect(existsSync(record)).toBe(false);
  });
});

test('M5 an ordinary banner still ignores the mouse, and the menu starts on Claude Code while Opus has quota', async () => {
  await open();
  emit(['quota', '--model', 'opus', '--used', '40']);
  emit(['notify', '--model', 'opus', '--summary', '這輪做完了']);
  await expect.poll(async () => (await state()).banner, { timeout: 10_000 }).toEqual({ model: 'opus', summary: '這輪做完了', offersSwitch: false, offersWorkflow: false, offersRoom: null });
  expect(await banner().evaluate((el) => [getComputedStyle(el).pointerEvents, el.children.length])).toEqual(['none', 0]);
  await page.keyboard.press('m');
  await expect.poll(async () => (await menu())?.step).toBe('home');
  await page.keyboard.press('Enter');
  await waitOpen('claude');
  await page.keyboard.press('m');
  await waitClosed();
});
