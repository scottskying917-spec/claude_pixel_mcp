import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { backgroundTask, bashOutput, FAKE_KEY, GROK_COMMAND, permissionRequest, postToolUse, preToolUse, sessionEnd, sessionStart, stop } from '../fixtures/hook-payloads.ts';
import { buildFindMeWav } from '../scripts/build-sfx.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import { STOP_GRACE_MS } from '../src/shared/state-machine.ts';
import type { CreatureDump, Facing, ModelId, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm3-find-me');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const NAMES = new Map(parseManifest(JSON.parse(readFileSync(join(ROOT, 'dist', 'sprites', 'manifest.json'), 'utf8'))).map((s) => [s.id, s.name]));
const nameOf = (id: ModelId) => NAMES.get(`creature_${id}`)!;
const GROK_TASK = 'Grok：查 demo office 的社群反應';
/** The time a walking key needs to finish its step, or to prove it did nothing. */
const SETTLE_MS = 400;
/** A walk across the office, a 5 s talk and the walk back. */
const VISIT_TIMEOUT = 20_000;

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;
let page: Page;

const dataEnv = () => ({ ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir });

/** A raw Claude Code hook payload, converted and redacted like the real hook. */
function hook(payload: object): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), 'hook'], { input: JSON.stringify(payload), env: dataEnv(), encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

function emit(args: string[]): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env: dataEnv(), encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

/**
 * An isolated office. Main's `Notification.show` is replaced first, so even a bug could not put a real toast on the
 * screen; the page records every sound it plays, with the volume the app set, then plays it at volume 0 (not muted,
 * so it meets the same autoplay rules as the app's own sound).
 */
async function open(): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: dataEnv() });
  await app.evaluate(({ Notification }) => {
    Notification.prototype.show = () => undefined;
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
  await page.evaluate(() => {
    const played: { src: string; volume: number }[] = [];
    (window as unknown as { __played: typeof played }).__played = played;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      played.push({ src: this.src, volume: this.volume });
      this.volume = 0;
      return play.call(this);
    };
  });
}

const state = () => page.evaluate(() => window.__pixelOffice.state());
const creature = async (id: ModelId): Promise<CreatureDump> => (await state()).creatures.find((c) => c.id === id)!;
const visitOf = async (id: ModelId) => (await creature(id)).visit;
const played = () => page.evaluate(() => (window as unknown as { __played: { src: string; volume: number }[] }).__played);
const playerTile = async () => (await state()).player.tile;
const nextTo = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
const facingTo = (from: Tile, to: Tile): Facing => (to.x > from.x ? 'right' : to.x < from.x ? 'left' : to.y < from.y ? 'up' : 'down');
const KEY: Readonly<Record<Facing, string>> = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const banner = () => page.locator('#find-me-banner');
const logBox = () => page.locator('#find-me-log');
/** The speech bubbles on screen, as plain text over the canvas. */
const bubbles = () => page.locator('#speech-layer .speech:not([hidden])');
const logRows = () => logBox().locator('div.row, div.selected').allTextContents();
/** A log row: marker, local `HH:mm`, the creature's name, the project when the call names one, the summary. */
const row = (marker: string, id: ModelId, summary: string) => expect.stringMatching(new RegExp(`^${marker} \\d\\d:\\d\\d ${nameOf(id)} · (?:[^·]+ · )?${summary}$`));
/** Clicks the middle of `tile` on the canvas, which fills the page at the zoom. */
const clickTile = (tile: Tile, button: 'left' | 'right' | 'middle' = 'left') =>
  page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM, { button });
/** Two frames: long enough for the scene to act on an input it would act on. */
const frames = () => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function press(key: string): Promise<void> {
  await page.keyboard.press(key);
  await page.waitForTimeout(SETTLE_MS);
}

async function walk(keys: string[], to: Tile): Promise<void> {
  for (const key of keys) await press(key);
  expect(await playerTile()).toEqual(to);
}

/** Waits until `id` talks to the player and returns it. */
async function talking(id: ModelId): Promise<CreatureDump> {
  await expect.poll(() => visitOf(id), { timeout: VISIT_TIMEOUT }).toBe('talking');
  return creature(id);
}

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

test("M3-U3 an Opus Stop: Opus walks over and says 找你！, with the banner, a muted sound and a log row, then goes back", async () => {
  await open();
  const player = office.spawn;
  expect(await page.evaluate(() => window.pixelApi.isolated)).toBe(true);
  expect((await state()).notifications).toEqual({ tier1: 0, tier2: 0, toast: 0, sound: 0, lastSound: null });
  hook(stop([], 'session-live'));

  await test.step('the banner shows the name and the plain summary at the bottom right, never focused or clicked', async () => {
    await expect.poll(async () => (await state()).banner).toEqual({ model: 'opus', summary: '這輪做完了', offersSwitch: false, offersWorkflow: false, offersRoom: null });
    await expect(banner()).toBeVisible();
    await expect(banner()).toHaveText(`${nameOf('opus')}：這輪做完了`);
    expect(await banner().evaluate((el) => [getComputedStyle(el).pointerEvents, document.activeElement === el, el.children.length])).toEqual(['none', false, 0]);
    const box = (await banner().boundingBox())!;
    const page_ = page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
    expect(box.x + box.width).toBeGreaterThan(page_.width - 40);
    expect(box.y + box.height).toBeGreaterThan(page_.height - 40);
    await shot('03-banner');
  });

  await test.step('Tier 1 counts once, with a toast and the sound, played at volume 0 in isolated mode', async () => {
    await expect.poll(async () => (await state()).notifications).toEqual({ tier1: 1, tier2: 0, toast: 1, sound: 1, lastSound: 'default' });
    expect(await played()).toEqual([{ src: expect.stringMatching(/\/sfx\/find-me\.wav$/), volume: 0 }]);
  });

  await test.step('Opus leaves its seat and walks toward the player', async () => {
    await expect.poll(async () => (await creature('opus')).tile).not.toEqual(office.seats.opus);
    const opus = await creature('opus');
    expect(opus).toMatchObject({ visit: 'going', speech: null, state: 'waiting_user', bubble: '!', task: '等你回覆' });
    await shot('01-walking');
  });

  await test.step('next to the player it faces them and says 找你！', async () => {
    const opus = await talking('opus');
    expect(nextTo(opus.tile, player)).toBe(true);
    expect(opus.facing).toBe(facingTo(opus.tile, player));
    expect(opus.speech).toBe('找你！');
    await expect(bubbles()).toHaveText(['找你！']);
    expect(await bubbles().evaluate((el) => [getComputedStyle(el).pointerEvents, el.children.length])).toEqual(['none', 0]);
    // Over Opus's head: centered on its tile, above it.
    const box = (await bubbles().boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - (opus.tile.x + 0.5) * TILE_SIZE * ZOOM)).toBeLessThan(4);
    expect(box.y + box.height).toBeLessThan(opus.tile.y * TILE_SIZE * ZOOM);
    await shot('02-talking');
  });

  await test.step('a click on the file icon walks the player there, then opens the log window with the call: time, name, project and summary', async () => {
    await clickTile(office.file);
    await expect.poll(async () => (await state()).logView, { timeout: 10_000 }).toEqual({ count: 1, selectedIndex: 0, error: null });
    expect(nextTo(await playerTile(), office.file)).toBe(true);
    expect(await logRows()).toEqual([expect.stringMatching(new RegExp(`^▶ \\d\\d:\\d\\d ${nameOf('opus')} · demo-office · 這輪做完了$`))]);    await press('Escape');
    expect((await state()).logView).toBeNull();
    await expect(logBox()).toBeHidden();
  });

  await test.step('after the talk Opus walks back to its seat waiting for the reply; the next tool clears ! and a paused Stop shows none', async () => {
    await expect.poll(async () => creature('opus'), { timeout: VISIT_TIMEOUT }).toMatchObject({
      visit: 'seated',
      tile: office.seats.opus,
      facing: 'down',
      speech: null,
      state: 'waiting_user',
      bubble: '!',
      task: '等你回覆',
    });
    await expect(bubbles()).toHaveCount(0);
    expect((await state()).banner).toBeNull();
    await expect(banner()).toBeHidden();
    expect((await state()).notifications).toEqual({ tier1: 1, tier2: 0, toast: 1, sound: 1, lastSound: 'default' });

    hook({ ...preToolUse('Read', { file_path: 'README.md' }, 'toolu_m3u3_reply'), session_id: 'session-live' });
    await expect.poll(async () => creature('opus')).toMatchObject({ state: 'working', bubble: null });

    hook(stop([backgroundTask('bg-1')], 'session-live'));
    await expect.poll(async () => creature('opus')).toMatchObject({ state: 'idle', bubble: null, visit: 'seated' });
    expect((await state()).notifications.tier1).toBe(1);
  });
});

test("M3 a one-shot run in the project (claude -p in the session's own script) brings nobody; the session's own Stop does (12/11)", async () => {
  await open();
  const main = { session_id: 'session-main' };
  const oneShot = { session_id: 'session-one-shot' };
  hook({ ...preToolUse('Bash', { command: 'node run-batch.js', run_in_background: true }, 'toolu_m3_batch'), ...main });
  // What such a run sends, as Claude Code did on 12/10: it starts, stops, ends a moment later, and stops once more.
  hook({ ...sessionStart(), ...oneShot });
  hook({ ...stop(), ...oneShot });
  hook({ ...sessionEnd(), ...oneShot });
  hook({ ...stop(), ...oneShot });

  await test.step('past the wait, no banner, no toast, no sound, no log row, and Koru is not left waiting', async () => {
    await page.waitForTimeout(STOP_GRACE_MS + 2_000);
    expect((await state()).notifications).toEqual({ tier1: 0, tier2: 0, toast: 0, sound: 0, lastSound: null });
    await expect(banner()).toBeHidden();
    expect(await page.evaluate(() => window.pixelApi.listFindMe())).toEqual([]);
    expect((await creature('opus')).state).not.toBe('waiting_user');
    await shot('11-one-shot-nobody');
  });

  await test.step("the session's own Stop, which leaves it open, comes once its wait is over", async () => {
    hook({ ...stop(), ...main });
    await expect.poll(async () => (await state()).notifications).toMatchObject({ tier1: 1, toast: 1 });
    await expect(banner()).toHaveText(`${nameOf('opus')}：這輪做完了`);
    await shot('12-session-stop-comes');
  });
});

test('M3-U3 a finished grok call: Grok walks over and says 做完了！ with no banner and no sound', async () => {
  await open();
  const input = { command: GROK_COMMAND, description: GROK_TASK };
  hook(preToolUse('Bash', input, 'toolu_m3u3_grok'));
  await expect.poll(async () => (await creature('grok')).state).toBe('working');
  hook(postToolUse('Bash', input, 'toolu_m3u3_grok', bashOutput('people like it')));

  const grok = await talking('grok');
  expect(nextTo(grok.tile, office.spawn)).toBe(true);
  expect(grok.speech).toBe('做完了！');
  await expect(bubbles()).toHaveText(['做完了！']);
  expect((await state()).notifications).toEqual({ tier1: 0, tier2: 1, toast: 0, sound: 0, lastSound: null });
  expect((await state()).banner).toBeNull();
  await expect(banner()).toBeHidden();
  expect(await played()).toEqual([]);
  await shot('04-grok-talking');
});

test('M3-U3 two calls at once take two different tiles next to the player; new work sends one home at once', async () => {
  await open();
  emit(['notify', '--model', 'opus', '--summary', '兩個一起來']);
  emit(['notify', '--model', 'neon', '--summary', '兩個一起來']);
  const [opus, neon] = [await talking('opus'), await talking('neon')];
  expect(nextTo(opus.tile, office.spawn) && nextTo(neon.tile, office.spawn)).toBe(true);
  expect(opus.tile).not.toEqual(neon.tile);
  expect([opus.speech, neon.speech]).toEqual(['找你！', '做完了！']);
  expect((await state()).notifications).toMatchObject({ tier1: 1, tier2: 1 });
  await shot('05-two-visitors');

  await test.step('Opus starts working mid-talk: it heads back to its seat right away, and Neon keeps talking', async () => {
    emit(['activity', '--model', 'opus', '--state', 'working', '--task', '回去工作']);
    await expect.poll(() => visitOf('opus')).toBe('returning');
    expect(await creature('neon')).toMatchObject({ visit: 'talking', speech: '做完了！' });
    await expect(bubbles()).toHaveText(['做完了！']);
    await expect.poll(async () => creature('opus'), { timeout: VISIT_TIMEOUT }).toMatchObject({ visit: 'seated', tile: office.seats.opus, state: 'working' });
  });
});

test("M3-U3 a PermissionRequest walks Opus over, waiting: its inspect card opens by the player, not at Opus's desk", async () => {
  await open();
  hook(permissionRequest('Bash', { command: 'rm -rf build' }));
  const opus = await talking('opus');
  expect(opus).toMatchObject({ state: 'waiting_user', bubble: '!', speech: '找你！' });
  expect(nextTo(opus.tile, office.spawn)).toBe(true);
  await expect.poll(async () => (await state()).popup?.instanceId).toBe('model:opus');
  const card = page.locator('#inspect-popup');
  await expect(card).toBeVisible();
  const box = (await card.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - (opus.tile.x + 0.5) * TILE_SIZE * ZOOM)).toBeLessThan(8);
  // Fully on screen, and clear of Opus, its speech bubble and the player.
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThan((opus.tile.y - 1) * TILE_SIZE * ZOOM);
  await expect.poll(async () => (await state()).notifications).toEqual({ tier1: 1, tier2: 0, toast: 1, sound: 1, lastSound: 'default' });
  await shot('09-waiting-visitor-card');
});

test('M3-U3 a visitor follows the player who moves, and the player walks through it', async () => {
  await open();
  const far = { x: office.spawn.x + 7, y: office.spawn.y };
  await walk(Array(7).fill('ArrowRight'), far);
  emit(['notify', '--model', 'opus', '--summary', '跟著你']);
  await expect.poll(() => visitOf('opus')).toBe('going');

  const moved = { x: far.x - 3, y: far.y };
  await test.step('the player moves three tiles while Opus is on its way: Opus ends next to where the player is now', async () => {
    await walk(['ArrowLeft', 'ArrowLeft', 'ArrowLeft'], moved);
    const opus = await talking('opus');
    expect(nextTo(opus.tile, moved)).toBe(true);
    expect(nextTo(opus.tile, far)).toBe(false);
    await shot('06-followed');
  });

  await test.step('the player steps onto the talking visitor: a visitor never blocks the player', async () => {
    const opus = await creature('opus');
    expect(opus.visit).toBe('talking');
    await press(KEY[facingTo(moved, opus.tile)]);
    expect(await playerTile()).toEqual(opus.tile);
  });
});

test('M3-U3 the log window: Enter next to the file icon or a click on it opens it, never unfocused; newest first, plain only', async () => {
  await open();
  const beside = { x: office.file.x, y: office.file.y + 1 };

  await test.step('Enter away from the file icon does nothing', async () => {
    await press('Enter');
    expect((await state()).logView).toBeNull();
  });

  await test.step('Enter next to the file icon opens the empty log, which says nobody came yet', async () => {
    const right = beside.x - office.spawn.x;
    await walk([...Array(right).fill('ArrowRight'), ...Array(office.spawn.y - beside.y).fill('ArrowUp')], beside);
    await press('Enter');
    await expect.poll(async () => (await state()).logView).toEqual({ count: 0, selectedIndex: 0, error: null });
    await expect(logBox()).toContainText('還沒有人來找你');
    expect(await logBox().evaluate((el) => [getComputedStyle(el).pointerEvents, document.activeElement === el, [...new Set([...el.querySelectorAll('*')].map((e) => e.tagName))]])).toEqual(['none', false, ['DIV']]);
    await shot('07-log-empty');
    await press('Escape');
    expect((await state()).logView).toBeNull();
  });

  await test.step('with another window focused neither a click on the icon nor Enter opens it', async () => {
    await app!.evaluate(({ BrowserWindow }) => new BrowserWindow({ width: 200, height: 200, title: 'other' }).focus());
    await expect.poll(() => page.evaluate(() => window.pixelApi.isWindowFocused())).toBe(false);
    await clickTile(office.file);
    await press('Enter');
    expect((await state()).logView).toBeNull();
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() !== 'other')!.focus());
    await expect.poll(() => page.evaluate(() => window.pixelApi.isWindowFocused())).toBe(true);
  });

  await test.step('three calls later a click on the icon lists them newest first, with no command and no key', async () => {
    const input = { command: GROK_COMMAND, description: GROK_TASK };
    hook(preToolUse('Bash', input, 'toolu_m3u3_log'));
    hook(postToolUse('Bash', input, 'toolu_m3u3_log', bashOutput('people like it')));
    await expect.poll(async () => (await state()).notifications.tier2).toBe(1);
    emit(['notify', '--model', 'opus', '--summary', '請看一下']);
    await expect.poll(async () => (await state()).notifications.tier1).toBe(1);
    emit(['notify', '--model', 'neon', '--summary', '審查完了']);
    await expect.poll(async () => (await state()).notifications.tier2).toBe(2);

    await clickTile(office.file, 'right');
    await clickTile(office.file, 'middle');
    await frames();
    expect((await state()).logView).toBeNull();
    await clickTile(office.file);
    await expect.poll(async () => (await state()).logView).toEqual({ count: 3, selectedIndex: 0, error: null });
    expect(await logRows()).toEqual([row('▶', 'neon', '審查完了'), row(' ', 'opus', '請看一下'), row(' ', 'grok', GROK_TASK)]);
    const text = (await logBox().textContent())!;
    expect(text).not.toContain('grok -p');
    expect(text).not.toContain(FAKE_KEY);
    expect(JSON.stringify(await state())).not.toContain(FAKE_KEY);
    await shot('08-log-entries');
  });

  await test.step('arrows scroll the rows, never the player; a new call goes on top', async () => {
    const at = await playerTile();
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown']) await press(key);
    expect((await state()).logView).toEqual({ count: 3, selectedIndex: 2, error: null });
    await press('ArrowUp');
    expect((await state()).logView?.selectedIndex).toBe(1);
    expect(await playerTile()).toEqual(at);
    emit(['notify', '--model', 'hydrogen', '--summary', '最新的一筆']);
    await expect.poll(async () => (await state()).logView?.count).toBe(4);
    expect((await logRows())[0]).toEqual(row(' ', 'hydrogen', '最新的一筆'));
    expect((await state()).logView?.selectedIndex).toBe(2);
  });

  await test.step('Space closes it, and the arrows walk again', async () => {
    await press('Space');
    expect((await state()).logView).toBeNull();
    await expect(logBox()).toBeHidden();
    await press('ArrowDown');
    expect(await playerTile()).toEqual({ x: beside.x, y: beside.y + 1 });
  });
});

test('M3 custom sound: plays find-me-sound.wav in dataDir via blob URL, and falls back to default when broken or removed', async () => {
  const customFile = join(dataDir, 'find-me-sound.wav');
  writeFileSync(customFile, buildFindMeWav());
  await open();

  await test.step('with a valid custom wav in dataDir, Tier 1 plays it via a blob URL at volume 0 and never leaks a path', async () => {
    emit(['notify', '--model', 'opus', '--summary', '自訂音效測試']);
    await expect.poll(async () => (await state()).notifications).toEqual({ tier1: 1, tier2: 0, toast: 1, sound: 1, lastSound: 'custom' });
    expect(await played()).toEqual([{ src: expect.stringMatching(/^blob:/), volume: 0 }]);
    const dumpText = JSON.stringify(await state());
    expect(dumpText).not.toContain(dataDir);
    expect(dumpText).not.toContain('find-me-sound');
  });

  await test.step('when the custom file is corrupt, play() falls back to the built-in default sound', async () => {
    writeFileSync(customFile, 'not valid audio');
    emit(['notify', '--model', 'opus', '--summary', '壞檔退回預設']);
    await expect.poll(async () => (await state()).notifications).toEqual({ tier1: 2, tier2: 0, toast: 2, sound: 2, lastSound: 'default' });
    const all = await played();
    expect(all.every((p) => p.volume === 0)).toBe(true);
    expect(all.at(-1)).toEqual({ src: expect.stringMatching(/\/sfx\/find-me\.wav$/), volume: 0 });
  });

  await test.step('with the custom file removed, Tier 1 plays the built-in default sound without restart', async () => {
    rmSync(customFile);
    emit(['notify', '--model', 'opus', '--summary', '移除後回預設']);
    await expect.poll(async () => (await state()).notifications).toEqual({ tier1: 3, tier2: 0, toast: 3, sound: 3, lastSound: 'default' });
    expect((await played()).at(-1)).toEqual({ src: expect.stringMatching(/\/sfx\/find-me\.wav$/), volume: 0 });
  });
});
