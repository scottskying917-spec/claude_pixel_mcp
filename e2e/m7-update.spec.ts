import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { OfficeStateDump, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm7-update');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const BOX = office.updateBox;

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-update-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  mkdirSync(SHOTS, { recursive: true });
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** The isolated stand-in for GitHub Releases: the version on offer, and how many downloads fail first. Read at start. */
const offer = (body: object) => writeFileSync(join(dataDir, 'fake-update.json'), JSON.stringify(body));
const installRecord = () => join(dataDir, 'update-install.json');

async function open(): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const update = async () => (await state()).update;
const banner = () => page.locator('#update-banner');
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const clickTile = (tile: Tile) => page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM);

/** One arrow press, then time for the step to finish. */
async function step(key: string): Promise<void> {
  await page.keyboard.press(key);
  await page.waitForTimeout(400);
}

test('M7 no update: no banner, no box, and its tile is plain floor', async () => {
  await open();
  await page.waitForTimeout(500); // the start's check has answered
  expect(await update()).toEqual({ phase: 'none', bannerShown: false });
  await expect(banner()).toBeHidden();
  await expect(page.locator('#update-box-label')).toBeHidden();
  for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowDown']) await step(key);
  expect((await state()).player.tile).toEqual(BOX);
});

test('M7 a new version: banner and glowing box; a click fails once and retries, ✕ closes the banner, Enter by the box installs', async () => {
  offer({ version: '0.2.1', failDownloads: 1 });
  await open();

  await test.step('the banner offers it at the bottom right, and the box stands with its 「新版本」 label', async () => {
    await expect.poll(update).toEqual({ phase: 'available', version: '0.2.1', bannerShown: true });
    await expect(banner()).toBeVisible();
    await expect(banner().locator('.text')).toHaveText('有新版本 0.2.1，點這裡更新');
    await expect(page.locator('#update-box-label')).toBeVisible();
    expect(await banner().evaluate((el) => [getComputedStyle(el).pointerEvents, getComputedStyle(el).cursor, document.activeElement === el])).toEqual(['auto', 'pointer', false]);
    const box = (await banner().boundingBox())!;
    expect(box.x + box.width).toBeGreaterThan(960 - 40);
    expect(box.y + box.height).toBeGreaterThan(672 - 40);
    await shot('01-offer');
  });

  await test.step('the box blocks the way in', async () => {
    for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowDown']) await step(key);
    expect((await state()).player).toMatchObject({ tile: { x: BOX.x, y: BOX.y - 1 }, facing: 'down' });
  });

  await test.step('a click on the banner downloads; the first download fails and says so, and installs nothing', async () => {
    await banner().click();
    await expect.poll(async () => (await update()).phase).toBe('downloading');
    await expect(banner().locator('.text')).toHaveText(/^正在下載新版本 0\.2\.1…\d+%$/);
    await shot('02-downloading');
    await expect.poll(update).toEqual({ phase: 'failed', version: '0.2.1', message: '下載沒有完成', bannerShown: true });
    await expect(banner().locator('.text')).toHaveText('更新失敗：下載沒有完成，點這裡再試一次');
    await shot('03-failed');
    expect(existsSync(installRecord())).toBe(false);
  });

  await test.step('✕ closes the banner; the box stays', async () => {
    await banner().locator('.close').click();
    await expect(banner()).toBeHidden();
    expect(await update()).toEqual({ phase: 'failed', version: '0.2.1', message: '下載沒有完成', bannerShown: false });
    await expect(page.locator('#update-box-label')).toBeVisible();
  });

  await test.step('Enter next to the box tries again: the progress shows, then the silent install that restarts the app', async () => {
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await update()).phase).toBe('downloading');
    await expect(banner()).toBeVisible();
    await expect.poll(update).toEqual({ phase: 'installing', version: '0.2.1', bannerShown: true });
    await expect(banner().locator('.text')).toHaveText('正在安裝，辦公室會自動重新開啟');
    expect(await banner().evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
    await shot('04-installing');
    await expect.poll(() => existsSync(installRecord())).toBe(true);
    expect(JSON.parse(readFileSync(installRecord(), 'utf8'))).toEqual({ version: '0.2.1', silent: true, runAfter: true });
  });
});

test('M7 a click on the box or the banner starts the update, but not while a window is open', async () => {
  offer({ version: '0.2.1' });
  await open();
  await expect.poll(async () => (await update()).phase).toBe('available');

  await test.step('with the AI 找我 log open a click on the box or the banner only closes the log (12/10 第 8 點)', async () => {
    const logOpen = async () => (await state()).logView !== null;
    for (const click of [() => clickTile(BOX), () => banner().click()]) {
      // The click walks the player over to the file icon first, then opens the log.
      await clickTile(office.file);
      await expect.poll(logOpen, { timeout: 10_000 }).toBe(true);
      await expect.poll(async () => (await state()).player.moving).toBe(false);
      const at = (await state()).player.tile;
      // The banner sits over every window, yet waits for it like the box and the project name (Neon review).
      await click();
      await expect.poll(logOpen).toBe(false);
      await page.waitForTimeout(300);
      expect((await update()).phase).toBe('available');
      expect((await state()).player).toMatchObject({ tile: at, moving: false, route: null });
    }
  });

  await test.step('with nothing open it walks to the box, then downloads and installs', async () => {
    await clickTile(BOX);
    await expect.poll(async () => (await state()).player.route?.kind).toBe('update_box');
    expect((await update()).phase).toBe('available');
    await expect.poll(async () => (await update()).phase, { timeout: 15_000 }).toBe('installing');
    const player = (await state()).player.tile;
    expect(Math.abs(player.x - BOX.x) + Math.abs(player.y - BOX.y)).toBe(1);
    await expect.poll(() => existsSync(installRecord())).toBe(true);
  });
});

test('M7 the update banner and a find-me banner stack in the corner without overlapping', async () => {
  offer({ version: '0.2.1' });
  await open();
  await expect(banner()).toBeVisible();
  // A Tier 1 call's banner, as the renderer shows it.
  await page.evaluate(() => {
    const el = document.getElementById('find-me-banner')!;
    el.textContent = 'Opus：這輪做完了';
    el.hidden = false;
  });
  const a = (await banner().boundingBox())!;
  const b = (await page.locator('#find-me-banner').boundingBox())!;
  expect(a.y + a.height).toBeLessThanOrEqual(b.y);
  await shot('05-stacked');
});
