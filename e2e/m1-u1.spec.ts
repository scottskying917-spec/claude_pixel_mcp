import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { OFFICE_ROWS, parseOffice, tileAt } from '../src/shared/office.ts';
import type { OfficeStateDump } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SCREENSHOT = join(ROOT, 'test-results', 'm1-u1.png');
const office = parseOffice(OFFICE_ROWS);

type Key = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';
type Sample = { moving: boolean; frame: number };

let app: ElectronApplication;
let page: Page;
let dataDir: string;

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());

/** Taps a key and samples the player every animation frame until the step ends, or 300 ms pass with no step. */
async function tap(key: Key): Promise<{ samples: Sample[]; after: OfficeStateDump }> {
  const sampling = page.evaluate(
    () =>
      new Promise<Sample[]>((done) => {
        const samples: Sample[] = [];
        const start = performance.now();
        const tick = () => {
          const { moving, frame } = window.__pixelOffice.state().player;
          samples.push({ moving, frame });
          const started = samples.some((s) => s.moving);
          if ((started && !moving) || (!started && performance.now() - start > 300)) done(samples);
          else requestAnimationFrame(tick);
        };
        tick();
      }),
  );
  await page.keyboard.press(key);
  return { samples: await sampling, after: await state() };
}

/** Taps `key` until the player stands on `axis` = `goal`; fails if a tap makes no progress. */
async function walkTo(key: Key, axis: 'x' | 'y', goal: number): Promise<void> {
  for (let s = await state(); s.player.tile[axis] !== goal; ) {
    const before = s.player.tile[axis];
    s = (await tap(key)).after;
    expect(s.player.tile[axis], `${key} from ${axis}=${before}`).not.toBe(before);
  }
}

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  // Not a first start: the tutorial (12/10 第 7 點) would take the arrow keys.
  writeFileSync(join(dataDir, 'settings.json'), '{"tutorialSeen":true}');
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined);
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('M1-U1 walkable office', async () => {
  await test.step('isolated, sandboxed window of 960x672', async () => {
    expect(existsSync(join(dataDir, 'electron-user-data'))).toBe(true);
    expect(await page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([960, 672]);
    expect(await page.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe('undefined');
    expect(await page.evaluate(() => window.pixelApi.versions.electron)).toMatch(/^45\./);
  });

  await test.step('1. player at spawn, five creatures at their seats', async () => {
    const s = await state();
    expect(s.player).toEqual({ tile: office.spawn, facing: 'down', moving: false, frame: 0, route: null });
    expect(s.creatures.map((c) => c.id).sort()).toEqual(['grok', 'hydrogen', 'neon', 'opus', 'sonnet']);
    for (const c of s.creatures) expect(c.tile, c.id).toEqual(office.seats[c.id]);
  });

  await test.step('3. a step animates, then stops', async () => {
    const before = await state();
    const { samples, after } = await tap('ArrowUp');
    const walking = samples.filter((s) => s.moving);
    expect(walking.length).toBeGreaterThan(0);
    expect(new Set(walking.map((s) => s.frame)).size).toBeGreaterThan(1);
    expect(after.player).toEqual({ tile: { x: before.player.tile.x, y: before.player.tile.y - 1 }, facing: 'up', moving: false, frame: 0, route: null });
  });

  await test.step('2. ArrowLeft repeatedly stops at the wall', async () => {
    let s = await state();
    for (let i = 0; i < 25; i++) {
      const x = s.player.tile.x;
      s = (await tap('ArrowLeft')).after;
      if (s.player.tile.x === x) break;
    }
    const stopped = s.player.tile;
    expect(tileAt(office, { x: stopped.x - 1, y: stopped.y })?.kind).toBe('wall');
    for (let i = 0; i < 3; i++) {
      const { samples, after } = await tap('ArrowLeft');
      expect(samples.every((p) => !p.moving)).toBe(true);
      expect(after.player.tile).toEqual(stopped);
      expect(after.player.facing).toBe('left');
    }
  });

  await test.step('4. a creature blocks its tile', async () => {
    const neon = (await state()).creatures.find((c) => c.id === 'neon')!;
    await walkTo('ArrowRight', 'x', neon.tile.x + 1);
    await walkTo('ArrowUp', 'y', neon.tile.y);
    const { samples, after } = await tap('ArrowLeft');
    expect(samples.every((p) => !p.moving)).toBe(true);
    expect(after.player.tile).toEqual({ x: neon.tile.x + 1, y: neon.tile.y });
    expect(after.player.facing).toBe('left');
  });

  await test.step('6. OS shortcuts and losing focus never walk the player', async () => {
    const start = await state();
    for (const combo of ['Control+ArrowDown', 'Alt+ArrowDown']) {
      await page.keyboard.press(combo);
      await page.waitForTimeout(300);
      expect((await state()).player, combo).toEqual(start.player);
    }
    // A tap buffered mid-step, then a switch to the terminal: only the step already under way may finish.
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(60);
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(60);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(600);
    const after = await state();
    expect(after.player.tile).toEqual({ x: start.player.tile.x, y: start.player.tile.y + 1 });
    expect(after.player.moving).toBe(false);
  });

  await test.step('5. screenshot', async () => {
    await page.screenshot({ path: SCREENSHOT });
    expect(existsSync(SCREENSHOT)).toBe(true);
  });
});
