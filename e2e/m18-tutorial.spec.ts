/**
 * 12/10 第 7 點: the tutorial, one picture and at most two lines a page. The menu's 「使用說明」 opens it, ←→ turn every
 * page with its picture loaded, Escape or a click outside closes it. A first start opens it by itself once, after the
 * setup window when that one opens by itself too. The demo data says it was seen: these tests take that away.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TUTORIAL_IMAGE, TUTORIAL_PAGES, tutorialImage } from '../src/shared/tutorial.ts';
import type { OfficeStateDump } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm18-tutorial');
const PAGES = TUTORIAL_PAGES.length;
/** How long a start has to open what it opens by itself: main answers within a few frames. */
const START_MS = 1500;

let dir: string;
let dataDir: string;
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeAll(() => {
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
});
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-tutorial-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  env = { ...(process.env as Record<string, string>), PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: join(dir, 'no-terminal.cjs') };
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const settingsFile = () => join(dataDir, 'settings.json');
/** A first start: the office has never shown the tutorial. */
const firstStart = () => rmSync(settingsFile());

async function open(extraEnv: Record<string, string> = {}): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...env, ...extraEnv } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
}
async function close(): Promise<void> {
  await app?.close();
  app = undefined;
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const tutorial = async () => (await state()).tutorial;
const box = () => page.locator('#tutorial');
/** The picture on screen: where it comes from, its words, and its size once loaded (0 while broken). */
const picture = () =>
  box()
    .locator('img')
    .evaluate((img: HTMLImageElement) => ({ src: img.getAttribute('src'), alt: img.alt, complete: img.complete, width: img.naturalWidth, height: img.naturalHeight }));
const words = () => box().locator(':scope > div').allTextContents();

test('M18 the menu’s 「使用說明」 opens the tutorial: ←→ turn every page with its picture, stopping at both ends; Esc closes', async () => {
  await open();
  await page.waitForTimeout(START_MS);
  expect(await tutorial(), 'the demo data has seen it: no tutorial by itself').toBeNull();
  const start = (await state()).player.tile;

  await test.step('M, ↑ to 「使用說明」, Enter: the tutorial on its first page', async () => {
    await page.keyboard.press('m');
    await expect.poll(async () => (await state()).modelMenu?.step).toBe('home');
    await page.keyboard.press('ArrowUp');
    await expect.poll(async () => (await state()).modelMenu?.homeItem).toBe('help');
    await page.keyboard.press('Enter');
    await expect.poll(tutorial).toEqual({ page: 1, pages: PAGES, id: 'welcome', image: tutorialImage('welcome') });
    await expect(box()).toBeVisible();
    await expect(page.locator('#model-switch-menu')).toBeHidden();
  });

  await test.step('← on the first page stays there', async () => {
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(100);
    expect((await tutorial())?.page).toBe(1);
  });

  for (const [i, p] of TUTORIAL_PAGES.entries()) {
    await test.step(`page ${i + 1}: ${p.title}, its picture loaded at ${TUTORIAL_IMAGE.width}×${TUTORIAL_IMAGE.height}, its lines under it`, async () => {
      if (i > 0) await page.keyboard.press('ArrowRight');
      await expect.poll(async () => (await tutorial())?.id).toBe(p.id);
      await expect.poll(async () => (await picture()).complete).toBe(true);
      expect(await picture()).toEqual({ src: `./${tutorialImage(p.id)}`, alt: p.alt, complete: true, width: TUTORIAL_IMAGE.width, height: TUTORIAL_IMAGE.height });
      const text = await words();
      expect(text[0]).toBe(`新手教學 · ${p.title}`);
      expect(text.slice(1, -1)).toEqual([...p.lines]);
      expect(text.at(-1)).toMatch(new RegExp(`^${i + 1} / ${PAGES}　`));
      const rect = (await box().boundingBox())!;
      expect(rect.y + rect.height, 'the window fits the office').toBeLessThanOrEqual(672);
      await page.screenshot({ path: join(SHOTS, `${String(i + 1).padStart(2, '0')}-${p.id}.png`) });
    });
  }

  await test.step('→ on the last page stays there and offers the full manual; the arrows never walked the player', async () => {
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    expect((await tutorial())?.page).toBe(PAGES);
    expect((await words()).at(-1)).toBe(`${PAGES} / ${PAGES}　← 上一頁 · Enter 打開完整使用說明 · Esc 關閉`);
    expect((await state()).player.tile).toEqual(start);
  });

  await test.step('Esc closes it, opening nothing else', async () => {
    await page.keyboard.press('Escape');
    await expect.poll(tutorial).toBeNull();
    await expect(box()).toBeHidden();
    expect((await state()).cabinet).toBeNull();
  });
});

test('M18 a click inside the tutorial does nothing; a click outside closes it, and walks nowhere (12/10 第 8 點)', async () => {
  await open();
  await page.keyboard.press('m');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await tutorial())?.page).toBe(1);
  await page.keyboard.press('ArrowRight');
  const start = (await state()).player.tile;
  const rect = (await box().boundingBox())!;

  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.waitForTimeout(300);
  expect((await tutorial())?.page).toBe(2);

  await page.mouse.click(60, 620);
  await expect.poll(tutorial).toBeNull();
  await page.waitForTimeout(500);
  expect((await state()).player).toMatchObject({ tile: start, moving: false, route: null });
});

test('M18 a first start opens the tutorial by itself once, and remembers it in the data dir', async () => {
  firstStart();
  await open();

  await test.step('it opens on its first page, and settings.json now says it was seen', async () => {
    await expect.poll(tutorial).toMatchObject({ page: 1, id: 'welcome' });
    await expect.poll(() => existsSync(settingsFile()) && JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ tutorialSeen: true });
    await page.screenshot({ path: join(SHOTS, '10-first-start.png') });
    await page.keyboard.press('Escape');
    await expect.poll(tutorial).toBeNull();
  });

  await test.step('the next start leaves it shut', async () => {
    await close();
    await open();
    await page.waitForTimeout(START_MS);
    expect(await tutorial()).toBeNull();
  });
});

test('M18 when the setup window opens by itself too, the tutorial waits until it closes', async () => {
  firstStart();
  // Claude Code has run in the isolated home, nothing set up: the setup window opens by itself.
  const home = join(dataDir, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', 'settings.json'), '{}\n');
  await open({ PIXEL_OFFICE_FAKE_EXE: join(dir, 'Programs', 'Pixel Office', 'Pixel Office.exe') });

  await expect.poll(async () => (await state()).setup?.step).toBe('items');
  await page.waitForTimeout(START_MS);
  expect(await tutorial()).toBeNull();
  expect(existsSync(settingsFile())).toBe(false);

  await page.keyboard.press('Escape');
  await expect.poll(async () => (await state()).setup).toBeNull();
  await expect.poll(tutorial).toMatchObject({ page: 1, id: 'welcome' });
  await expect.poll(() => existsSync(settingsFile())).toBe(true);
  await page.screenshot({ path: join(SHOTS, '11-after-setup.png') });
});
