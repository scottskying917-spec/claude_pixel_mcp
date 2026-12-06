import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { DEMO_CWD, FAKE_KEY, GROK_COMMAND, agentInput, bashOutput, permissionRequest, postToolUse, preToolUse, subagentStart } from '../fixtures/hook-payloads.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { CreatureDump, ModelId, MonitorColor, OfficeStateDump, Tile } from '../src/shared/types.ts';
import { MONITOR_SCREEN } from '../src/renderer/visuals.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm4-monitor-card');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const WINDOW = { width: 960, height: 672 };
const NAMES = new Map(parseManifest(JSON.parse(readFileSync(join(ROOT, 'dist', 'sprites', 'manifest.json'), 'utf8'))).map((s) => [s.id, s.name]));
const nameOf = (id: ModelId) => NAMES.get(`creature_${id}`)!;
/** The five desks with the heads above them, at 3x. */
const DESKS_CLOSEUP = { x: 180, y: 140, width: 720, height: 160 };
/** A walk across the office and a 5 s talk. */
const VISIT_TIMEOUT = 20_000;
const GROK_TASK = 'Grok：查 demo office 的社群反應';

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
 * An isolated office, emitting live events after load. Main's `Notification.show` is replaced first, so no real toast
 * can show; every sound plays at volume 0.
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
  });
  expect(await page.evaluate(() => window.pixelApi.isolated)).toBe(true);
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const creature = async (id: ModelId): Promise<CreatureDump> => (await state()).creatures.find((c) => c.id === id)!;
/** Each creature's monitor: a fixed one by its model, a subagent (M4 D6) by its instanceId. */
const monitors = async () => Object.fromEntries((await state()).creatures.map((c) => [c.subagent ? c.instanceId : c.id, c.monitorColor]));
const shot = (name: string, clip?: typeof DESKS_CLOSEUP) => page.screenshot({ path: join(SHOTS, `${name}.png`), clip });
const card = () => page.locator('#inspect-popup');
const cardLines = () => card().locator('div').allTextContents();

/**
 * The RGB on screen at a CSS pixel. A one-pixel PNG has a single row, so its pixel follows the filter byte as is,
 * whatever the filter.
 */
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

/**
 * Waits until `id`'s monitor is `color` in the dump and on screen, at its desk: a fixed creature's own, or the guest
 * desk a subagent sits at (M4 D6).
 */
async function expectMonitor(id: ModelId | `subagent:${string}`, color: MonitorColor): Promise<void> {
  const find = async () => (await state()).creatures.find((c) => c.id === id || c.instanceId === id)!;
  await expect.poll(async () => (await find()).monitorColor, { message: `${id}'s monitor` }).toBe(color);
  const at = screenOf((await find()).seat!);
  await expect.poll(() => pixelAt(at.x, at.y), { message: `${id}'s screen pixel` }).toBe(MONITOR_SCREEN[color]);
}

/** One tap, then waits for the step to land; fails if the player does not move. */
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

/** Across then up or down (`xy`), or the other way round (`yx`), on open floor. */
async function walkTo(goal: Tile, order: 'xy' | 'yx' = 'xy'): Promise<void> {
  const across = async () => {
    for (let p = (await state()).player.tile; p.x !== goal.x; p = (await state()).player.tile) await step(p.x < goal.x ? 'ArrowRight' : 'ArrowLeft');
  };
  const upDown = async () => {
    for (let p = (await state()).player.tile; p.y !== goal.y; p = (await state()).player.tile) await step(p.y < goal.y ? 'ArrowDown' : 'ArrowUp');
  };
  for (const leg of order === 'xy' ? [across, upDown] : [upDown, across]) await leg();
  expect((await state()).player.tile).toEqual(goal);
}

/** Whether two screen boxes overlap. */
const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const tileBox = (t: Tile) => ({ x: t.x * TILE_SIZE * ZOOM, y: t.y * TILE_SIZE * ZOOM, width: TILE_SIZE * ZOOM, height: TILE_SIZE * ZOOM });

/** The card is whole inside the window, one screen line per row, and clear of the player and the creature it describes. */
async function expectCardInWindow(about: Tile): Promise<void> {
  const box = (await card().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(WINDOW.width);
  expect(box.y + box.height).toBeLessThanOrEqual(WINDOW.height);
  expect(overlaps(box, tileBox((await state()).player.tile))).toBe(false);
  expect(overlaps(box, tileBox(about))).toBe(false);
  const heights = await card().locator('div').evaluateAll((divs) => divs.map((d) => (d as HTMLElement).offsetHeight));
  expect(new Set(heights).size).toBe(1);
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

test('M4-U1 each desk monitor glows by what its creature does, and stays on the desk while the creature visits', async () => {
  await open();

  await test.step('every monitor is off while the office is idle', async () => {
    expect(await monitors()).toEqual({ opus: 'off', neon: 'off', hydrogen: 'off', grok: 'off', sonnet: 'off' });
    await expectMonitor('opus', 'off');
    await shot('01-all-off', DESKS_CLOSEUP);
  });

  await test.step('Edit is blue, and stays blue through its PostToolUse', async () => {
    const input = { file_path: `${DEMO_CWD}\\src\\office.ts`, old_string: 'a', new_string: 'b' };
    hook(preToolUse('Edit', input, 'toolu_m4_edit'));
    await expectMonitor('opus', 'blue');
    const seq = (await state()).snapshotSeq;
    hook(postToolUse('Edit', input, 'toolu_m4_edit', { filePath: input.file_path }));
    await expect.poll(async () => (await state()).snapshotSeq).toBeGreaterThan(seq);
    expect(await creature('opus')).toMatchObject({ state: 'working', monitorColor: 'blue' });
    await expectMonitor('opus', 'blue');
    await shot('02-opus-edit-blue', DESKS_CLOSEUP);
  });

  await test.step('Bash is orange', async () => {
    hook(preToolUse('Bash', { command: 'git status', description: '看工作區狀態' }, 'toolu_m4_bash'));
    await expectMonitor('opus', 'orange');
    await shot('03-opus-bash-orange', DESKS_CLOSEUP);
  });

  await test.step('Read is cyan', async () => {
    hook(preToolUse('Read', { file_path: `${DEMO_CWD}\\README.md` }, 'toolu_m4_read'));
    await expectMonitor('opus', 'cyan');
    await shot('04-opus-read-cyan', DESKS_CLOSEUP);
  });

  await test.step('Agent is purple', async () => {
    hook(preToolUse('Agent', agentInput('Explore'), 'toolu_m4_agent'));
    await expectMonitor('opus', 'purple');
    await shot('05-opus-agent-purple', DESKS_CLOSEUP);
  });

  await test.step('delegating through Bash stays purple; the delegate is white; a verifying subagent is green', async () => {
    hook(preToolUse('Bash', { command: 'agy -p "review the diff" --model gemini-4-neon-high', description: 'Neon 審查差異' }, 'toolu_m4_agy'));
    await expect.poll(async () => [(await creature('opus')).state, (await creature('neon')).state]).toEqual(['delegating', 'working']);
    await expectMonitor('opus', 'purple');
    await expectMonitor('neon', 'white');
    const verifier = { agent_id: 'agent-m4-verify', agent_type: 'verifier' };
    hook(subagentStart(verifier.agent_id, verifier.agent_type));
    hook(preToolUse('Bash', { command: 'npx vitest run' }, 'toolu_m4_verify', verifier));
    // The verifier is its own creature on the first guest seat (M4 D6); Melo, Sonnet itself, stays off.
    const subagent = `subagent:${verifier.agent_id}` as const;
    await expect.poll(async () => (await state()).creatures.find((c) => c.instanceId === subagent), { timeout: 10_000 }).toMatchObject({ state: 'verifying', visit: 'seated', tile: office.guestSeats[0] });
    await expectMonitor(subagent, 'green');
    expect(await monitors()).toEqual({ opus: 'purple', neon: 'white', hydrogen: 'off', grok: 'off', sonnet: 'off', [subagent]: 'green' });
    await shot('06-purple-white-green', DESKS_CLOSEUP);
  });

  await test.step('a tool in no group is white', async () => {
    hook(preToolUse('mcp__demo__lookup', { query: 'office' }, 'toolu_m4_mcp'));
    await expect.poll(async () => (await creature('opus')).state).toBe('working');
    await expectMonitor('opus', 'white');
    await shot('07-opus-unknown-white', DESKS_CLOSEUP);
  });

  await test.step('idle is off', async () => {
    emit(['activity', '--model', 'opus', '--state', 'idle', '--task', '休息']);
    await expectMonitor('opus', 'off');
  });

  await test.step('waiting on approval for Bash: Opus walks to the player, and its monitor stays orange on the desk', async () => {
    hook(permissionRequest('Bash', { command: 'rm -rf build' }));
    await expect.poll(async () => (await creature('opus')).visit, { timeout: VISIT_TIMEOUT }).toBe('talking');
    const opus = await creature('opus');
    expect(opus).toMatchObject({ state: 'waiting_user', monitorColor: 'orange' });
    expect(opus.tile).not.toEqual(office.seats.opus);
    await expectMonitor('opus', 'orange');
    await shot('08-visiting-monitor-stays');
  });
});

test("M4-U1 the card after several finished tasks: 上次, 更早 and 專案, plain, one line each, inside the window at the edges", async () => {
  await open();
  const LONG = 'D：把社群回饋整理成白話摘要，排好優先順序，再寫一份很長很長的說明給大家看';
  const NOW = '現在的工作：比較兩份回饋';

  await test.step("Grok finishes six tasks, the last a grok -p call with a key, and starts a seventh", async () => {
    for (const task of ['最舊的一筆，應該看不到', 'A：整理回饋', 'B：整理回饋', 'C：整理回饋', LONG]) {
      emit(['activity', '--model', 'grok', '--state', 'working', '--task', task]);
      emit(['activity', '--model', 'grok', '--state', 'idle', '--task', task]);
    }
    const input = { command: GROK_COMMAND, description: GROK_TASK };
    hook(preToolUse('Bash', input, 'toolu_m4_grok'));
    await expect.poll(async () => (await creature('grok')).state).toBe('working');
    // A 429: the result is 額度不足, and Grok stays at its desk.
    hook(postToolUse('Bash', input, 'toolu_m4_grok', bashOutput('', 'Error: 429 Too Many Requests')));
    await expect.poll(async () => (await creature('grok')).state).toBe('idle');
    emit(['activity', '--model', 'grok', '--state', 'working', '--task', NOW]);
    await expect.poll(async () => (await creature('grok')).task).toBe(NOW);
  });

  await test.step("in front of Grok's desk the card shows the task on line 3, the project, 上次 and four 更早 rows", async () => {
    // Up first: the guest desk at (14,8) (M4 D4) stands in the column below Grok's.
    await walkTo({ x: office.seats.grok.x, y: office.seats.grok.y + 2 }, 'yx');
    await expect.poll(async () => (await state()).popup?.instanceId).toBe('model:grok');
    const popup = (await state()).popup!;
    expect(popup.project).toBe('demo-office');
    expect(popup.history.map((h) => [h.outcome, h.summary])).toEqual([
      ['rate_limited', GROK_TASK],
      ['done', LONG],
      ['done', 'C：整理回饋'],
      ['done', 'B：整理回饋'],
      ['done', 'A：整理回饋'],
    ]);
    const hhmm = (iso: string) => `${String(new Date(iso).getHours()).padStart(2, '0')}:${String(new Date(iso).getMinutes()).padStart(2, '0')}`;
    await expect.poll(cardLines).toEqual([
      `${nameOf('grok')} · grok`,
      '工作中',
      NOW,
      '專案：demo-office',
      expect.stringMatching(/^已跑 \d\d:\d\d:\d\d$/),
      expect.stringMatching(/^額度 /),
      `上次 額度不足 · ${GROK_TASK}`,
      '更早',
      `${hhmm(popup.history[1].ts)} 完成 · ${LONG}`,
      `${hhmm(popup.history[2].ts)} 完成 · C：整理回饋`,
      `${hhmm(popup.history[3].ts)} 完成 · B：整理回饋`,
      `${hhmm(popup.history[4].ts)} 完成 · A：整理回饋`,
    ]);
    const text = (await card().textContent())!;
    expect(text).not.toContain('grok -p');
    expect(text).not.toContain('--api-key');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toContain('最舊的一筆');
    expect(JSON.stringify(await state())).not.toContain(FAKE_KEY);
    // The long row is cut with an ellipsis on screen; its text stays whole for the dump and the journey.
    const long = card().locator('div', { hasText: LONG });
    expect(await long.evaluate((el) => [getComputedStyle(el).textOverflow, getComputedStyle(el).whiteSpace, el.scrollWidth > el.clientWidth])).toEqual(['ellipsis', 'pre', true]);
    expect(await card().evaluate((el) => [getComputedStyle(el).pointerEvents, document.activeElement === el, [...new Set([...el.querySelectorAll('*')].map((e) => e.tagName))]])).toEqual(['none', false, ['DIV']]);
    await expectCardInWindow(office.seats.grok);
    await shot('09-grok-card');
  });

  await test.step('a visitor next to the player in the bottom left corner: the card stays inside the window', async () => {
    await walkTo({ x: 1, y: 12 });
    emit(['notify', '--model', 'grok', '--summary', '來看卡片']);
    await expect.poll(async () => (await creature('grok')).visit, { timeout: VISIT_TIMEOUT }).toBe('talking');
    await expect.poll(async () => (await state()).popup?.instanceId).toBe('model:grok');
    await expect.poll(async () => (await cardLines()).length).toBe(12);
    await expectCardInWindow((await creature('grok')).tile);
    await shot('10-card-bottom-left');
    await expect.poll(async () => (await creature('grok')).visit, { timeout: VISIT_TIMEOUT }).toBe('seated');
  });

  await test.step('a visitor next to the player in the top right corner: the card stays inside the window', async () => {
    await walkTo({ x: 18, y: 2 }, 'yx');
    emit(['notify', '--model', 'grok', '--summary', '再來看卡片']);
    await expect.poll(async () => (await creature('grok')).visit, { timeout: VISIT_TIMEOUT }).toBe('talking');
    await expect.poll(async () => (await state()).popup?.instanceId).toBe('model:grok');
    await expect.poll(async () => (await cardLines()).length).toBe(12);
    await expectCardInWindow((await creature('grok')).tile);
    await shot('11-card-top-right');
  });
});
