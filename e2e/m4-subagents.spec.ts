import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { preToolUse, subagentStart, subagentStop } from '../fixtures/hook-payloads.ts';
import { OFFICE_ROWS, TILES, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import { TIMEOUT_MS } from '../src/shared/state-machine.ts';
import type { CreatureDump, MonitorColor, OfficeStateDump, Tile } from '../src/shared/types.ts';
import { MONITOR_SCREEN } from '../src/renderer/visuals.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm4-subagents');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const [G1, G2, G3] = office.guestSeats;
const W = office.waitingTiles;
/** A walk across the office, a 5 s talk and the walk out. */
const VISIT_TIMEOUT = 25_000;

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;
let page: Page;

const dataEnv = () => ({ ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir });

/** `emit.ts hook`, the same conversion and redaction the real hook does; `ts` backdates the line. */
function hook(payload: object, ts?: string): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), 'hook', ...(ts ? ['--ts', ts] : [])], { env: dataEnv(), encoding: 'utf8', input: JSON.stringify(payload) });
  expect(r.status, r.stderr).toBe(0);
}

/**
 * An isolated office. Main's `Notification.show` is replaced first, so no real toast can show; every sound plays at
 * volume 0. A trace of the state, sampled every 50 ms, starts right away.
 */
async function open(): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: dataEnv() });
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

const key = (agentId: string) => `subagent:${agentId}`;
const caller = (agentId: string) => ({ agent_id: agentId, agent_type: 'Explore' });
const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const trace = () => page.evaluate(() => (window as unknown as { __trace: OfficeStateDump[] }).__trace);
const subagent = async (agentId: string): Promise<CreatureDump | undefined> => (await state()).creatures.find((c) => c.instanceId === key(agentId));
const expectSubagent = (agentId: string, fields: Partial<CreatureDump>, timeout = 15_000) => expect.poll(() => subagent(agentId), { timeout, message: agentId }).toMatchObject(fields);
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const nextTo = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
const isDoor = (t: Tile) => office.doors.some((d) => same(d, t));

/** The samples of one subagent, as `visit@x,y` with repeats dropped; `gone` while it is not in the dump. */
async function pathOf(agentId: string): Promise<string[]> {
  const out: string[] = [];
  for (const s of await trace()) {
    const c = s.creatures.find((x) => x.instanceId === key(agentId));
    const at = c ? `${c.visit}@${c.tile.x},${c.tile.y}` : 'gone';
    if (out.at(-1) !== at) out.push(at);
  }
  return out;
}

/** The path once the trace, sampled every 50 ms, has caught up with `last`. */
async function pathEndingAt(agentId: string, last: string): Promise<string[]> {
  await expect.poll(async () => (await pathOf(agentId)).at(-1), { message: `${agentId}'s path` }).toBe(last);
  return pathOf(agentId);
}

/** Every sample so far: nobody on the player, and Melo, Sonnet itself, at desk 5 the whole time. */
async function invariants(): Promise<void> {
  for (const s of await trace()) {
    for (const c of s.creatures) expect(same(c.tile, s.player.tile), `${c.instanceId} on the player at ${c.tile.x},${c.tile.y}`).toBe(false);
    expect(s.creatures[4]).toMatchObject({ instanceId: 'model:sonnet', subagent: null, tile: office.seats.sonnet, visit: 'seated' });
  }
}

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

/** The middle of the screen of the monitor on the desk below `seat`. */
const screenOf = (seat: Tile) => ({ x: (seat.x * TILE_SIZE + 7) * ZOOM + 1, y: ((seat.y + 1) * TILE_SIZE + 11) * ZOOM + 1 });

async function expectGuestMonitor(agentId: string, seat: Tile, color: MonitorColor): Promise<void> {
  await expectSubagent(agentId, { monitorColor: color });
  const at = screenOf(seat);
  await expect.poll(() => pixelAt(at.x, at.y), { message: `${agentId}'s screen pixel` }).toBe(MONITOR_SCREEN[color]);
}

/** Pixels down the middle of a tile, where a creature standing there is drawn: all floor colour once it is gone. */
async function tileIsBare(tile: Tile): Promise<boolean> {
  const color = TILES[OFFICE_ROWS[tile.y][tile.x]].color;
  for (const dy of [3, 7, 11, 14]) {
    if ((await pixelAt((tile.x * TILE_SIZE + 8) * ZOOM + 1, (tile.y * TILE_SIZE + dy) * ZOOM + 1)) !== color) return false;
  }
  return true;
}

/** One speech bubble element per creature on screen: a creature taken off the screen takes its own with it. */
const speechElements = () => page.locator('#speech-layer .speech').count();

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

test('M4-U4 subagents walk in at the door to guest seats then a waiting tile, report when done, and leave by the door', async () => {
  test.setTimeout(150_000);
  await open();
  const player = (await state()).player.tile;

  await test.step('one subagent appears on a door tile and walks in to the first guest seat', async () => {
    hook(subagentStart('agent-m4-1', 'Explore'));
    await expect.poll(async () => {
      const c = await subagent('agent-m4-1');
      return c !== undefined && c.visit === 'returning' && !isDoor(c.tile);
    }).toBe(true);
    await shot('01-walking-in-from-the-door');
    await expectSubagent('agent-m4-1', { visit: 'seated', tile: G1, seat: G1 });
    const path = await pathEndingAt('agent-m4-1', `seated@${G1.x},${G1.y}`);
    expect(path[0], path.join(' ')).toBe('gone');
    expect(path[1], path.join(' ')).toMatch(/^returning@(9|10),13$/);
  });

  await test.step('three on the guest seats, left to right, with their monitors lit by their own tools; the fourth on a waiting tile with none', async () => {
    for (const id of ['agent-m4-2', 'agent-m4-3', 'agent-m4-4']) hook(subagentStart(id, 'Explore'));
    hook(preToolUse('Bash', { command: 'ls src' }, 'toolu_m4u4_1', caller('agent-m4-1')));
    hook(preToolUse('Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }, 'toolu_m4u4_2', caller('agent-m4-2')));
    hook(preToolUse('Read', { file_path: 'src/b.ts' }, 'toolu_m4u4_3', caller('agent-m4-3')));
    hook(preToolUse('Grep', { pattern: 'todo' }, 'toolu_m4u4_4', caller('agent-m4-4')));
    await expectSubagent('agent-m4-2', { visit: 'seated', tile: G2 });
    await expectSubagent('agent-m4-3', { visit: 'seated', tile: G3 });
    await expectSubagent('agent-m4-4', { visit: 'seated', tile: W[0], seat: W[0], monitorColor: null });
    await expectGuestMonitor('agent-m4-1', G1, 'orange');
    await expectGuestMonitor('agent-m4-2', G2, 'blue');
    await expectGuestMonitor('agent-m4-3', G3, 'cyan');
    const s = await state();
    expect(s.creatures.map((c) => c.instanceId)).toEqual(['model:opus', 'model:neon', 'model:hydrogen', 'model:grok', 'model:sonnet', ...[1, 2, 3, 4].map((n) => key(`agent-m4-${n}`))]);
    expect(s.offstageSubagents).toBe(0);
    for (const n of [2, 3, 4]) expect((await pathOf(`agent-m4-${n}`))[1], `agent-m4-${n} came in at a door`).toMatch(/^returning@(9|10),13$/);
    await shot('02-three-on-guest-seats-one-waiting');
  });

  await test.step('the one on the middle guest seat finishes: it walks to the player and says 做完了！, and the waiting one moves up to its seat at once', async () => {
    const tier2 = (await state()).notifications.tier2;
    hook(subagentStop('agent-m4-2', 'Explore'));
    await expectSubagent('agent-m4-2', { seat: null, state: 'idle' });
    // Its seat is free the moment it gets up: the fourth sets off for it while the second is still out.
    await expectSubagent('agent-m4-4', { seat: G2 });
    expect(await subagent('agent-m4-2')).toBeDefined();
    await expectSubagent('agent-m4-2', { visit: 'talking', speech: '做完了！' }, VISIT_TIMEOUT);
    const talking = (await subagent('agent-m4-2'))!;
    expect(nextTo(talking.tile, player)).toBe(true);
    await expect(page.locator('#speech-layer .speech:not([hidden])')).toHaveText(['做完了！']);
    expect((await state()).notifications.tier2).toBe(tier2 + 1);
    await shot('03-reporting-to-the-player');
  });

  await test.step('then it walks to the door and is gone from the dump and the screen; the fourth sits on the freed guest seat', async () => {
    const atDoor = await page.waitForFunction(
      (id) => {
        const c = window.__pixelOffice.state().creatures.find((x) => x.instanceId === id);
        return c !== undefined && c.tile.y === 13 ? c.tile : null;
      },
      key('agent-m4-2'),
      { polling: 'raf', timeout: VISIT_TIMEOUT },
    );
    const door = (await atDoor.jsonValue()) as Tile;
    await shot('04-leaving-at-the-door');
    expect(isDoor(door)).toBe(true);
    await expect.poll(() => subagent('agent-m4-2')).toBeUndefined();
    await expect.poll(() => tileIsBare(door), { message: 'nothing drawn on the door' }).toBe(true);
    await expect.poll(async () => [await speechElements(), (await state()).creatures.length]).toEqual([8, 8]);
    const path = await pathEndingAt('agent-m4-2', 'gone');
    const talked = path.findIndex((p) => p.startsWith('talking@'));
    expect(path.at(-2), path.join(' ')).toMatch(/@(9|10),13$/);
    expect(path.slice(talked).some((p) => p === `seated@${G2.x},${G2.y}`), 'never sat back down').toBe(false);
    await expectSubagent('agent-m4-4', { visit: 'seated', tile: G2, seat: G2, monitorColor: 'cyan' });
    await expectGuestMonitor('agent-m4-4', G2, 'cyan');
  });

  await test.step('one that ends by timeout, with no find-me push, walks straight out of the door without visiting the player', async () => {
    const tier2 = (await state()).notifications.tier2;
    // Backdated so its work timeout ends about 6 s from now, with no newer event to end it.
    hook(subagentStart('agent-m4-timeout', 'Explore'), new Date(Date.now() - TIMEOUT_MS.work.sonnet + 6_000).toISOString());
    await expectSubagent('agent-m4-timeout', { visit: 'seated', tile: W[0], seat: W[0] });
    await expectSubagent('agent-m4-timeout', { seat: null, state: 'idle' }, 15_000);
    await expect.poll(() => subagent('agent-m4-timeout'), { timeout: VISIT_TIMEOUT }).toBeUndefined();
    const path = await pathEndingAt('agent-m4-timeout', 'gone');
    expect(path.at(-2), path.join(' ')).toMatch(/@(9|10),13$/);
    expect(path.filter((p) => /^(going|talking|queued)@/.test(p)), 'never visited the player').toEqual([]);
    expect((await state()).notifications.tier2).toBe(tier2);
  });

  await invariants();
});

test('M4-U4 a subagent already running when the window opens sits on its guest seat at once, without walking in', async () => {
  hook(subagentStart('agent-m4-early', 'Explore'));
  await open();
  await expectSubagent('agent-m4-early', { tile: G1, seat: G1, visit: 'seated', state: 'working' }, 2_000);
  await page.waitForTimeout(1_000);
  // The trace may start a frame before the snapshot's subagent is drawn; it never stands anywhere but its seat.
  expect((await pathOf('agent-m4-early')).filter((p) => p !== 'gone')).toEqual([`seated@${G1.x},${G1.y}`]);
  await invariants();
});
