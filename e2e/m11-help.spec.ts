import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MANUAL_CHAPTER_IDS } from '../src/shared/manual.ts';
import { TUTORIAL_PAGE_IDS } from '../src/shared/tutorial.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import { LOOKS, type OfficeStateDump, type Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm11-help');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
/** The creatures' names the scene loads, from the built manifest. */
const SHEETS = parseManifest(JSON.parse(readFileSync(join(ROOT, 'dist', 'sprites', 'manifest.json'), 'utf8')));
/** Every look's name: the chapter names each owl, snake and star with its model and colour (12/9 第 3 點). */
const NAMES = LOOKS.map((look) => SHEETS.find((s) => s.id === `creature_${look}`)!.name);
/** A walk across the office, however slow the machine is. */
const WALK_TIMEOUT = 15_000;
const READ_HINT = '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單';
/** What each window says it is for, right under its title. */
const ABOUT = {
  home: '選一項，Enter 進入',
  menu: '選一個模型，開新的終端機接手目前的工作',
  log: '角色來找你的紀錄：誰、哪個專案、發生什麼事，最新的在最上面',
  cabinet: '看 Claude Code 的設定檔、技能，和辦公室的使用說明（只能看，不能改）',
  board: '決定多模型分工裡每個席位由誰做；寫入後，新開的 Claude Code 照它分工',
};

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-help-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  // A terminal the office starts would only write this file: the help row must never start one.
  writeFileSync(fake(), `require('fs').writeFileSync(${JSON.stringify(record())}, process.argv[2]);\n`);
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** An isolated office, whose every terminal would be the fake one that only records its plan. */
async function open(): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake() } });
  await app.evaluate(({ Notification }) => {
    Notification.prototype.show = () => undefined;
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
  expect(await page.evaluate(() => window.pixelApi.isolated)).toBe(true);
}

const fake = () => join(dir, 'fake-terminal.cjs');
const record = () => join(dir, 'terminal.json');
const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const cabinet = async () => (await state()).cabinet;
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const clickTile = (tile: Tile) => page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM);
const box = () => page.locator('#file-cabinet');
const cabinetLines = () => box().locator('div').allTextContents();
const cabinetRows = () => box().locator('div.row, div.selected').allTextContents();

/** The first two lines of window `id`, and whether its about line shows on screen inside the window. */
async function heading(id: string) {
  const el = page.locator(`#${id}`);
  await expect(el).toBeVisible();
  await expect(el.locator('.about')).toBeVisible();
  const [title, about] = await el.locator(':scope > div').allTextContents();
  const [outer, line] = [(await el.boundingBox())!, (await el.locator('.about').boundingBox())!];
  const inside = line.x >= outer.x && line.y >= outer.y && line.x + line.width <= outer.x + outer.width && line.y + line.height <= outer.y + outer.height;
  const role = await el.locator(':scope > div').nth(1).getAttribute('class');
  return { title, about, role, inside };
}

test('M11 the menu’s 「使用說明」 item opens the tutorial, whose last page opens the cabinet on the manual; a chapter reads, Esc goes back', async () => {
  await open();

  await test.step('M opens the home step: what it is for under the title; the model step says its own', async () => {
    await page.keyboard.press('m');
    await expect.poll(async () => (await state()).modelMenu?.step).toBe('home');
    expect(await heading('model-switch-menu')).toMatchObject({ title: '選單', about: ABOUT.home, role: 'about', inside: true });
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await state()).modelMenu?.selectedController).toBe('claude');
    expect(await heading('model-switch-menu')).toMatchObject({ title: '切換主控', about: ABOUT.menu, role: 'about', inside: true });
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await state()).modelMenu?.step).toBe('home');
  });

  await test.step('↑ from 「切換模型」 wraps to 「使用說明」, the last item', async () => {
    await page.keyboard.press('ArrowUp');
    await expect.poll(async () => (await state()).modelMenu).toMatchObject({ open: true, step: 'home', homeItem: 'help', selectedController: null });
    expect((await page.locator('#model-switch-menu > div').allTextContents()).slice(-2)).toEqual(['▶ 使用說明', '↑↓ 選擇 · Enter 進入 · Esc 關閉']);
    await shot('01-menu-help-row');
  });

  await test.step('Enter closes the menu and opens the tutorial (12/10 第 7 點) on its first page', async () => {
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await state()).tutorial).toEqual({ page: 1, pages: TUTORIAL_PAGE_IDS.length, id: 'welcome', image: 'tutorial/01-welcome.png' });
    expect((await state()).modelMenu).toMatchObject({ open: false, homeItem: null });
    await expect(page.locator('#model-switch-menu')).toBeHidden();
    await expect(page.locator('#tutorial')).toBeVisible();
  });

  await test.step('Enter on the tutorial’s last page closes it and opens the cabinet on the manual tab, starting no terminal', async () => {
    for (let i = 1; i < TUTORIAL_PAGE_IDS.length; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await state()).tutorial?.page).toBe(TUTORIAL_PAGE_IDS.length);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await state()).tutorial).toBeNull();
    await expect.poll(cabinet).toEqual({ tab: 'manual', selectedIndex: 0, selectedId: 'walking', viewingId: null, itemCount: MANUAL_CHAPTER_IDS.length, error: null, scrollTop: 0 });
    expect((await state()).modelMenu).toMatchObject({ open: false, homeItem: null });
    await expect(page.locator('#model-switch-menu')).toBeHidden();
    expect(await heading('file-cabinet')).toMatchObject({ title: '檔案櫃', about: ABOUT.cabinet, role: 'about', inside: true });
    expect((await cabinetLines())[2]).toBe('CLAUDE.md  技能  外掛技能  【使用說明】');
    expect(await cabinetRows()).toEqual([
      '▶ 怎麼走路 · 方向鍵和滑鼠',
      '  辦公室裡的東西 · 每樣東西在哪裡、能做什麼',
      '  角色和顏色 · 每隻角色代表誰、顏色和螢幕亮光',
      '  AI 找我 · 角色什麼時候會走過來找你',
      '  分工板 · 決定多模型分工裡每個席位由誰做',
      '  第一次設定 · 模型 hook 設定：接上 Claude Code、agy 和 Codex',
      '  登入模型 · 控制台和「新增模型」：登入 Claude、Gemini、ChatGPT、Grok',
      '  常見問題 · 角色不動、變灰、按鍵沒反應…',
    ]);
    expect(existsSync(record())).toBe(false);
    await shot('02-manual-list');
  });

  await test.step('Enter on 角色和顏色 reads it: every creature by its manifest name, inside the window, scrolling', async () => {
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await cabinet())?.selectedId).toBe('creatures');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await cabinet())?.viewingId).toBe('creatures');
    const lines = await cabinetLines();
    expect(lines[0]).toBe('角色和顏色');
    expect(lines.at(-1)).toBe(READ_HINT);
    const body = (await box().locator('div.text').allTextContents()).join('\n');
    for (const name of NAMES) expect(body).toMatch(new RegExp(`${name}（[A-Z][a-z]+，`));
    const rect = (await box().boundingBox())!;
    expect(rect.y + rect.height).toBeLessThanOrEqual(672);
    await shot('03-manual-creatures');
    await page.keyboard.press('PageDown');
    await expect.poll(async () => (await cabinet())?.scrollTop).toBeGreaterThan(0);
    await shot('04-manual-creatures-scrolled');
  });

  await test.step('Esc goes back to the chapter list on the same row; a second Esc closes the cabinet', async () => {
    await page.keyboard.press('Escape');
    await expect.poll(cabinet).toMatchObject({ tab: 'manual', viewingId: null, selectedIndex: 2, selectedId: 'creatures', scrollTop: 0 });
    expect((await cabinetRows())[2]).toBe('▶ 角色和顏色 · 每隻角色代表誰、顏色和螢幕亮光');
    await page.keyboard.press('Escape');
    await expect.poll(cabinet).toBeNull();
    await expect(box()).toBeHidden();
  });
});

test('M11 every window says what it is for under its title; the cabinet’s manual is its last tab', async () => {
  await open();

  await test.step('the file icon: the AI 找我 log', async () => {
    await clickTile(office.file);
    await expect.poll(async () => (await state()).logView, { timeout: WALK_TIMEOUT }).not.toBeNull();
    expect(await heading('find-me-log')).toMatchObject({ about: ABOUT.log, role: 'about', inside: true });
    await shot('05-log-about');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await state()).logView).toBeNull();
  });

  await test.step('the cabinet: → three times reaches 使用說明, and → there stays', async () => {
    await clickTile(office.cabinet[0]);
    await expect.poll(async () => (await cabinet())?.itemCount, { timeout: WALK_TIMEOUT }).toBe(3);
    expect(await heading('file-cabinet')).toMatchObject({ title: '檔案櫃', about: ABOUT.cabinet, role: 'about', inside: true });
    await shot('06-cabinet-about');
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await cabinet())?.tab).toBe('manual');
    expect((await cabinet())?.itemCount).toBe(MANUAL_CHAPTER_IDS.length);
  });

  await test.step('the manual reads 第一次設定: the one-click setup first, then both hook snippets by hand; Backspace goes back', async () => {
    for (let i = 0; i < MANUAL_CHAPTER_IDS.indexOf('setup'); i++) await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await cabinet())?.selectedId).toBe('setup');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await cabinet())?.viewingId).toBe('setup');
    const body = (await box().locator('div.text').allTextContents()).join('\n');
    expect(body).toContain('模型 hook 設定');
    expect(body).toContain('~/.claude/settings.json');
    for (let i = 0; i < 3; i++) await page.keyboard.press('PageDown');
    await expect.poll(async () => (await box().locator('div.text').allTextContents()).join('\n')).toContain('~/.gemini/config/hooks.json');
    expect((await box().locator('div.text').allTextContents()).join('\n')).toContain('hook-snippet.json');
    expect(await page.evaluate(() => document.body.innerText)).not.toMatch(/[A-Za-z]:[\\/]/);
    await shot('07-manual-setup');
    await page.keyboard.press('Backspace');
    await expect.poll(cabinet).toMatchObject({ tab: 'manual', viewingId: null, selectedId: 'setup' });
    await page.keyboard.press('Escape');
    await expect.poll(cabinet).toBeNull();
  });

  await test.step('the whiteboard: the workflow board', async () => {
    await clickTile(office.board[1]);
    await expect.poll(async () => (await state()).workflowBoard?.row ?? null, { timeout: WALK_TIMEOUT }).not.toBeNull();
    const board = await heading('workflow-board');
    expect(board).toMatchObject({ about: ABOUT.board, role: 'about', inside: true });
    expect(board.title).toMatch(/^分工板 · 目前：/);
    await shot('08-board-about');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await state()).workflowBoard).toBeNull();
  });
});
