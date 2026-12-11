/**
 * 12/10 第 8 點: with a window open, a left click outside its box closes it, as Escape pressed until it closes would,
 * and does nothing else: no walk, no tab, no banner. A click inside does nothing, but for one on a row of the menu
 * (12/11 第 3 點, m2.5-model-switch). A busy window stays.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { preToolUse } from '../fixtures/hook-payloads.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { OfficeStateDump, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm17-click-outside');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const WALK_TIMEOUT = 15_000;
/** Long enough for a walk a click started to show. */
const SETTLE_MS = 500;

let dir: string;
let dataDir: string;
let project: string;
let beta: string;
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeAll(() => {
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
});
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-click-outside-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  [project, beta] = ['alpha', 'beta'].map((name) => join(dataDir, name));
  for (const folder of [project, beta]) mkdirSync(folder);
  // A terminal that starts nothing.
  const fake = join(dir, 'fake-terminal.cjs');
  writeFileSync(fake, '');
  env = { ...(process.env as Record<string, string>), PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake };
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function open(): Promise<void> {
  app = await electron.launch({ args: ['.', '--project', project], cwd: ROOT, env });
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
  expect(await page.evaluate(() => window.pixelApi.isolated)).toBe(true);
}

function run(args: string[], input?: string): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env, encoding: 'utf8', input });
  expect(r.status, r.stderr).toBe(0);
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const player = async () => (await state()).player;
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const center = (tile: Tile) => ({ x: (tile.x + 0.5) * TILE_SIZE * ZOOM, y: (tile.y + 0.5) * TILE_SIZE * ZOOM });
const clickTile = (tile: Tile) => page.mouse.click(center(tile).x, center(tile).y);
const box = (selector: string) => page.locator(`#${selector}`).evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
});

/** A floor tile the player could walk to, not where it stands, whose centre lies outside the box of `#id`. */
async function floorOutside(id: string): Promise<Tile> {
  const r = await box(id);
  const at = (await player()).tile;
  for (let y = 0; y < office.rows.length; y++) {
    for (let x = 0; x < office.rows[y].length; x++) {
      if (office.rows[y][x] !== '.' || (x === at.x && y === at.y)) continue;
      const c = center({ x, y });
      // Clear of the tabs at the top too, which a click on would switch rooms.
      if ((c.x < r.left || c.x > r.right || c.y < r.top || c.y > r.bottom) && c.y > 60) return { x, y };
    }
  }
  throw new Error(`no floor outside #${id}`);
}

/**
 * A click in the middle of `#id`'s box, or of its title line for the menu, whose rows take a click (12/11 第 3 點),
 * leaves it open and the player where it was.
 */
async function clickInside(id: string, open: () => Promise<boolean>): Promise<void> {
  const at = (await player()).tile;
  const r = await box(id === 'model-switch-menu' ? `${id} > .title` : id);
  await page.mouse.click((r.left + r.right) / 2, (r.top + r.bottom) / 2);
  await page.waitForTimeout(SETTLE_MS);
  expect(await open()).toBe(true);
  expect(await player()).toMatchObject({ tile: at, moving: false, route: null });
}

/** A click on floor outside `#id`'s box closes it, and the player neither walks nor plans to. */
async function clickOutside(id: string, open: () => Promise<boolean>): Promise<void> {
  const at = (await player()).tile;
  await clickTile(await floorOutside(id));
  await expect.poll(open).toBe(false);
  await page.waitForTimeout(SETTLE_MS);
  expect(await player()).toMatchObject({ tile: at, moving: false, route: null });
}

test('M17 a click outside each window closes it and walks nowhere; a click inside does nothing', async () => {
  await open();
  const menuOpen = async () => (await state()).modelMenu?.open === true;

  await test.step('the menu, on its home step', async () => {
    await page.keyboard.press('m');
    await expect.poll(async () => (await state()).modelMenu?.step).toBe('home');
    await clickInside('model-switch-menu', menuOpen);
    await shot('01-menu-before-click');
    await clickOutside('model-switch-menu', menuOpen);
    await shot('02-menu-closed-by-click');
  });

  await test.step('the menu, from its conversation step at once', async () => {
    await page.keyboard.press('m');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await state()).modelMenu?.selectedController ?? null).toBe('claude');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await state()).modelMenu?.step).toBe('conversation');
    await clickOutside('model-switch-menu', menuOpen);
  });

  await test.step('the AI 找我 log, opened with a click on the file icon', async () => {
    const logOpen = async () => (await state()).logView !== null;
    await clickTile(office.file);
    await expect.poll(logOpen, { timeout: WALK_TIMEOUT }).toBe(true);
    await expect.poll(async () => (await player()).moving).toBe(false);
    await clickInside('find-me-log', logOpen);
    await clickOutside('find-me-log', logOpen);
  });

  await test.step('the file cabinet', async () => {
    const cabinetOpen = async () => (await state()).cabinet !== null;
    await clickTile(office.cabinet[0]);
    await expect.poll(cabinetOpen, { timeout: WALK_TIMEOUT }).toBe(true);
    await expect.poll(async () => (await player()).moving).toBe(false);
    await clickInside('file-cabinet', cabinetOpen);
    await clickOutside('file-cabinet', cabinetOpen);
  });

  await test.step('the workflow board', async () => {
    const boardOpen = async () => (await state()).workflowBoard !== null;
    await clickTile(office.board[0]);
    await expect.poll(boardOpen, { timeout: WALK_TIMEOUT }).toBe(true);
    await expect.poll(async () => (await player()).moving).toBe(false);
    await clickInside('workflow-board', boardOpen);
    await clickOutside('workflow-board', boardOpen);
  });

  await test.step('the accounts window, from the menu\'s 串接模型', async () => {
    const accountsOpen = async () => (await state()).accounts !== null;
    await page.keyboard.press('m');
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await state()).modelMenu?.homeItem).toBe('accounts');
    await page.keyboard.press('Enter');
    await expect.poll(accountsOpen).toBe(true);
    await clickInside('accounts-window', accountsOpen);
    await clickOutside('accounts-window', accountsOpen);
  });

  await test.step('the setup window, from the menu\'s 模型 hook 設定', async () => {
    const setupOpen = async () => (await state()).setup !== null;
    await page.keyboard.press('m');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect.poll(async () => (await state()).modelMenu?.homeItem).toBe('setup');
    await page.keyboard.press('Enter');
    await expect.poll(setupOpen).toBe(true);
    await clickInside('setup-window', setupOpen);
    await clickOutside('setup-window', setupOpen);
  });
});

test('M17 a switch under way keeps the menu open against a click outside; once it answers, the click closes it', async () => {
  await open();
  // Stands in for a slow terminal start. It spawns nothing.
  await app!.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('model-switch:select');
    ipcMain.handle('model-switch:select', () => new Promise((done) => setTimeout(() => done({ ok: false, error: 'stub: the terminal did not start' }), 2500)));
  });
  const menuOpen = async () => (await state()).modelMenu?.open === true;
  await page.keyboard.press('m');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await state()).modelMenu?.selectedController ?? null).toBe('claude');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await state()).modelMenu?.step).toBe('conversation');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await state()).modelMenu?.busy).toBe(true);
  const at = (await player()).tile;
  await clickTile(await floorOutside('model-switch-menu'));
  await page.waitForTimeout(SETTLE_MS);
  expect(await state()).toMatchObject({ modelMenu: { open: true, busy: true }, player: { tile: at, moving: false, route: null } });
  await expect.poll(async () => (await state()).modelMenu?.error, { timeout: 5_000 }).toBe('stub: the terminal did not start');
  await clickOutside('model-switch-menu', menuOpen);
});

test('M17 with the menu open a click on a tab or the Opus banner only closes it: no room switch, no menu opened again', async () => {
  await open();
  const menuOpen = async () => (await state()).modelMenu?.open === true;

  await test.step('a tab', async () => {
    run(['hook'], JSON.stringify({ ...preToolUse('Edit', { file_path: 'b.ts', old_string: 'a', new_string: 'b' }, 'toolu_m17_1'), session_id: 's-beta', cwd: beta }));
    await expect.poll(async () => (await state()).rooms.map((r) => r.name)).toEqual(['alpha', 'beta']);
    await page.keyboard.press('m');
    await expect.poll(menuOpen).toBe(true);
    await page.locator('#room-tabs .tab').filter({ hasText: 'beta' }).click({ force: true });
    await expect.poll(menuOpen).toBe(false);
    await page.waitForTimeout(SETTLE_MS);
    expect((await state()).currentRoom).toBe('alpha');
    // With no window open the same click switches.
    await page.locator('#room-tabs .tab').filter({ hasText: 'beta' }).click();
    await expect.poll(async () => (await state()).currentRoom).toBe('beta');
    await page.keyboard.press('1');
    await expect.poll(async () => (await state()).currentRoom).toBe('alpha');
  });

  await test.step('the banner that opens the model step closes the open menu instead, and opens it not again', async () => {
    run(['quota', '--model', 'opus', '--used', '100']);
    await expect.poll(async () => (await state()).banner?.offersSwitch, { timeout: 10_000 }).toBe(true);
    await page.keyboard.press('m');
    await expect.poll(async () => (await state()).modelMenu?.step).toBe('home');
    await page.locator('#find-me-banner').click();
    await expect.poll(menuOpen).toBe(false);
    await page.waitForTimeout(SETTLE_MS);
    expect(await menuOpen()).toBe(false);
    // With no window open the same banner opens the model step.
    await page.locator('#find-me-banner').click();
    await expect.poll(async () => (await state()).modelMenu?.step).toBe('model');
  });
});
