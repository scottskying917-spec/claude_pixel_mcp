import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  AGENT_DESCRIPTION,
  FAKE_KEY,
  KEYED_DESCRIPTION,
  KEYED_DESCRIPTION_SHOWN,
  agentInput,
  agentLaunched,
  permissionRequest,
  postToolUse,
  preToolUse,
  subagentStart,
} from '../fixtures/hook-payloads.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { CreatureDump, ModelId, OfficeStateDump, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm2-visuals');
const ZOOM = 3;
const office = parseOffice(OFFICE_ROWS);
/** Where the player stands to look across a creature's desk. */
const inFrontOf = (id: ModelId): Tile => ({ x: office.seats[id].x, y: office.seats[id].y + 2 });

type Key = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

let dir: string;
let dataDir: string;
let app: ElectronApplication;
let page: Page;

function emit(args: string[], payload?: object): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], {
    env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir },
    encoding: 'utf8',
    input: payload ? JSON.stringify(payload) : '',
  });
  expect(r.status, r.stderr).toBe(0);
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
/** A fixed creature by its model, or a subagent's own creature (M4 D6) by its instanceId. */
const creature = async (id: ModelId | `subagent:${string}`): Promise<CreatureDump> => (await state()).creatures.find((c) => c.id === id || c.instanceId === id)!;
const expectCreature = (id: ModelId | `subagent:${string}`, fields: Partial<CreatureDump>) => expect.poll(() => creature(id), { timeout: 10_000 }).toMatchObject(fields);
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const popup = () => page.locator('#inspect-popup');
/** The card's lines as drawn, one div each. */
const cardLines = () => popup().locator('div').allTextContents();

/** One tap, then waits for the step to land; fails if the player does not move. */
async function step(key: Key): Promise<void> {
  const from = (await state()).player.tile;
  await page.keyboard.press(key);
  await expect
    .poll(async () => {
      const p = (await state()).player;
      return !p.moving && (p.tile.x !== from.x || p.tile.y !== from.y);
    }, { message: `${key} from ${from.x},${from.y}`, timeout: 3_000 })
    .toBe(true);
}

/** Across first, then up or down: the open floor below the desks has no obstacles on those paths. */
async function walkTo(goal: Tile): Promise<void> {
  for (let p = (await state()).player.tile; p.x !== goal.x; p = (await state()).player.tile) await step(p.x < goal.x ? 'ArrowRight' : 'ArrowLeft');
  for (let p = (await state()).player.tile; p.y !== goal.y; p = (await state()).player.tile) await step(p.y < goal.y ? 'ArrowDown' : 'ArrowUp');
}

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('M2-U4 the office shows quota, state cues and the inspect card', async () => {
  await test.step('Neon at 5% turns Neon and Hydrogen yellow', async () => {
    emit(['quota', '--model', 'neon', '--remaining', '5']);
    for (const id of ['neon', 'hydrogen'] as const) await expectCreature(id, { quotaColor: 'yellow', remainingPct: 5, state: 'idle' });
    await shot('01-neon-hydrogen-yellow');
  });

  await test.step('at 0% both turn red, with a countdown that runs down', async () => {
    emit(['quota', '--model', 'neon', '--remaining', '0']);
    for (const id of ['neon', 'hydrogen'] as const) await expectCreature(id, { quotaColor: 'red', state: 'exhausted', bubble: null });
    const first = (await creature('neon')).countdownSec!;
    expect(first).toBeGreaterThan(3500);
    await expect.poll(async () => (await creature('neon')).countdownSec!, { timeout: 5_000 }).toBeLessThan(first);
    expect((await creature('hydrogen')).countdownSec).toBe((await creature('neon')).countdownSec);
    await shot('02-neon-hydrogen-red-countdown');
  });

  await test.step('at 50% both are back to normal', async () => {
    emit(['quota', '--model', 'neon', '--remaining', '50']);
    for (const id of ['neon', 'hydrogen'] as const) await expectCreature(id, { quotaColor: 'normal', remainingPct: 50, state: 'idle', countdownSec: null });
    emit(['quota', '--model', 'opus', '--used', '10']);
    await expectCreature('opus', { quotaColor: 'normal' });
    await shot('03-quota-normal');
  });

  await test.step('a stale statusline turns Opus gray', async () => {
    emit(['quota', '--model', 'opus', '--used', '10', '--stale']);
    await expectCreature('opus', { quotaColor: 'gray', remainingPct: null, countdownSec: null });
    await shot('04-opus-gray');
  });

  await test.step('a PermissionRequest puts the ! bubble over Opus', async () => {
    emit(['hook'], permissionRequest('Bash', { command: 'rm -rf build' }));
    await expectCreature('opus', { state: 'waiting_user', bubble: '!' });
    await shot('05-opus-bubble');
  });

  // The command and the description both carry the key; the card may show only the description, masked.
  const command = `GEMINI_API_KEY=${FAKE_KEY} agy -p "review the diff" --model gemini-4-neon-high > "<b>review</b>.txt"`;
  await test.step('an agy -p call puts Neon to work on its plain description, Opus delegating; Grok verifies', async () => {
    emit(['hook'], preToolUse('Bash', { command, description: KEYED_DESCRIPTION }, 'toolu_visuals_1'));
    emit(['activity', '--model', 'grok', '--state', 'verifying', '--task', '跑單元測試']);
    await expectCreature('neon', { state: 'working', task: KEYED_DESCRIPTION_SHOWN });
    await expectCreature('opus', { state: 'delegating', bubble: null, task: KEYED_DESCRIPTION_SHOWN });
    await expectCreature('grok', { state: 'verifying', task: '跑單元測試' });
    expect(JSON.stringify(await state())).not.toMatch(/sk-test|agy -p|gemini-4-neon-high|commandPreview/);
  });

  await test.step("in front of Neon's desk the card opens in plain Chinese, masked, as plain text, out of the way", async () => {
    await expect(popup()).toBeHidden();
    await walkTo(inFrontOf('neon'));
    await expect.poll(async () => (await state()).popup, { timeout: 5_000 }).toMatchObject({ instanceId: 'model:neon', state: 'working', task: KEYED_DESCRIPTION_SHOWN, remainingPct: 50 });
    await expect(popup()).toBeVisible();
    const lines = await cardLines();
    expect(lines).toEqual([
      'Prizu · neon',
      '工作中',
      KEYED_DESCRIPTION_SHOWN,
      '專案：demo-office', // M4 D3: the project after the task
      expect.stringMatching(/^已跑 \d\d:\d\d:\d\d$/),
      '額度 50%',
      '上次 逾時 · Neon：審查卡片白話計畫', // the fixture's agy call, timed out on replay
    ]);
    const text = (await popup().textContent())!;
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toMatch(/\$ |agy|gemini|GEMINI_API_KEY|review the diff|PreToolUse|Bash/);
    // The markup in the description is text: the card holds only its own line divs.
    await expect(popup()).toContainText('<b>M2.6</b>');
    expect(await popup().evaluate((el) => [...new Set([...el.querySelectorAll('*')].map((e) => `${e.tagName}<${e.parentElement!.id}`))])).toEqual(['DIV<inspect-popup']);
    // Never focused or clicked, and below the row where the player stands.
    expect(await popup().evaluate((el) => [getComputedStyle(el).pointerEvents, document.activeElement === el])).toEqual(['none', false]);
    const box = (await popup().boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual((inFrontOf('neon').y + 1) * TILE_SIZE * ZOOM);
    await shot('06-neon-card');
  });

  await test.step('walking away closes the card, and the arrow keys still work', async () => {
    await walkTo({ x: inFrontOf('neon').x, y: inFrontOf('neon').y + 2 });
    expect((await state()).popup).toBeNull();
    await expect(popup()).toBeHidden();
    await shot('07-card-closed');
  });

  await test.step("a subagent's card names the model it really runs and the task it was given", async () => {
    emit(['hook'], subagentStart('agent-visuals-1', 'Explore'));
    emit(['hook'], postToolUse('Agent', agentInput('Explore'), 'toolu_visuals_2', agentLaunched('agent-visuals-1', 'claude-sonnet-5')));
    // It walks in at the door to the first guest seat, its own creature (M4 D6); the player looks across that desk.
    const guestSeat = office.guestSeats[0];
    await expectCreature('subagent:agent-visuals-1', { state: 'working', visit: 'seated', tile: guestSeat, subagent: { agentId: 'agent-visuals-1', agentType: 'Explore', actualModel: 'claude-sonnet-5' } });
    await walkTo({ x: inFrontOf('neon').x, y: inFrontOf('neon').y + 3 });
    await walkTo({ x: guestSeat.x, y: guestSeat.y + 2 });
    await expect.poll(async () => (await state()).popup?.subagent, { timeout: 5_000 }).toEqual({ agentId: 'agent-visuals-1', agentType: 'Explore', actualModel: 'claude-sonnet-5' });
    await expect(popup()).toContainText('Melo · claude-sonnet-5 · Explore');
    expect(await cardLines()).toEqual(['Melo · claude-sonnet-5 · Explore', '工作中', AGENT_DESCRIPTION, '專案：demo-office', expect.stringMatching(/^已跑 /), '額度 ?']);
    await shot('08-melo-card');
  });

  await test.step("standing by a waiting creature keeps its 「!」; walking off takes it away, and its next wait shows it again (12/10 第 3 點)", async () => {
    emit(['activity', '--model', 'neon', '--state', 'waiting_user', '--task', '等你核准']);
    await expectCreature('neon', { state: 'waiting_user', bubble: '!' });
    await walkTo({ x: inFrontOf('neon').x, y: inFrontOf('neon').y + 3 });
    await walkTo(inFrontOf('neon'));
    await expect.poll(async () => (await state()).popup?.instanceId, { timeout: 5_000 }).toBe('model:neon');
    expect(await creature('neon')).toMatchObject({ state: 'waiting_user', bubble: '!' });
    await shot('09-neon-waiting-player-by');
    await walkTo({ x: inFrontOf('neon').x, y: inFrontOf('neon').y + 3 });
    await expectCreature('neon', { state: 'waiting_user', bubble: null });
    await shot('10-neon-wait-seen');
    emit(['activity', '--model', 'neon', '--state', 'working', '--task', '跑單元測試']);
    await expectCreature('neon', { state: 'working', bubble: null });
    emit(['activity', '--model', 'neon', '--state', 'waiting_user', '--task', '等你回覆']);
    await expectCreature('neon', { state: 'waiting_user', bubble: '!' });
  });
});
