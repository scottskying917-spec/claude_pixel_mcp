import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseManifest } from '../src/shared/manifest.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { OfficeStateDump, RouteDump, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm9-mouse');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const NAMES = new Map(parseManifest(JSON.parse(readFileSync(join(ROOT, 'dist', 'sprites', 'manifest.json'), 'utf8'))).map((s) => [s.id, s.name]));
/** A walk across the office, however slow the machine is: the walk itself never takes more than 5 s. */
const WALK_TIMEOUT = 15_000;

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-mouse-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** An isolated office. Main's `Notification.show` does nothing, and the page mutes every sound it plays. */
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
  expect(await page.evaluate(() => window.pixelApi.isolated)).toBe(true);
}

function emit(args: string[]): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const player = async () => (await state()).player;
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const clickTile = (tile: Tile) => page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM);
const cardLines = () => page.locator('#inspect-popup div').allTextContents();

/** Waits, checking every frame, until the player walks with `route` under way, off the tile it started on. */
async function walking(route: RouteDump, from: Tile): Promise<void> {
  await page.waitForFunction(
    ([route, from]) => {
      const p = window.__pixelOffice.state().player;
      return p.moving && JSON.stringify(p.route) === JSON.stringify(route) && (p.tile.x !== from.x || p.tile.y !== from.y);
    },
    [route, from] as const,
    { polling: 'raf', timeout: 5_000 },
  );
}

/** Waits until the click walk is over and the player stands. */
async function arrived(): Promise<OfficeStateDump['player']> {
  await expect.poll(async () => {
    const p = await player();
    return !p.moving && p.route === null;
  }, { timeout: WALK_TIMEOUT }).toBe(true);
  return player();
}

test('M9 a click on the floor walks there tile by tile; a second click changes the goal; an arrow takes over; a click outside an open window only closes it', async () => {
  await open();
  const goal = { x: 3, y: 10 };

  await test.step('a click on the floor walks the player there, a step at a time with the walk animation', async () => {
    await clickTile(goal);
    await walking({ kind: 'floor', to: goal }, office.spawn);
    const mid = await player();
    expect(mid.tile).not.toEqual(goal);
    await shot('01-walking');
    expect(await arrived()).toMatchObject({ tile: goal, facing: 'left', frame: 0 });
    await shot('02-arrived');
  });

  await test.step('a click mid-walk changes where it goes', async () => {
    await clickTile({ x: 17, y: 10 });
    await walking({ kind: 'floor', to: { x: 17, y: 10 } }, goal);
    const second = { x: 12, y: 9 };
    await clickTile(second);
    await expect.poll(async () => (await player()).route).toEqual({ kind: 'floor', to: second });
    expect((await arrived()).tile).toEqual(second);
  });

  await test.step('an arrow key mid-walk ends the click walk, and the arrows walk on their own', async () => {
    const from = (await player()).tile;
    await clickTile(goal);
    await walking({ kind: 'floor', to: goal }, from);
    await page.keyboard.press('ArrowUp');
    const stopped = await arrived();
    expect(stopped.tile).not.toEqual(goal);
    expect(stopped.facing).toBe('up');
    await page.waitForTimeout(600);
    expect(await player()).toMatchObject({ tile: stopped.tile, moving: false, route: null });
  });

  await test.step('a click on a wall, the counter or the player does nothing', async () => {
    const at = (await player()).tile;
    for (const tile of [{ x: 0, y: 6 }, { x: 2, y: 1 }, at]) await clickTile(tile);
    await page.waitForTimeout(400);
    expect(await player()).toMatchObject({ tile: at, moving: false, route: null });
  });

  await test.step('with a window open a click outside only closes it (12/10 第 8 點): no walk', async () => {
    const at = (await player()).tile;
    await page.keyboard.press('m');
    await expect.poll(async () => (await state()).modelMenu?.open).toBe(true);
    await clickTile(goal);
    await expect.poll(async () => (await state()).modelMenu?.open).toBe(false);
    await page.waitForTimeout(400);
    expect(await player()).toMatchObject({ tile: at, moving: false, route: null });
  });
});

test('M9 a click on the terminal, the board or the file icon walks there first, then opens it', async () => {
  await open();

  await test.step('the terminal: the player walks beside it, faces it, and the model step opens, detecting agy again (12/9 D7, 12/10 第 9 點)', async () => {
    await clickTile(office.terminal);
    await walking({ kind: 'terminal', to: { x: 12, y: 11 } }, office.spawn);
    expect((await state()).modelMenu?.open ?? false).toBe(false);
    await expect.poll(async () => (await state()).modelMenu?.open, { timeout: WALK_TIMEOUT }).toBe(true);
    await expect.poll(async () => (await state()).modelMenu?.selectedModel ?? null).toBe('claude:opus');
    await expect.poll(async () => (await state()).modelMenu).toMatchObject({ step: 'model', detect: 'done' });
    expect(await player()).toMatchObject({ tile: { x: 12, y: 11 }, facing: 'down', route: null });
    await shot('03-terminal-menu');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await state()).modelMenu?.open).toBe(false);
  });

  await test.step('the workflow board: the player walks beside it, faces it, and the board opens', async () => {
    await clickTile(office.board[1]);
    // Right of the board and below it are both 11 steps away: the row by the wall comes first in map order.
    await walking({ kind: 'board', to: { x: 11, y: 1 } }, { x: 12, y: 11 });
    expect((await state()).workflowBoard).toBeNull();
    await expect.poll(async () => (await state()).workflowBoard, { timeout: WALK_TIMEOUT }).not.toBeNull();
    expect(await player()).toMatchObject({ tile: { x: 11, y: 1 }, facing: 'left', route: null });
    await shot('04-board');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await state()).workflowBoard).toBeNull();
  });

  await test.step('the file icon: the player walks beside it, and the AI 找我 log opens', async () => {
    await clickTile(office.file);
    await walking({ kind: 'file', to: { x: 14, y: 1 } }, { x: 11, y: 1 });
    expect((await state()).logView).toBeNull();
    await expect.poll(async () => (await state()).logView, { timeout: WALK_TIMEOUT }).not.toBeNull();
    expect(await player()).toMatchObject({ tile: { x: 14, y: 1 }, facing: 'right', route: null });
    await shot('05-log');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await state()).logView).toBeNull();
  });
});

test('M9 a click on a creature walks the player in front of it: an idle one shows 閒置中, a busy one its work', async () => {
  await open();
  const nameOf = (id: string) => NAMES.get(`creature_${id}`)!;

  await test.step('idle Hydrogen: the player walks to the front of its desk, faces it, and the card says 閒置中', async () => {
    await clickTile(office.seats.hydrogen);
    await walking({ kind: 'creature', to: { x: 11, y: 6 } }, office.spawn);
    expect((await arrived())).toMatchObject({ tile: { x: 11, y: 6 }, facing: 'up' });
    await expect.poll(async () => (await state()).popup).toMatchObject({ instanceId: 'model:hydrogen', state: 'idle', task: null });
    await expect.poll(async () => (await cardLines()).slice(0, 2)).toEqual([`${nameOf('hydrogen')} · hydrogen`, '閒置中']);
    await shot('06-idle-card');
  });

  await test.step('busy Grok, clicked on its desk: the player walks over and its card shows the work', async () => {
    emit(['activity', '--model', 'grok', '--state', 'working', '--task', '查社群反應']);
    await expect.poll(async () => (await state()).creatures.find((c) => c.id === 'grok')!.state).toBe('working');
    await clickTile({ x: office.seats.grok.x, y: office.seats.grok.y + 1 });
    await walking({ kind: 'creature', to: { x: 14, y: 6 } }, { x: 11, y: 6 });
    expect((await arrived())).toMatchObject({ tile: { x: 14, y: 6 }, facing: 'up' });
    await expect.poll(async () => (await state()).popup).toMatchObject({ instanceId: 'model:grok', state: 'working', task: '查社群反應' });
    await expect.poll(async () => (await cardLines()).slice(0, 3)).toEqual([`${nameOf('grok')} · grok`, '工作中', '查社群反應']);
    await shot('07-busy-card');
  });
});
