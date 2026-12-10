/**
 * 12/9 第 3 點: the office's creatures match the workflow. Every creature looks like the model it runs (one vendor, one
 * animal), each fixed desk is labelled with the workflow roles it covers, and 「+N」 at the doors opens the list of every
 * live subagent once more of them run than the office can seat.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bashOutput, postToolUse, preToolUse } from '../fixtures/hook-payloads.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { ClaudeLaunch, ControllerId, Look, ModelId, OfficeStateDump, Tile } from '../src/shared/types.ts';
import { BUILT_IN_TEMPLATES } from '../src/shared/workflow.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm13-roles');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const NAMES = new Map(parseManifest(JSON.parse(readFileSync(join(ROOT, 'dist', 'sprites', 'manifest.json'), 'utf8'))).map((s) => [s.id, s.name]));
const CLAUDE_ONLY = BUILT_IN_TEMPLATES.find((t) => t.id === 'claude-only')!.assignment;
const STANDARD_LABELS = { opus: '主控：Google', neon: '分析、審查、高風險、讀檔', hydrogen: '', grok: 'X', sonnet: '' };
/** The guest seats and waiting tiles: the subagents the office draws at most. */
const SPOTS = office.guestSeats.length + office.waitingTiles.length;
const WALK_TIMEOUT = 20_000;

let dir: string;
let dataDir: string;
let project: string;
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-roles-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  // A room is its folder (優化第 4 點): emit() sends every hook payload from this one.
  project = join(dir, 'demo-office');
  mkdirSync(project);
  // The model switch opens only this fake terminal, which records what it was asked to start.
  const fake = join(dir, 'fake-terminal.cjs');
  writeFileSync(fake, `require('fs').writeFileSync(${JSON.stringify(join(dir, 'terminal.json'))}, process.argv[2]);\n`);
  env = { ...(process.env as Record<string, string>), PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake };
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** An isolated office bound to the project. Main's `Notification.show` does nothing, and every sound is muted. */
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

/** `emit.ts`; a hook payload works in the project, so its events land in the office's room. */
function emit(args: string[], input?: object): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env, encoding: 'utf8', input: input && JSON.stringify({ ...input, cwd: project }) });
  expect(r.status, r.stderr).toBe(0);
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const looks = async () => Object.fromEntries((await state()).creatures.map((c) => [c.instanceId, c.look]));
const deskLook = async (id: ModelId) => (await looks())[`model:${id}`];
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const clickTile = (tile: Tile) => page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM);
const switchTo = (controller: ControllerId, claude?: ClaudeLaunch) => page.evaluate(([c, k]) => window.pixelApi.switchController(c as ControllerId, undefined, k as ClaudeLaunch | undefined), [controller, claude] as const);
const label = (id: ModelId) => page.locator(`#desk-labels .desk-label[data-desk="${id}"]`);
const labelTexts = async () => Object.fromEntries(await Promise.all((['opus', 'neon', 'hydrogen', 'grok', 'sonnet'] as const).map(async (id) => [id, (await label(id).isVisible()) ? await label(id).textContent() : ''])));
const startSubagent = (n: number, model: string) => emit(['subagent', '--start', '--agent-id', `agent-${n}`, '--agent-type', 'Explore', '--model', model]);

test('12/9-3 every creature looks like the model it runs: the controller, Carbon at Neon’s desk, each subagent', async () => {
  await open();
  expect(await looks()).toEqual({ 'model:opus': 'opus', 'model:neon': 'neon', 'model:hydrogen': 'hydrogen', 'model:grok': 'grok', 'model:sonnet': 'sonnet' });

  await test.step("the controller's desk wears Claude Code's model from the menu, and agy's Neon as a snake", async () => {
    expect(await switchTo('claude', { model: 'haiku', effort: 'medium' })).toEqual({ ok: true, controller: 'claude' });
    await expect.poll(() => deskLook('opus')).toBe('haiku');
    expect(await switchTo('agy:gemini-4-neon-high')).toEqual({ ok: true, controller: 'agy:gemini-4-neon-high' });
    await expect.poll(() => deskLook('opus')).toBe('neon');
    // The desk is still the controller's: its instance and quota stay Opus's.
    expect((await state()).creatures[0]).toMatchObject({ instanceId: 'model:opus', id: 'opus' });
  });

  await test.step("Claude's agy -p on Carbon works at Neon's desk in Carbon's look", async () => {
    emit(['hook'], preToolUse('Bash', { command: 'agy -p "review" --model gemini-4-carbon-high', description: 'Carbon：審查計畫' }, 'toolu_carbon'));
    await expect.poll(async () => (await state()).creatures.find((c) => c.id === 'neon')).toMatchObject({ look: 'carbon', state: 'working', task: 'Carbon：審查計畫' });
  });

  await test.step('each subagent looks like its own model', async () => {
    const models: [string, Look][] = [
      ['claude-fable-5-2', 'fable'],
      ['claude-haiku-5-5', 'haiku'],
      ['claude-opus-5-5', 'opus'],
      ['claude-sonnet-5', 'sonnet'],
    ];
    models.forEach(([model], i) => startSubagent(i + 1, model));
    await expect
      .poll(async () => (await state()).creatures.filter((c) => c.subagent && c.visit === 'seated').map((c) => c.look), { timeout: WALK_TIMEOUT })
      .toEqual(models.map(([, look]) => look));
    // Every look of the office is on screen at once: the controller's Neon, Carbon, Hydrogen, Grok, Melo and four subagents.
    expect(new Set(Object.values(await looks()))).toEqual(new Set(['neon', 'carbon', 'hydrogen', 'grok', 'sonnet', 'fable', 'haiku', 'opus']));
    await shot('01-every-look');
  });

  await test.step('the card names a subagent by its look', async () => {
    const vela = (await state()).creatures.find((c) => c.look === 'fable')!;
    await clickTile(vela.tile);
    await expect.poll(async () => (await state()).popup?.instanceId, { timeout: WALK_TIMEOUT }).toBe(vela.instanceId);
    await expect(page.locator('#inspect-popup')).toContainText(`${NAMES.get('creature_fable')} · claude-fable-5-2 · Explore`);
    await shot('02-card-by-look');
  });

  await test.step("Carbon's finished work walks over as Cinda, the name its call gives, and sits back down as Prizu", async () => {
    const command = 'agy -p "review" --model gemini-4-carbon-high';
    emit(['hook'], postToolUse('Bash', { command, description: 'Carbon：審查計畫' }, 'toolu_carbon', bashOutput()));
    const prizu = async () => (await state()).creatures.find((c) => c.instanceId === 'model:neon')!;
    await expect.poll(async () => (await prizu()).visit, { timeout: WALK_TIMEOUT }).toBe('talking');
    // The work is over, so the office says Neon; the visitor keeps the look its call (and the log) names.
    expect(await prizu()).toMatchObject({ look: 'carbon', state: 'idle' });
    const called = readFileSync(join(dataDir, 'find-me.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { reason: string; look: Look });
    expect(called.at(-1)).toMatchObject({ reason: 'delegate_done', look: 'carbon' });
    expect(NAMES.get('creature_carbon')).toBe('Cinda');
    await shot('08-carbon-visit');
    await expect.poll(async () => (await prizu()).visit, { timeout: 30_000 }).toBe('seated');
    expect((await prizu()).look).toBe('neon');
  });
});

test('12/9-3 each desk is labelled with its roles in the workflow written, and follows a write and a turn-off', async () => {
  await open();
  await expect.poll(labelTexts).toEqual(STANDARD_LABELS);
  expect((await state()).deskLabels).toEqual(STANDARD_LABELS);

  const written = await page.evaluate((a) => window.pixelApi.applyWorkflow(a, 'none'), CLAUDE_ONLY);
  expect(written.ok).toBe(true);
  const claudeOnly = { opus: '主控：分析、Google', neon: '', hydrogen: '', grok: 'X', sonnet: '審查(Sonnet)、高風險(Fable)、讀檔(Haiku)' };
  await expect.poll(labelTexts).toEqual(claudeOnly);
  expect((await state()).deskLabels).toEqual(claudeOnly);

  // Each label sits on the floor row under its desk, inside its own three-tile column: clear of the desk, its monitor
  // and the quota bar above, and of the next desk's label. Two lines at most.
  for (const id of ['opus', 'grok', 'sonnet'] as const) {
    const box = (await label(id).boundingBox())!;
    expect(box.height).toBeLessThan(2 * 11 * 1.3 + 4);
    const seat = office.seats[id];
    expect(box.y).toBeGreaterThanOrEqual((seat.y + 2) * TILE_SIZE * ZOOM);
    expect(box.y + box.height).toBeLessThanOrEqual((seat.y + 3) * TILE_SIZE * ZOOM);
    expect(box.x).toBeGreaterThanOrEqual((seat.x - 1) * TILE_SIZE * ZOOM);
    expect(box.x + box.width).toBeLessThanOrEqual((seat.x + 2) * TILE_SIZE * ZOOM);
  }
  await shot('03-labels-claude-only');

  await test.step("with someone on the guest seat below, a label is one line, clear of the cues over that one's head", async () => {
    const guest = office.guestSeats.find((g) => g.x === office.seats.sonnet.x)!;
    for (let n = 1; n <= office.guestSeats.length; n++) startSubagent(n, 'claude-haiku-5-5');
    await expect
      .poll(async () => (await state()).creatures.find((c) => c.subagent && c.visit === 'seated' && c.tile.x === guest.x && c.tile.y === guest.y)?.state, { timeout: WALK_TIMEOUT })
      .toBe('working');
    await expect(label('sonnet')).toHaveClass(/crowded/);
    await expect(label('sonnet')).toHaveText(claudeOnly.sonnet);
    // The cues over a head: the 「!」 bubble from 12 px, the work badges from 9 px, above a 16 px sprite whose feet are
    // the seat's bottom edge.
    const cueTop = ((guest.y + 1) * TILE_SIZE - 16 - 12) * ZOOM;
    for (const id of ['grok', 'sonnet'] as const) {
      const box = (await label(id).boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual((office.seats[id].y + 2) * TILE_SIZE * ZOOM);
      expect(box.y + box.height, id).toBeLessThanOrEqual(cueTop + 0.5);
    }
    await shot('03b-labels-over-guests');
    for (let n = 1; n <= office.guestSeats.length; n++) emit(['subagent', '--stop', '--agent-id', `agent-${n}`, '--agent-type', 'Explore']);
    await expect(label('sonnet')).not.toHaveClass(/crowded/, { timeout: WALK_TIMEOUT });
  });

  expect((await page.evaluate(() => window.pixelApi.disableWorkflow())).ok).toBe(true);
  await expect.poll(labelTexts).toEqual(STANDARD_LABELS);
  // Neon's five roles wrap to two lines inside its column.
  const neon = (await label('neon').boundingBox())!;
  expect(neon.width).toBeLessThanOrEqual(3 * TILE_SIZE * ZOOM);
  expect(neon.height).toBeLessThan(2 * 11 * 1.3 + 4);
  await shot('04-labels-standard');
});

test('12/9-3 「+N」 at the doors once the subagents outnumber the spots; a click or Enter beside a door lists them all', async () => {
  await open();
  const overflow = page.locator('#subagent-overflow');
  for (let n = 1; n <= SPOTS; n++) startSubagent(n, n % 2 ? 'claude-sonnet-5' : 'claude-haiku-5-5');
  await expect.poll(async () => (await state()).creatures.filter((c) => c.subagent).length, { timeout: WALK_TIMEOUT }).toBe(SPOTS);
  // Every spot taken, nobody offstage: no 「+N」, and a door is only floor.
  await expect(overflow).toBeHidden();
  expect((await state()).offstageSubagents).toBe(0);

  startSubagent(SPOTS + 1, 'claude-fable-5-2');
  startSubagent(SPOTS + 2, 'claude-opus-5-5');
  await expect.poll(async () => (await state()).offstageSubagents).toBe(2);
  await expect(overflow).toBeVisible();
  await expect(overflow).toHaveText('+2');
  // Centred over the two doors, on their top edge.
  const doors = (await overflow.boundingBox())!;
  const [left, right] = [Math.min(...office.doors.map((d) => d.x)), Math.max(...office.doors.map((d) => d.x)) + 1];
  expect(Math.abs(doors.x + doors.width / 2 - ((left + right) / 2) * TILE_SIZE * ZOOM)).toBeLessThanOrEqual(1);
  expect(doors.y).toBeGreaterThanOrEqual(office.doors[0].y * TILE_SIZE * ZOOM);
  expect(doors.y).toBeLessThan((office.doors[0].y + 0.5) * TILE_SIZE * ZOOM);
  await expect.poll(async () => (await state()).creatures.filter((c) => c.subagent && c.visit === 'seated').length, { timeout: WALK_TIMEOUT }).toBe(SPOTS);
  await shot('05-plus-two');

  await test.step('a click on the door walks beside it, then opens the list of all ten', async () => {
    await clickTile(office.doors[0]);
    await expect.poll(async () => (await state()).subagentList, { timeout: WALK_TIMEOUT }).toEqual({ count: SPOTS + 2, selectedIndex: 0 });
    const player = (await state()).player;
    expect(office.doors.some((d) => d.x === player.tile.x && d.y === player.tile.y + 1)).toBe(true);
    const list = page.locator('#subagent-list');
    await expect(list).toBeVisible();
    await expect(list.locator('div').first()).toHaveText(`子代理清單（${SPOTS + 2}）`);
    // The desk labels and 「+N」 sit over the canvas: they hide while a window is open, which they would show through.
    for (const id of ['opus', 'neon', 'grok'] as const) await expect(label(id)).toBeHidden();
    await expect(overflow).toBeHidden();
    // Eight rows at once, the drawn ones first: the two offstage ones scroll into view.
    await expect(list.locator('.row, .selected')).toHaveCount(SPOTS);
    await expect(list).not.toContainText('claude-fable-5-2');
    await shot('06-list-open');
    for (let i = 0; i < SPOTS + 4; i++) await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await state()).subagentList?.selectedIndex).toBe(SPOTS + 1);
    await expect(list).toContainText(`${NAMES.get('creature_fable')} · claude-fable-5-2 · Explore`);
    await expect(list.locator('.selected')).toContainText(`${NAMES.get('creature_opus')} · claude-opus-5-5`);
    await shot('07-list-scrolled');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await state()).subagentList).toBeNull();
    await expect(list).toBeHidden();
    await expect.poll(labelTexts).toEqual(STANDARD_LABELS);
    await expect(overflow).toBeVisible();
  });

  await test.step('Enter beside the door opens it again; once all fit, 「+N」 goes and the door is floor', async () => {
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await state()).subagentList?.count).toBe(SPOTS + 2);
    await page.keyboard.press('Escape');
    emit(['subagent', '--stop', '--agent-id', 'agent-1', '--agent-type', 'Explore']);
    emit(['subagent', '--stop', '--agent-id', 'agent-2', '--agent-type', 'Explore']);
    await expect.poll(async () => (await state()).offstageSubagents, { timeout: WALK_TIMEOUT }).toBe(0);
    await expect(overflow).toBeHidden();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    expect((await state()).subagentList).toBeNull();
  });
});
