import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { CreatureDump, IdleMode, ModelId, OfficeStateDump, Tile, VisitState } from '../src/shared/types.ts';
import { ZZZ } from '../src/renderer/visuals.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm4-idle');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
/** Short, so a test sees creatures idle soon after the window opens. */
const IDLE_MS = '1500';
/**
 * The dice, rolled once per idle creature in seat order (opus, neon, hydrogen, grok, sonnet): below 0.5 dozes,
 * otherwise the pantry. All five start idle and cross the threshold in the same frame.
 * Seed 6 rolls P D P D P: Opus, Hydrogen and Sonnet head for the pantry, Neon and Grok doze.
 */
const SEED = '6';
/** The five desks with the heads above them, at 3x. */
const DESKS_CLOSEUP = { x: 180, y: 140, width: 720, height: 160 };
/** The pantry and the counter, top left, at 3x. */
const PANTRY_CLOSEUP = { x: 0, y: 0, width: 6 * TILE_SIZE * ZOOM, height: 5 * TILE_SIZE * ZOOM };
/** A walk across the office, a 5 s talk and the walk back. */
const VISIT_TIMEOUT = 20_000;
const WHITE = 0xfffaf0;

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;
let page: Page;

const dataEnv = (idle: Record<string, string>) => ({ ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir, ...idle });

function emit(args: string[]): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env: dataEnv({}), encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

/**
 * An isolated office with `idle` added to its env. Main's `Notification.show` is replaced first, so no real toast can
 * show; every sound plays at volume 0. A trace of every creature, sampled every 50 ms, starts right away.
 */
async function open(idle: Record<string, string>): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: dataEnv(idle) });
  await app.evaluate(({ Notification }) => {
    Notification.prototype.show = () => undefined;
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      this.volume = 0;
      return play.call(this);
    };
    const trace: OfficeStateDump[] = [];
    (window as unknown as { __trace: OfficeStateDump[] }).__trace = trace;
    window.setInterval(() => trace.push(window.__pixelOffice.state()), 50);
  });
  expect(await page.evaluate(() => window.pixelApi.isolated)).toBe(true);
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const creature = async (id: ModelId): Promise<CreatureDump> => (await state()).creatures.find((c) => c.id === id)!;
const trace = () => page.evaluate(() => (window as unknown as { __trace: OfficeStateDump[] }).__trace);
const shot = (name: string, clip?: typeof DESKS_CLOSEUP) => page.screenshot({ path: join(SHOTS, `${name}.png`), clip });
const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const nextTo = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
const isPantry = (t: Tile) => office.pantry.some((p) => same(p, t));
const idleModes = async () => Object.fromEntries((await state()).creatures.map((c) => [c.id, c.idle]));

/** The RGB on screen at a CSS pixel. */
async function pixelAt(x: number, y: number): Promise<number> {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 }, scale: 'css' });
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const [, r, g, b] = inflateSync(Buffer.concat(data));
  return (r << 16) | (g << 8) | b;
}

/**
 * The `zzz` over the head of the creature at `seat`, read off the screen: the big z's top bar (white) and the plate
 * beside it (dark). The overlay draws it centered on the seat, its bottom row one pixel above the head.
 */
async function zzzOver(seat: Tile): Promise<boolean> {
  const left = seat.x * TILE_SIZE + TILE_SIZE / 2 - ZZZ[0].length / 2;
  const top = seat.y * TILE_SIZE - ZZZ.length - 1;
  const at = (col: number, row: number) => pixelAt((left + col) * ZOOM + 1, (top + row) * ZOOM + 1);
  return (await at(8, 1)) === WHITE && (await at(2, 1)) !== WHITE && (await at(2, 3)) === WHITE;
}

/** One tap, then waits for the step to land; fails if the player does not move. */
async function step(key: string): Promise<void> {
  const from = (await state()).player.tile;
  await page.keyboard.press(key);
  await expect
    .poll(async () => {
      const p = (await state()).player;
      return !p.moving && !same(p.tile, from);
    }, { message: `${key} from ${from.x},${from.y}`, timeout: 3_000 })
    .toBe(true);
}

/** One tap that must not move the player: it only turns. */
async function blocked(key: string): Promise<void> {
  const from = (await state()).player.tile;
  await page.keyboard.press(key);
  await page.waitForTimeout(400);
  expect((await state()).player).toMatchObject({ tile: from, moving: false });
}

/** Every sample so far: no creature ever stood on the player. */
async function neverOnPlayer(): Promise<void> {
  for (const s of await trace()) {
    for (const c of s.creatures) expect(same(c.tile, s.player.tile), `${c.id} on the player at ${c.tile.x},${c.tile.y}`).toBe(false);
  }
}

/** The samples of `id`, as `visit/idle@x,y` with repeats dropped. */
async function pathOf(id: ModelId): Promise<{ visit: VisitState; idle: IdleMode; tile: Tile; facing: string }[]> {
  const out: { visit: VisitState; idle: IdleMode; tile: Tile; facing: string }[] = [];
  for (const s of await trace()) {
    const c = s.creatures.find((x) => x.id === id)!;
    const last = out.at(-1);
    if (last && last.visit === c.visit && last.idle === c.idle && same(last.tile, c.tile) && last.facing === c.facing) continue;
    out.push({ visit: c.visit, idle: c.idle, tile: c.tile, facing: c.facing });
  }
  return out;
}

/** Waits until every idle roll has played out: dozers doze, walkers stand in the pantry. */
async function settled(expected: Partial<Record<ModelId, IdleMode>>): Promise<void> {
  await expect.poll(idleModes, { timeout: 15_000 }).toMatchObject(expected);
}

test.beforeAll(() => {
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
});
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

/** Where everyone stands once seed 6 has played out. */
async function expectSeed6(): Promise<void> {
  await settled({ opus: 'at_pantry', neon: 'dozing', hydrogen: 'at_pantry', grok: 'dozing', sonnet: 'at_pantry' });
  const { creatures, player } = await state();
  const inPantry = creatures.filter((c) => c.idle === 'at_pantry');
  for (const c of inPantry) {
    expect(c, c.id).toMatchObject({ visit: 'seated', facing: 'up' });
    expect(isPantry(c.tile), `${c.id} on a pantry tile`).toBe(true);
    expect(await zzzOver(office.seats[c.id]), `no zzz over ${c.id}'s empty seat`).toBe(false);
  }
  // The row by the counter first, one creature per tile.
  expect(inPantry.map((c) => c.tile)).toEqual([{ x: 1, y: 2 }, { x: 2, y: 2 }, { x: 3, y: 2 }]);
  for (const c of creatures.filter((x) => x.idle === 'dozing')) {
    expect(c, c.id).toMatchObject({ visit: 'seated', facing: 'down', tile: office.seats[c.id] });
    await expect.poll(() => zzzOver(office.seats[c.id]), { message: `zzz over ${c.id}` }).toBe(true);
  }
  for (const c of creatures) expect(same(c.tile, player.tile), c.id).toBe(false);
}

test('M4-U3 idle creatures doze with a zzz or take tea in the pantry; only a seated one blocks the player; new work brings them back', async () => {
  await open({ PIXEL_OFFICE_IDLE_MS: IDLE_MS, PIXEL_OFFICE_IDLE_SEED: SEED });
  expect((await state()).idleThresholdMs).toBe(1500);

  await test.step('after the threshold, seed 6: Neon and Grok doze at their desks, Opus, Hydrogen and Sonnet stand in the pantry facing the counter', async () => {
    await expectSeed6();
    await shot('01-dozing-zzz', DESKS_CLOSEUP);
    await shot('02-pantry-facing-counter', PANTRY_CLOSEUP);
    await shot('02-office-idle');
  });

  await test.step("the player is blocked by dozing Neon's seat, and walks through Hydrogen's empty seat", async () => {
    for (let i = 0; i < 7; i++) await step('ArrowUp');
    expect((await state()).player.tile).toEqual({ x: 9, y: 4 });
    await blocked('ArrowLeft');
    await step('ArrowRight');
    await step('ArrowRight');
    expect((await state()).player.tile).toEqual(office.seats.hydrogen);
  });

  await test.step('new work: Neon wakes at once, and Hydrogen waits in the pantry while the player stands on its seat', async () => {
    emit(['activity', '--model', 'neon', '--state', 'working', '--task', '醒來工作']);
    emit(['activity', '--model', 'hydrogen', '--state', 'working', '--task', '回座工作']);
    await expect.poll(() => creature('neon')).toMatchObject({ state: 'working', idle: 'none', tile: office.seats.neon, facing: 'down' });
    await expect.poll(() => zzzOver(office.seats.neon), { message: 'no zzz over Neon' }).toBe(false);
    await expect.poll(async () => (await creature('hydrogen')).idle).toBe('returning');
    await page.waitForTimeout(1_500);
    const hydrogen = await creature('hydrogen');
    expect(hydrogen).toMatchObject({ idle: 'returning', state: 'working', visit: 'seated' });
    expect(isPantry(hydrogen.tile)).toBe(true);
    // Grok still dozes, and Opus and Sonnet stay in the pantry: nothing new for them.
    expect(await idleModes()).toMatchObject({ opus: 'at_pantry', grok: 'dozing', sonnet: 'at_pantry' });
  });

  await test.step('the player steps off: Hydrogen walks back and sits at its seat, facing down', async () => {
    await step('ArrowRight');
    await expect.poll(async () => {
      const h = await creature('hydrogen');
      return h.idle === 'returning' && !isPantry(h.tile) && !same(h.tile, office.seats.hydrogen);
    }).toBe(true);
    await shot('03-walking-back');
    await expect.poll(() => creature('hydrogen'), { timeout: 10_000 }).toMatchObject({ idle: 'none', visit: 'seated', tile: office.seats.hydrogen, facing: 'down' });
    await blocked('ArrowLeft');
    await neverOnPlayer();
  });
});

test('M4-U3 an 「AI 找我」 call to a creature in the pantry: it walks from there to the player, talks, and goes back to its seat', async () => {
  await open({ PIXEL_OFFICE_IDLE_MS: IDLE_MS, PIXEL_OFFICE_IDLE_SEED: SEED });
  await expectSeed6();
  const inPantry = (await creature('opus')).tile;
  emit(['notify', '--model', 'opus', '--summary', '來找你']);

  await test.step('Opus sets off from the pantry tile it stood on, never by way of its seat', async () => {
    await expect.poll(async () => (await creature('opus')).visit).toBe('going');
    await expect.poll(async () => {
      const o = await creature('opus');
      return o.visit === 'going' && o.tile.y >= 5;
    }).toBe(true);
    await shot('04-pantry-to-player');
    const path = await pathOf('opus');
    const first = path.findIndex((p) => p.visit === 'going');
    expect(path[first - 1]).toMatchObject({ visit: 'seated', idle: 'at_pantry', tile: inPantry });
    expect(nextTo(path[first].tile, inPantry), `first step ${JSON.stringify(path[first])}`).toBe(true);
    expect(path[first].idle).toBe('none');
  });

  await test.step('next to the player it says 找你！, then walks back to its own seat, not the pantry', async () => {
    await expect.poll(() => creature('opus'), { timeout: VISIT_TIMEOUT }).toMatchObject({ visit: 'talking', speech: '找你！' });
    expect(nextTo((await creature('opus')).tile, (await state()).player.tile)).toBe(true);
    await expect
      .poll(async () => {
        const path = await pathOf('opus');
        const talked = path.findIndex((p) => p.visit === 'talking');
        return talked >= 0 && path.slice(talked).some((p) => p.visit === 'seated' && p.idle === 'none' && same(p.tile, office.seats.opus) && p.facing === 'down');
      }, { timeout: VISIT_TIMEOUT })
      .toBe(true);
    const path = await pathOf('opus');
    const going = path.findIndex((p) => p.visit === 'going');
    const talked = path.findIndex((p) => p.visit === 'talking');
    expect(path.slice(going, talked).some((p) => same(p.tile, office.seats.opus)), 'went by its seat').toBe(false);
  });

  await test.step('its idle clock starts again once it sits: later it idles anew', async () => {
    await expect
      .poll(async () => {
        const path = await pathOf('opus');
        const sat = path.findLastIndex((p) => p.visit === 'seated' && p.idle === 'none' && same(p.tile, office.seats.opus));
        return path.slice(sat + 1).some((p) => p.idle !== 'none');
      }, { timeout: 10_000 })
      .toBe(true);
    await neverOnPlayer();
  });
});

test('M4-U3 without PIXEL_OFFICE_IDLE_MS, or with a bad one, an isolated office never idles', async () => {
  await test.step('a seed alone: the renderer runs with no threshold, and everyone stays at their seat', async () => {
    await open({ PIXEL_OFFICE_IDLE_SEED: SEED });
    expect(await page.evaluate(() => window.pixelApi.idleArgs)).toEqual(['--pixel-office-idle-seed=6']);
    expect((await state()).idleThresholdMs).toBeNull();
    // Twice the threshold the other tests use; the unit tests prove an Infinity threshold never idles at any time.
    await page.waitForTimeout(3_000);
    for (const c of (await state()).creatures) expect(c, c.id).toMatchObject({ idle: 'none', visit: 'seated', tile: office.seats[c.id], facing: 'down' });
    expect(await zzzOver(office.seats.neon)).toBe(false);
    await app!.close();
    app = undefined;
  });

  await test.step('PIXEL_OFFICE_IDLE_MS=0 falls back to never, without a crash', async () => {
    await open({ PIXEL_OFFICE_IDLE_MS: '0', PIXEL_OFFICE_IDLE_SEED: SEED });
    expect((await state()).idleThresholdMs).toBeNull();
    await page.waitForTimeout(1_000);
    expect(new Set(Object.values(await idleModes()))).toEqual(new Set(['none']));
  });
});
