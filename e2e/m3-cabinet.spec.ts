import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { permissionRequest } from '../fixtures/hook-payloads.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { CabinetViewDump, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm3-cabinet');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const SECRET = 'SECRET_PLUGIN_BODY_MUST_NOT_APPEAR';
/** The time a walking key needs to finish its step, or to prove it did nothing. */
const SETTLE_MS = 400;
/** Below the left cabinet tile: next to the cabinet, and not next to the file icon. */
const BESIDE = { x: office.cabinet[0].x, y: office.cabinet[0].y + 1 };
const LIST_HINT = '←→ 分頁 · ↑↓ 選擇 · Enter 打開 · Esc 關閉';
const ABOUT = '看 Claude Code 的設定檔、技能，和辦公室的使用說明（只能看，不能改）';
const READ_ROWS = 18;

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;
let page: Page;

const cabinetDir = () => join(dataDir, 'cabinet');

/** An isolated office. Main's `Notification.show` is replaced first, and the page mutes every sound it plays. */
async function open(): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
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

/** A raw Claude Code hook payload, converted and redacted like the real hook. */
function hook(payload: object): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), 'hook'], { input: JSON.stringify(payload), env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

const state = () => page.evaluate(() => window.__pixelOffice.state());
const cabinet = async () => (await state()).cabinet;
const playerTile = async () => (await state()).player.tile;
const box = () => page.locator('#file-cabinet');
/** The window's lines, top to bottom. */
const lines = () => box().locator('div').allTextContents();
const rows = () => box().locator('div.row, div.selected').allTextContents();
const fileLines = () => box().locator('div.text').allTextContents();
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const clickTile = (tile: Tile) => page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM);

async function press(key: string): Promise<void> {
  await page.keyboard.press(key);
  await page.waitForTimeout(SETTLE_MS);
}

/** From the spawn up the clear column under the cabinet to the tile below it. */
async function walkToCabinet(): Promise<void> {
  for (let i = office.spawn.x; i < BESIDE.x; i++) await press('ArrowRight');
  for (let i = office.spawn.y; i > BESIDE.y; i--) await press('ArrowUp');
  expect(await playerTile()).toEqual(BESIDE);
}

/** Every text the window shows from now on, to check that no full path ever reaches it. */
async function recordText(): Promise<void> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __cabinetText: string[] }).__cabinetText = seen;
    const el = document.getElementById('file-cabinet')!;
    new MutationObserver(() => seen.push(el.textContent ?? '')).observe(el, { childList: true, subtree: true, characterData: true });
  });
}
const recorded = () => page.evaluate(() => (window as unknown as { __cabinetText: string[] }).__cabinetText);

/** The dump on the list: some row selected, nothing open, no error. */
const listDump = (over: Partial<CabinetViewDump>) => ({ tab: 'claude_md', selectedIndex: 0, selectedId: expect.any(String) as unknown, viewingId: null, itemCount: 0, error: null, scrollTop: 0, ...over });

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('M3-U4 the file cabinet: Enter beside it lists three tabs; a skill reads and scrolls, a plugin skill shows only its name; no full path', async () => {
  // A long body for demo-search, written into this run's copy, so the reading view has something to scroll.
  appendFileSync(join(cabinetDir(), 'skills', 'demo-search', 'SKILL.md'), Array.from({ length: 60 }, (_, i) => `step ${i + 1}`).join('\n'));
  await open();
  await recordText();

  await test.step('Enter away from the cabinet does nothing', async () => {
    await press('Enter');
    expect(await cabinet()).toBeNull();
  });

  await test.step('Enter beside the cabinet opens the CLAUDE.md tab: the global and the project files, the project name', async () => {
    await walkToCabinet();
    await press('Enter');
    await expect.poll(cabinet).toEqual(listDump({ itemCount: 3 }));
    expect(await lines()).toEqual(['檔案櫃', ABOUT, '【CLAUDE.md】  技能  外掛技能  使用說明', '專案：project', '▶ 全域 · CLAUDE.md', '  專案 · CLAUDE.md', '  專案 · .claude/CLAUDE.md', LIST_HINT]);
    expect(await box().evaluate((el) => [getComputedStyle(el).pointerEvents, document.activeElement === el, [...new Set([...el.querySelectorAll('*')].map((e) => e.tagName))]])).toEqual(['none', false, ['DIV']]);
    const rect = (await box().boundingBox())!;
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(960);
    expect(rect.y + rect.height).toBeLessThanOrEqual(672);
    await shot('01-tab-claude-md');
  });

  await test.step('→ shows the skills with their scopes, → again the plugin skill with its plugin and description', async () => {
    await press('ArrowDown');
    await press('ArrowRight');
    expect(await cabinet()).toEqual(listDump({ tab: 'skills', itemCount: 3 }));
    expect(await rows()).toEqual([
      '▶ 全域 · demo-review · Fake skill for the demo cabinet. Reviews a pretend diff.',
      '  全域 · demo-search · Fake skill for the demo cabinet. Searches a pretend index.',
      '  專案 · demo-deploy · Fake project skill for the demo cabinet. Deploys a pretend build.',
    ]);
    await shot('02-tab-skills');
    await press('ArrowRight');
    expect(await cabinet()).toEqual(listDump({ tab: 'plugins', itemCount: 1 }));
    expect(await rows()).toEqual(['▶ demo-toolkit · demo-lint · Fake plugin skill for the demo cabinet. Lints a pretend file.']);
    await shot('03-tab-plugins');
  });

  await test.step('Enter on the plugin skill shows only its name and description; its body is nowhere', async () => {
    await press('Enter');
    const { selectedId } = (await cabinet())!;
    expect(await cabinet()).toEqual(listDump({ tab: 'plugins', itemCount: 1, viewingId: selectedId }));
    expect(await lines()).toEqual(['demo-lint', 'demo-toolkit', 'Fake plugin skill for the demo cabinet. Lints a pretend file.', '外掛技能只顯示名稱和說明', '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單']);
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(SECRET);
    expect(JSON.stringify(await state())).not.toContain(SECRET);
    await shot('04-plugin');
    await press('Backspace');
    expect(await cabinet()).toEqual(listDump({ tab: 'plugins', itemCount: 1 }));
  });

  await test.step('Enter on the second skill shows its title, its ~ path and its body as plain text', async () => {
    await press('ArrowLeft');
    await press('ArrowDown');
    await press('Enter');
    await expect.poll(fileLines).toContain('# Demo search');
    const dump = (await cabinet())!;
    expect(dump).toEqual(listDump({ tab: 'skills', selectedIndex: 1, itemCount: 3, viewingId: dump.selectedId }));
    const [title, path] = await lines();
    expect(title).toBe('demo-search');
    expect(path).toMatch(/^~[\\/].*[\\/]cabinet[\\/]skills[\\/]demo-search[\\/]SKILL\.md$/);
    expect((await fileLines()).slice(0, 4)).toEqual(['---', 'name: demo-search', 'description: Fake skill for the demo cabinet. Searches a pretend index.', '---']);
    expect(await fileLines()).toHaveLength(READ_ROWS);
    await shot('05-reading-skill');
  });

  await test.step('↓ scrolls a line, PageDown a page, ↑ back a line', async () => {
    const before = await fileLines();
    await press('ArrowDown');
    expect((await cabinet())?.scrollTop).toBe(1);
    expect(await fileLines()).toEqual([...before.slice(1), expect.any(String)]);
    await press('PageDown');
    expect((await cabinet())?.scrollTop).toBe(1 + READ_ROWS);
    expect((await fileLines())[0]).toMatch(/^step \d+$/);
    await press('ArrowUp');
    expect((await cabinet())?.scrollTop).toBe(READ_ROWS);
    await shot('06-reading-scrolled');
  });

  await test.step('Backspace goes back with the row kept; Esc closes', async () => {
    await press('Backspace');
    expect(await cabinet()).toEqual(listDump({ tab: 'skills', selectedIndex: 1, itemCount: 3 }));
    expect((await rows())[1]).toMatch(/^▶ 全域 · demo-search/);
    await press('Escape');
    expect(await cabinet()).toBeNull();
    await expect(box()).toBeHidden();
  });

  await test.step('no path with a drive letter ever showed, and the player never moved', async () => {
    const seen = await recorded();
    expect(seen.length).toBeGreaterThan(5);
    for (const text of seen) expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
    expect(seen.join('\n')).not.toContain(SECRET);
    expect(await playerTile()).toEqual(BESIDE);
  });
});

test('M3-U4 while the cabinet is open, arrows never walk, the menu and the log never open, and the inspect card hides', async () => {
  await open();
  await walkToCabinet();

  await test.step('with another window focused, Enter beside the cabinet does not open it', async () => {
    await app!.evaluate(({ BrowserWindow }) => new BrowserWindow({ width: 200, height: 200, title: 'other' }).focus());
    await expect.poll(() => page.evaluate(() => window.pixelApi.isWindowFocused())).toBe(false);
    await press('Enter');
    expect(await cabinet()).toBeNull();
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() !== 'other')!.focus());
    await expect.poll(() => page.evaluate(() => window.pixelApi.isWindowFocused())).toBe(true);
  });

  await test.step('a waiting visitor opens its inspect card beside the player', async () => {
    hook(permissionRequest('Bash', { command: 'rm -rf build' }));
    await expect.poll(async () => (await state()).popup?.instanceId, { timeout: 20_000 }).toBe('model:opus');
    await expect(page.locator('#inspect-popup')).toBeVisible();
  });

  await test.step('Enter opens the cabinet and the card hides', async () => {
    await press('Enter');
    await expect.poll(async () => (await cabinet())?.itemCount).toBe(3);
    const now = await state();
    // Opus still talks beside the player, so only the cabinet can be hiding its card.
    expect(now.creatures.find((c) => c.id === 'opus')?.visit).toBe('talking');
    expect(now.popup).toBeNull();
    await expect(page.locator('#inspect-popup')).toBeHidden();
  });

  await test.step('arrows and M stay in the cabinet; a click on the file icon only closes it (12/10 第 8 點)', async () => {
    for (const key of ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowLeft', 'm']) await press(key);
    await page.waitForTimeout(SETTLE_MS);
    let now = await state();
    expect(now.player).toMatchObject({ tile: BESIDE, moving: false });
    expect(now.modelMenu).toBeNull();
    expect(now.logView).toBeNull();
    expect(now.cabinet).toEqual(listDump({ itemCount: 3 }));
    await clickTile(office.file);
    await expect.poll(cabinet).toBeNull();
    await page.waitForTimeout(SETTLE_MS);
    now = await state();
    expect(now.player).toMatchObject({ tile: BESIDE, moving: false, route: null });
    expect(now.modelMenu).toBeNull();
    expect(now.logView).toBeNull();
  });

  await test.step('once closed, the arrows walk again', async () => {
    await press('ArrowDown');
    expect(await playerTile()).toEqual({ x: BESIDE.x, y: BESIDE.y + 1 });
  });
});

test('M3-U4 a CLAUDE.md over 256 KB shows the truncated note; an empty tab and an unreadable index say so plainly', async () => {
  // Written into this run's copy only: a big global CLAUDE.md, and a plugin index that is not JSON.
  writeFileSync(join(cabinetDir(), 'CLAUDE.md'), Array.from({ length: 12_000 }, (_, i) => `line ${i + 1} of a very big pretend CLAUDE.md`).join('\n'));
  writeFileSync(join(cabinetDir(), 'plugins', 'installed_plugins.json'), 'not json');
  await open();
  await walkToCabinet();
  await press('Enter');
  await expect.poll(async () => (await cabinet())?.itemCount).toBe(3);

  await test.step('the unreadable index is one plain line with a count, never its error', async () => {
    expect(await lines()).toContain('有 1 個項目讀不到，已略過');
    expect((await box().textContent())!).not.toMatch(/json|installed_plugins/i);
  });

  await test.step('the big file opens with the 256 KB note and pages down', async () => {
    await press('Enter');
    await expect.poll(lines).toContain('檔案太大，只顯示前 256 KB');
    expect((await fileLines())[0]).toBe('line 1 of a very big pretend CLAUDE.md');
    await press('PageDown');
    expect((await fileLines())[0]).toBe(`line ${READ_ROWS + 1} of a very big pretend CLAUDE.md`);
    await shot('07-truncated');
    await press('Escape');
  });

  await test.step('the plugins tab is empty and says so', async () => {
    await press('ArrowRight');
    await press('ArrowRight');
    expect(await cabinet()).toEqual(listDump({ tab: 'plugins', selectedId: null, itemCount: 0 }));
    expect(await lines()).toContain('這裡沒有檔案');
    await shot('08-empty-tab');
  });
});
