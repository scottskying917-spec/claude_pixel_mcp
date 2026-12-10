import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { OfficeStateDump, Tile } from '../src/shared/types.ts';
import { BUILT_IN_TEMPLATES, STANDARD_ASSIGNMENT, WORKFLOW_ROLES } from '../src/shared/workflow.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm8-workflow-board');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
/** Right below the board's left half, straight up from the spawn. */
const BELOW = { x: office.board[0].x, y: office.board[0].y + 1 };
const CLAUDE_ONLY = BUILT_IN_TEMPLATES.find((t) => t.id === 'claude-only')!.assignment;

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-workflow-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  mkdirSync(SHOTS, { recursive: true });
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** An isolated office. Main's `Notification.show` only counts, and the page mutes every sound it plays. */
async function open(): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
  await app.evaluate(({ Notification }) => {
    const g = globalThis as { __toasts?: number };
    g.__toasts = 0;
    Notification.prototype.show = () => void (g.__toasts! += 1);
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
const board = async () => (await state()).workflowBoard;
const box = () => page.locator('#workflow-board');
const lines = () => box().locator('div').allTextContents();
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const clickTile = (tile: Tile) => page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM);
const rulesFile = () => join(dataDir, 'claude-rules', 'pixel-office-workflow.md');
const workflowJson = () => JSON.parse(readFileSync(join(dataDir, 'workflow.json'), 'utf8'));
const realToasts = () => app!.evaluate(() => (globalThis as { __toasts?: number }).__toasts ?? 0);

/** A step that moves the player: waits until it has left its tile and stopped, however slow the machine is. */
async function step(key: string): Promise<void> {
  const from = (await state()).player.tile;
  await page.keyboard.press(key);
  await expect
    .poll(async () => {
      const p = (await state()).player;
      return !p.moving && (p.tile.x !== from.x || p.tile.y !== from.y);
    }, { message: `${key} from ${from.x},${from.y}`, timeout: 3_000 })
    .toBe(true);
}
/** A key that must not move the player: time for a step that never comes. */
async function bump(key: string): Promise<void> {
  await page.keyboard.press(key);
  await page.waitForTimeout(400);
}
async function key(name: string): Promise<void> {
  await page.keyboard.press(name);
  await page.waitForTimeout(60);
}

async function walkBelowBoard(): Promise<void> {
  while ((await state()).player.tile.y > BELOW.y) await step('ArrowUp');
  expect((await state()).player.tile).toEqual(BELOW);
}

/** Opens the board by the keyboard, standing below it, and waits for main's answer. */
async function openBoard(): Promise<void> {
  await key('Enter');
  await expect.poll(async () => (await board())?.row).toBe('analysis');
}

/** An agy usage written now, with the Gemini group's weekly window at `weekly` (0..1) until `resetMs`. */
function agyUsage(weekly: number, resetMs: number): void {
  const usage = JSON.parse(readFileSync(join(dataDir, 'agy-usage.json'), 'utf8'));
  const gemini = usage.command.data.groups.find((g: { name: string }) => g.name === 'Gemini Models');
  gemini.buckets = gemini.buckets.map((b: { window: string }) => (b.window === 'weekly' ? { ...b, remaining_fraction: weekly, reset_time: new Date(resetMs).toISOString().replace(/\.\d{3}Z$/, 'Z') } : b));
  writeFileSync(join(dataDir, 'agy-usage.json'), JSON.stringify(usage, null, 2));
}

/** Down from the first role to the template row. */
async function toTemplateRow(): Promise<void> {
  for (const _ of WORKFLOW_ROLES) await key('ArrowDown');
  expect((await board())!.row).toBe('template');
}

test('M8 the board on the wall: solid, opened by Enter beside it or a click, closed by Esc, keys never walk the player', async () => {
  await open();
  await walkBelowBoard();
  await bump('ArrowUp');
  expect((await state()).player).toMatchObject({ tile: BELOW, facing: 'up' });
  expect(await board()).toBeNull();
  await shot('01-board-on-the-wall');

  await openBoard();
  await expect(box()).toBeVisible();
  const text = await lines();
  expect(text[0]).toBe('分工板 · 目前：還沒寫入過（照 CLAUDE.md 的分工） · 草稿未寫入');
  expect(text.some((l) => /▶ 階段 1 分析 +◀ Neon High（推薦） +▶ Gemini 每週/.test(l))).toBe(true);
  expect(text.some((l) => /X 研究 +Grok（推薦） +Grok 未量測/.test(l))).toBe(true);
  expect(await box().evaluate((el) => [getComputedStyle(el).pointerEvents, document.activeElement === el])).toEqual(['none', false]);
  await shot('02-board-open');

  // Arrows move the cursor, never the player; nothing is written until Enter.
  await key('ArrowDown');
  await key('ArrowLeft');
  expect((await state()).player.tile).toEqual(BELOW);
  expect(existsSync(rulesFile())).toBe(false);
  await key('Escape');
  expect(await board()).toBeNull();
  await expect(box()).toBeHidden();

  // A click on either half opens it too; Esc drops the draft.
  await clickTile(office.board[1]);
  await expect.poll(async () => (await board())?.draft).toEqual(STANDARD_ASSIGNMENT);
  await key('Escape');
  expect(existsSync(join(dataDir, 'workflow.json'))).toBe(false);
});

test('M8 change an option and write: the rules file in the data dir says it, and the office reports it', async () => {
  await open();
  await walkBelowBoard();
  await openBoard();
  await key('ArrowRight'); // 階段 1 分析: Carbon High
  expect((await board())!.draft!.analysis).toBe('agy:gemini-4-carbon-high');
  await key('Enter');
  await expect.poll(async () => (await board())?.dirty).toBe(false);
  const written = readFileSync(rulesFile(), 'utf8');
  expect(written).toContain('# 多模型分工（像素辦公室產生）');
  expect(written).toContain('- 模板：自訂分工\n');
  expect(written).toContain('| 三階段的階段 1 分析（寫 `.ai/plan.md`） | Carbon High | 透過 gemini-neon（agy -p），模型 gemini-4-carbon-high；結果存到 .ai/plan.md，conversation_id 記到 STATE.md |');
  expect(written).not.toContain('\r');
  expect(workflowJson().active.assignment).toEqual({ ...STANDARD_ASSIGNMENT, analysis: 'agy:gemini-4-carbon-high' });
  const after = await state();
  expect(after.workflow).toMatchObject({ active: { assignment: { analysis: 'agy:gemini-4-carbon-high' }, templateId: null }, templateName: null });
  expect((await lines()).join('\n')).toContain('已寫入。新的 session 才會照新分工；目前的 session 請它重讀');
  expect((await lines())[0]).toBe('分工板 · 目前：自訂分工');
  await shot('03-written');

  // The last row deletes the rules file: new sessions follow CLAUDE.md again.
  for (let i = 0; i < 10; i++) await key('ArrowDown');
  expect((await board())!.row).toBe('off');
  await key('Enter');
  await expect.poll(async () => (await state()).workflow?.active).toBeNull();
  expect(existsSync(rulesFile())).toBe(false);
  expect(workflowJson().active).toBeNull();
  expect((await lines())[0]).toBe('分工板 · 目前：還沒寫入過（照 CLAUDE.md 的分工） · 草稿未寫入');
  await shot('03b-disabled');
});

test('M8 templates: apply 只用 Claude, save the draft as 自訂 1, delete it; a built-in one cannot be deleted', async () => {
  await open();
  await walkBelowBoard();
  await openBoard();
  await toTemplateRow();
  await key('ArrowRight');
  expect((await board())!.template).toBe('claude-only');
  await key('Enter');
  expect(await board()).toMatchObject({ row: 'expiry', draft: CLAUDE_ONLY, draftTemplate: 'claude-only' });
  await key('Enter');
  await expect.poll(async () => (await state()).workflow?.templateName).toBe('只用 Claude');
  const written = readFileSync(rulesFile(), 'utf8');
  expect(written).toContain('- 模板：只用 Claude');
  expect(written).toContain('| 階段 3 程式碼審查（高風險） | Fable 子代理 medium |');
  expect(written).toContain('| pstack arena 評審席的 inherit-parent 席 | 空著 |');

  // A mix saved as a template, then deleted.
  await key('ArrowUp');
  await key('ArrowUp'); // 大量讀檔
  await key('ArrowRight');
  await key('s');
  await expect.poll(async () => (await board())?.template).toBe('custom-1');
  expect(workflowJson().custom.map((t: { id: string; name: string }) => [t.id, t.name])).toEqual([['custom-1', '自訂 1']]);
  await shot('04-template-saved');
  await key('Delete');
  await expect.poll(() => workflowJson().custom).toEqual([]);
  await key('ArrowLeft');
  expect((await board())!.template).toBe('claude-only');
  await key('Delete');
  expect((await board())!.error).toBe('內建模板不能刪除');
});

test('M8 an option paused in the bound STATE.md is grayed with its return time, and can still be picked', async () => {
  const until = Date.now() + 50 * 3_600_000;
  writeFileSync(join(dataDir, 'STATE.md'), `# STATE\n\n## 額度\n- gemini-4-neon-high exhausted_at=${new Date().toISOString()} resets_at=${new Date(until).toISOString()}\n`);
  await open();
  await walkBelowBoard();
  await openBoard();
  const analysis = box().locator('div.selected');
  await expect(analysis).toHaveClass(/paused/);
  await expect(analysis).toHaveText(/階段 1 分析 +◀ Neon High（推薦） +▶ .*（額度用完，\d\d\/\d\d \d\d:\d\d 恢復）$/);
  expect(await lines()).toContain('這個選項的額度用完了：仍可寫入，但 Claude 會先照額度備援改用下一順位');
  // Bulk reading defaults to the same Neon High, so it is grayed too; Google research is the controller's WebSearch.
  expect((await lines()).find((l) => l.includes('大量讀檔'))).toContain('額度用完');
  expect((await lines()).find((l) => l.includes('Google 研究'))).not.toContain('額度用完');
  await shot('05-paused');
});

test('M8 a Gemini week that ran low and came back: Neon comes to say so, Tier 1, with no real toast', async () => {
  await open();
  const before = (await state()).notifications;
  const reset = Date.now() + 3_000;
  agyUsage(0.05, reset);
  await expect.poll(() => (existsSync(join(dataDir, 'workflow.json')) ? workflowJson().lowQuotas.gemini?.remainingPct : null), { timeout: 10_000 }).toBe(5);
  await page.waitForTimeout(Math.max(0, reset - Date.now()) + 200);
  agyUsage(1, reset + 7 * 24 * 3_600_000);
  await expect.poll(async () => (await state()).banner?.summary, { timeout: 10_000 }).toBe('Gemini 每週額度恢復了');
  const after = await state();
  expect(after.banner).toMatchObject({ model: 'neon', offersSwitch: false, offersWorkflow: false });
  expect(after.notifications.tier1).toBe(before.tier1 + 1);
  expect(after.notifications.toast).toBe(before.toast + 1);
  expect(await realToasts()).toBe(0);
  const log = readFileSync(join(dataDir, 'find-me.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  expect(log.filter((e) => e.reason === 'quota_reset')).toEqual([expect.objectContaining({ model: 'neon', tier: 1, summary: 'Gemini 每週額度恢復了' })]);
  expect(workflowJson().lowQuotas).toEqual({});
  await shot('06-quota-reset');
});

test('M8 a workflow until the Gemini reset: it runs out, Opus says so, and a click on the banner restores the standard one', async () => {
  await open();
  await walkBelowBoard();
  const reset = Date.now() + 8_000;
  agyUsage(0.6, reset);
  await openBoard();
  await toTemplateRow();
  await key('ArrowRight');
  await key('Enter');
  await key('ArrowRight'); // 到 Gemini 每週額度重置
  expect((await board())!.expiry).toBe('gemini');
  await key('Enter');
  await expect.poll(async () => (await state()).workflow?.active?.expiry).toEqual({ kind: 'until-reset', group: 'gemini', atMs: Date.parse(new Date(reset).toISOString().replace(/\.\d{3}Z$/, 'Z')) });
  expect(readFileSync(rulesFile(), 'utf8')).toMatch(/期限：到 \d{4}-\d\d-\d\d \d\d:\d\d [+-]\d\d:\d\d（Gemini 每週額度重置）/);
  await key('Escape');

  await expect.poll(async () => (await state()).banner?.summary, { timeout: 15_000 }).toBe('暫行分工到期，點這裡改回標準分工');
  expect((await state()).banner).toMatchObject({ model: 'opus', offersWorkflow: true });
  expect(await page.locator('#find-me-banner').evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer');
  expect(workflowJson()).toMatchObject({ expiryNoticeSent: true, active: { templateId: 'claude-only' } });
  await shot('07-expired');

  await page.locator('#find-me-banner').click();
  await expect.poll(async () => (await board())?.row).toBe('expiry');
  expect(await board()).toMatchObject({ draft: STANDARD_ASSIGNMENT, expiry: 'none', dirty: true, notice: '已放入標準分工：按 Enter 寫入就改回來' });
  await shot('08-restore');
  await key('Enter');
  await expect.poll(async () => (await state()).workflow?.templateName).toBe('標準分工（推薦）');
  expect(readFileSync(rulesFile(), 'utf8')).toContain('期限：一直用，直到使用者在分工板改掉。');
  expect(workflowJson()).toMatchObject({ expiryNoticeSent: false, active: { templateId: 'standard', expiry: { kind: 'none' } } });
  expect(await realToasts()).toBe(0);
});
