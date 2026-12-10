import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEMO_AGY, DEMO_CLAUDE, DEMO_SNIPPETS, seedDemoConversations } from '../fixtures/conversation-fixtures.ts';
import { findWindowsTerminal, switchTerminalCommand } from '../src/shared/launcher.ts';
import { OFFICE_ROWS, parseOffice } from '../src/shared/office.ts';
import type { ControllerId, CreatureDump, ModelId, SwitchLaunchChoice, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm2.5-model-switch');
const office = parseOffice(OFFICE_ROWS);
const AGY_OPUS: ControllerId = 'agy:claude-opus-5-5-high';
const AGY_SONNET: ControllerId = 'agy:claude-sonnet-5-5-high';
/** The menu from the fixture (12/8): Claude Code, then Opus, Sonnet, Neon and Carbon at Medium and High. */
const FIXTURE_OPTIONS = ['claude', ...['opus-5-5-medium', 'opus-5-5-high', 'sonnet-5-5-medium', 'sonnet-5-5-high'].map((m) => `agy:claude-${m}`), ...['neon-medium', 'neon-high', 'carbon-medium', 'carbon-high'].map((m) => `agy:gemini-4-${m}`)];
/** The time a walking key needs to finish its step, or to prove it did nothing. */
const SETTLE_MS = 400;

let dir: string;
let dataDir: string;
let project: string;
let record: string;
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let page: Page;

const linkExists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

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
const savedController = () => JSON.parse(readFileSync(controllerFile(), 'utf8')) as unknown;
const terminal = () => JSON.parse(readFileSync(record, 'utf8')) as { plan: { file: string; args: string[]; cwd: string }; cwd: string };
/** What the real terminal would run, in `at`: the project, or where a resumed Claude Code conversation started. */
const realPlan = (controller: ControllerId, launch?: SwitchLaunchChoice, at = project) => ({
  ...switchTerminalCommand({ projectDir: at, wtPath: findWindowsTerminal(process.env, linkExists), controller, launch }),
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

/** Opens the menu with M and waits for its rows. */
async function openWithM(): Promise<void> {
  await page.keyboard.press('m');
  await expect.poll(async () => (await menu())?.selectedController ?? null).not.toBeNull();
}

/** Picks `controller`, then its conversation row `row` (12/8), with the keyboard, and waits for the menu to close. */
async function choose(controller: ControllerId, row = 'new'): Promise<void> {
  await openWithM();
  const { selectedIndex, options } = (await menu())!;
  const target = options.indexOf(controller);
  expect(target).toBeGreaterThanOrEqual(0);
  for (let i = selectedIndex; i !== target; i += i < target ? 1 : -1) await page.keyboard.press(i < target ? 'ArrowDown' : 'ArrowUp');
  await expect.poll(async () => (await menu())?.selectedController).toBe(controller);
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

  await test.step('Enter beside the terminal opens the menu: Claude Code, then Opus, Sonnet, Neon and Carbon at Medium and High, the folder name only', async () => {
    await press('Enter');
    await expect.poll(menu).toEqual({ open: true, step: 'model', selectedIndex: 0, selectedController: 'claude', options: FIXTURE_OPTIONS, rows: [], selectedRow: null, busy: false, error: null, helpSelected: false });
    await expect(menuBox()).toBeVisible();
    await expect(menuBox()).toContainText('專案 switch project; demo');
    await expect(menuBox()).toContainText('▶ Claude Code (claude)（目前）');
    const text = await menuBox().textContent();
    expect(text).toContain('agy · Gemini 4 Carbon (High)');
    expect(text).not.toMatch(/\(Low\)|XHigh|Hydrogen|Orchestrator/i);
    expect(text).not.toContain(dir);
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
    await press('Escape');
  });

  await test.step('M opens it anywhere', async () => {
    await walk(['ArrowLeft', 'ArrowLeft', 'ArrowLeft'], spawn);
    await press('m');
    await expect.poll(async () => (await menu())?.open).toBe(true);
    await press('Escape');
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

  await test.step('in the menu, arrows move only the cursor; after Escape they walk at once', async () => {
    // A burst inside one frame: each press moves the cursor once, though Phaser hands the scene some events twice.
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(SETTLE_MS);
    expect(await menu()).toMatchObject({ selectedIndex: 8, selectedController: FIXTURE_OPTIONS[8] });
    await press('ArrowDown'); // 「使用說明」 below the models (12/9 第 5 點)
    expect(await menu()).toMatchObject({ selectedIndex: 9, selectedController: null, helpSelected: true });
    await press('ArrowDown'); // wraps to the top
    await press('ArrowDown');
    await press('ArrowDown');
    expect(await menu()).toMatchObject({ selectedIndex: 2, selectedController: FIXTURE_OPTIONS[2] });
    await press('ArrowUp');
    await press('ArrowLeft');
    await press('ArrowRight');
    expect(await menu()).toMatchObject({ open: true, selectedIndex: 1 });
    expect((await state()).player).toMatchObject({ tile: spawn, moving: false });
    await press('Escape');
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
    await choose(AGY_OPUS);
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

  await test.step('the menu opens on the current controller', async () => {
    await openWithM();
    expect(await menu()).toMatchObject({ selectedController: AGY_OPUS, selectedIndex: FIXTURE_OPTIONS.indexOf(AGY_OPUS) });
    await expect(menuBox()).toContainText('▶ agy · Claude Opus 5.5 (High)（目前）');
    await press('Escape');
  });

  await test.step('choosing Claude Code opens claude and Opus reads the statusline again, without the badge', async () => {
    rmSync(record);
    await choose('claude');
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan('claude'), cwd: project });
    expect(savedController()).toEqual({ controller: 'claude' });
    await expect.poll(async () => (await state()).controller).toBe('claude');
    await expectCreature('opus', { quotaColor: 'normal', remainingPct: 45 });
    await shot('badge-gone');
  });

  await test.step('after a restart on the same data dir, agy is still the controller', async () => {
    await choose(AGY_OPUS);
    await expect.poll(async () => (await state()).controller).toBe(AGY_OPUS);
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

  await test.step('no wt: cmd start powershell, and no argument names the project', async () => {
    await choose(AGY_SONNET);
    await expect.poll(() => existsSync(record)).toBe(true);
    const { plan, cwd } = terminal();
    expect(plan).toEqual({ ...switchTerminalCommand({ projectDir: project, wtPath: null, controller: AGY_SONNET }), cwd: project });
    expect(plan.file).toBe('cmd.exe');
    expect(plan.args.slice(0, 5)).toEqual(['/d', '/c', 'start', 'agy claude-sonnet-5-5-high', 'powershell.exe']);
    expect(plan.args.filter((a) => a.includes('switch project'))).toEqual([]);
    expect(cwd).toBe(project);
    expect(savedController()).toEqual({ controller: AGY_SONNET });
  });

  await test.step('ids the menu never lists are refused straight from the page: no terminal, no saved change', async () => {
    rmSync(record);
    for (const bad of ['agy:gemini-4-neon-low', 'agy:claude-opus-5-5-low', 'agy:claude-opus;calc', 'claude; calc', 'agy:claude-opus-9-9-high', '']) {
      expect(await page.evaluate((c) => window.pixelApi.switchController(c as ControllerId), bad), bad).toEqual({ ok: false, error: expect.any(String) });
    }
    // Choices (12/8): an id the menu never showed, one that is no UUID, a kind gone in v2, Claude Code's picker for agy,
    // and a Claude Code resume while the last list shown was agy's.
    await page.evaluate(() => window.pixelApi.listConversations('agy:claude-sonnet-5-5-high'));
    for (const [controller, choice] of [
      [AGY_SONNET, { kind: 'resume', id: DEMO_AGY.recent }],
      [AGY_SONNET, { kind: 'resume', id: `${DEMO_AGY.recent}; calc` }],
      [AGY_SONNET, { kind: 'continue' }],
      [AGY_SONNET, { kind: 'resume-picker' }],
      ['claude', { kind: 'resume', id: DEMO_CLAUDE.current }],
    ] as const) {
      expect(await page.evaluate(([c, k]) => window.pixelApi.switchController(c as ControllerId, k as SwitchLaunchChoice), [controller, choice] as const), JSON.stringify(choice)).toEqual({
        ok: false,
        error: expect.any(String),
      });
    }
    expect(existsSync(record)).toBe(false);
    expect(savedController()).toEqual({ controller: AGY_SONNET });
    expect((await state()).controller).toBe(AGY_SONNET);
  });
});

test('M2.5-U3 with no project and no agy list the menu still works: warning, busy, and a kept error', async () => {
  rmSync(join(dataDir, 'agy-models.txt'));
  await open([]);

  await test.step('only Claude Code is listed, with the warning', async () => {
    await openWithM();
    expect(await menu()).toMatchObject({ options: ['claude'], selectedController: 'claude', error: null });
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
    const { selectedIndex } = (await menu())!;
    for (let i = selectedIndex; i < FIXTURE_OPTIONS.indexOf(AGY_OPUS); i++) await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await menu())?.selectedController).toBe(AGY_OPUS);
    await page.keyboard.press('Enter');
    await expect.poll(menu).toMatchObject({ open: true, step: 'conversation', selectedController: AGY_OPUS, rows: AGY_ROWS, selectedRow: AGY_ROWS[0], busy: false, error: null });
    await expect(menuBox()).toContainText('agy · Claude Opus 5.5 (High) · 選擇對話');
    await expect(menuBox()).toContainText(`▶ ${DEMO_SNIPPETS[DEMO_AGY.recent]}（`);
    await expect(menuBox()).toContainText(' · 進行中）');
    await expect(menuBox()).toContainText('開新對話（讀 STATE.md）');
    await expect(menuBox()).toContainText('接手未完成的工作（');
    await expect(menuBox()).toContainText(DEMO_SNIPPETS[DEMO_AGY.subfolder]);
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
    await expect(menuBox()).toContainText('▶ agy · Claude Opus 5.5 (High)');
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

  await test.step('Claude Code lists the conversation in use first, and Enter resumes it in the folder it started in', async () => {
    rmSync(record);
    await openWithM();
    for (let i = FIXTURE_OPTIONS.indexOf(AGY_OPUS); i > 0; i--) await page.keyboard.press('ArrowUp');
    await expect.poll(async () => (await menu())?.selectedController).toBe('claude');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.rows ?? []).toEqual([`resume:${DEMO_CLAUDE.current}`, 'new', `resume:${DEMO_CLAUDE.older}`, 'resume-picker']);
    expect((await menu())!.selectedRow).toBe(`resume:${DEMO_CLAUDE.current}`);
    await expect(menuBox()).toContainText(`▶ ${DEMO_SNIPPETS[DEMO_CLAUDE.current]}（`);
    await expect(menuBox()).toContainText(DEMO_SNIPPETS[DEMO_CLAUDE.older]);
    await expect(menuBox()).toContainText('從 Claude 的對話清單挑…');
    await shot('menu-claude-conversations');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.open).toBe(false);
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan('claude', { kind: 'resume', id: DEMO_CLAUDE.current }, start), cwd: start });
    expect(terminal().plan.args.at(-1)).toBe(`claude --resume ${DEMO_CLAUDE.current}`);
  });

  await test.step("with agy's index unreadable, agy still offers a new conversation, with the warning", async () => {
    writeFileSync(join(dataDir, 'agy', 'conversation_summaries.db'), 'not a database');
    await openWithM();
    for (let i = 0; i < FIXTURE_OPTIONS.indexOf(AGY_OPUS); i++) await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await menu())?.selectedController).toBe(AGY_OPUS);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await menu())?.rows ?? []).toEqual(['new']);
    await expect(menuBox().locator('.warning')).toHaveText('讀不到 agy 的對話清單，只能開新對話');
    await press('m');
  });
});
