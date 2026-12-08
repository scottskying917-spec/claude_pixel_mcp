import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { permissionRequest, preToolUse, sessionEnd, subagentStart } from '../fixtures/hook-payloads.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { CreatureDump, OfficeStateDump, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm4-multi-project');
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const ROW = TILE_SIZE * ZOOM;
const [G1, G2] = office.guestSeats;
/** What each project's STATE.md says besides its 額度 block: it must never reach the screen or the dump. */
const MARKER = 'FREE-TEXT-MARKER-m4u5';

let dir: string;
let dataDir: string;
let alpha: string;
let beta: string;
let app: ElectronApplication | undefined;
let page: Page;

const dataEnv = () => ({ ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir });
const iso = (ms: number) => new Date(ms).toISOString();

/** A project folder's STATE.md: a task and a phase in free text, then the 額度 block with `quotaLines`. */
function writeState(project: string, ...quotaLines: string[]): void {
  mkdirSync(join(project, '.ai'), { recursive: true });
  writeFileSync(join(project, '.ai', 'STATE.md'), `# STATE\n\n## 目前任務\n- ${MARKER} 任務\n- 階段：${MARKER}\n\n## 額度\n${quotaLines.join('\n')}\n`);
}

/** `emit.ts hook`, the same conversion and redaction the real hook does, for session `session` working in `cwd`. */
function hook(payload: object, session: string, cwd: string): void {
  const input = JSON.stringify({ ...payload, session_id: session, cwd });
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), 'hook'], { env: dataEnv(), encoding: 'utf8', input });
  expect(r.status, r.stderr).toBe(0);
}

/**
 * An isolated office bound to `alpha`. Main's `Notification.show` is replaced first, so no real toast can show; every
 * sound plays at volume 0.
 */
async function open(): Promise<void> {
  app = await electron.launch({ args: ['.', '--project', alpha], cwd: ROOT, env: dataEnv() });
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
const byKey = async (key: string): Promise<CreatureDump | undefined> => (await state()).creatures.find((c) => c.instanceId === key);
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const hud = () => page.locator('#project-hud');
const visibleLabels = () => page.locator('#label-layer .project-label:not([hidden])');

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The HUD covers none of `selector`'s box, and the window draws over it, not under it. */
async function hudClearOf(selector: string): Promise<void> {
  const other = (await page.locator(selector).boundingBox())!;
  expect(overlaps((await hud().boundingBox())!, other), `the HUD over ${selector}`).toBe(false);
  const onTop = await page.evaluate((sel) => {
    const hudEl = document.getElementById('project-hud')!;
    return hudEl.compareDocumentPosition(document.querySelector(sel)!) & Node.DOCUMENT_POSITION_FOLLOWING;
  }, selector);
  expect(onTop, `${selector} comes after the HUD, so it paints over it`).toBeTruthy();
}

/** Each visible label: its text and the tile of the head it sits beside, from its screen position. */
async function labels(): Promise<{ text: string; tile: Tile; box: Box }[]> {
  const out = [];
  for (const label of await visibleLabels().all()) {
    const box = (await label.boundingBox())!;
    // Right of the head: its left edge one pixel past the sprite's right edge, its top two screen pixels under the head's.
    const tile = { x: Math.round((box.x - (TILE_SIZE + 1) * ZOOM) / ROW), y: Math.round((box.y - 2) / ROW) };
    out.push({ text: (await label.textContent())!, tile, box });
  }
  return out.sort((a, b) => a.tile.x - b.tile.x);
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

/** Neither the dump nor anything on screen holds a path of the run or a word of a STATE.md's free text. */
async function expectNoLeak(): Promise<void> {
  const dump = JSON.stringify(await state());
  const text = await page.evaluate(() => document.body.innerText);
  for (const [what, haystack] of [['the dump', dump], ['the page text', text]] as const) {
    for (const leak of [dir, dir.replaceAll('\\', '/'), JSON.stringify(dir).slice(1, -1), basename(dir), MARKER, '任務', '階段']) {
      expect(haystack.includes(leak), `${what} holds ${leak}`).toBe(false);
    }
  }
}

test.beforeAll(() => {
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
});
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  alpha = join(dataDir, 'alpha');
  beta = join(dataDir, 'beta');
  // Two projects in the data dir, neither saying Grok is out yet (the fixture's own STATE.md has a reset long past).
  writeState(alpha);
  writeState(beta, `- neon exhausted_at=${iso(Date.now())} resets_at=${iso(Date.now() + 60 * 60_000)}`);
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('M4-U5 two projects in one office: the HUD lists both, busy creatures carry their project, Grok reads every STATE.md', async () => {
  test.setTimeout(180_000);
  await open();

  await test.step('the bound project is listed alone before any session, and Grok is not out', async () => {
    await expect(hud()).toHaveText('專案：alpha');
    const s = await state();
    expect(s.projects).toEqual([{ name: 'alpha', sessions: 0, grokExhausted: false }]);
    expect(s.creatures.find((c) => c.id === 'grok')!.quotaColor).toBe('normal');
    await expect(visibleLabels()).toHaveCount(0);
    // It takes a click (which switches the project) but never a tab stop, and sits on the top wall, where nothing else is drawn.
    expect(await hud().evaluate((el) => [getComputedStyle(el).pointerEvents, getComputedStyle(el).cursor, el.tabIndex, el.childElementCount, el.getAttribute('title')])).toEqual(['auto', 'pointer', -1, 0, '點這裡換專案資料夾']);
    const box = (await hud().boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(ROW);
  });

  await test.step('a session in each project: the HUD lists both, the bound one first', async () => {
    hook(subagentStart('agent-alpha', 'Explore'), 's-alpha', alpha);
    hook(subagentStart('agent-beta', 'Explore'), 's-beta', beta);
    hook(preToolUse('Edit', { file_path: 'src/b.ts', old_string: 'a', new_string: 'b' }, 'toolu_m4u5_1'), 's-beta', beta);
    await expect(hud()).toHaveText('專案：alpha · beta');
    await expect.poll(async () => (await state()).projects).toEqual([
      { name: 'alpha', sessions: 1, grokExhausted: false },
      { name: 'beta', sessions: 1, grokExhausted: false },
    ]);
    await shot('01-hud-two-projects');
  });

  await test.step('each busy creature carries its own project beside its head, subagents included; idle ones none', async () => {
    await expect.poll(() => byKey('subagent:agent-alpha'), { timeout: 15_000 }).toMatchObject({ visit: 'seated', tile: G1, project: 'alpha', state: 'working' });
    await expect.poll(() => byKey('subagent:agent-beta'), { timeout: 15_000 }).toMatchObject({ visit: 'seated', tile: G2, project: 'beta', state: 'working' });
    expect(await byKey('model:opus')).toMatchObject({ state: 'working', project: 'beta' });
    await expect(visibleLabels()).toHaveCount(3);
    const shown = await labels();
    expect(shown.map(({ text, tile }) => ({ text, tile }))).toEqual([
      { text: 'alpha', tile: G1 },
      { text: 'beta', tile: office.seats.opus },
      { text: 'beta', tile: G2 },
    ]);
    // Under the head's top edge: clear of the cue, the zzz and the speech bubble's tail, all drawn above the head.
    for (const { tile, box } of shown) expect(box.y).toBeGreaterThanOrEqual(tile.y * ROW);
    await shot('02-labels-on-busy-creatures');
  });

  await test.step("each subagent's card shows its own project", async () => {
    await walkTo({ x: G1.x, y: G1.y - 1 }, 'yx');
    await expect.poll(async () => (await state()).popup).toMatchObject({ instanceId: 'subagent:agent-alpha', project: 'alpha' });
    await expect(page.locator('#inspect-popup')).toContainText('專案：alpha');
    await expectNoLeak();
    await walkTo({ x: G2.x, y: G2.y - 1 });
    await expect.poll(async () => (await state()).popup).toMatchObject({ instanceId: 'subagent:agent-beta', project: 'beta' });
    await expect(page.locator('#inspect-popup')).toContainText('專案：beta');
    await hudClearOf('#inspect-popup');
  });

  await test.step("Grok turns red when only beta's STATE.md says Grok is out", async () => {
    writeState(beta, `- grok exhausted_at=${iso(Date.now())} resets_at=${iso(Date.now() + 60 * 60_000)}`);
    await expect.poll(async () => (await state()).creatures.find((c) => c.id === 'grok')!.quotaColor).toBe('red');
    expect((await state()).projects).toEqual([
      { name: 'alpha', sessions: 1, grokExhausted: false },
      { name: 'beta', sessions: 1, grokExhausted: true },
    ]);
  });

  await test.step('a call from beta shows the banner, and the HUD covers none of it', async () => {
    hook(permissionRequest('Bash', { command: 'npm publish' }), 's-beta', beta);
    await expect(page.locator('#find-me-banner')).toBeVisible();
    await hudClearOf('#find-me-banner');
  });

  // In isolated mode the cabinet's project is always the data dir's own `cabinet/project` folder (M3 D8).
  await test.step('the file cabinet and the model menu stay on what they were bound to, never beta', async () => {
    await walkTo({ x: 16, y: 2 }, 'xy');
    await page.keyboard.press('Enter');
    await expect(page.locator('#file-cabinet')).toBeVisible();
    await expect(page.locator('#file-cabinet')).toContainText('專案：project');
    await expect(page.locator('#file-cabinet')).not.toContainText('beta');
    await hudClearOf('#file-cabinet');
    await page.keyboard.press('Escape');
    await expect(page.locator('#file-cabinet')).toBeHidden();
    await page.keyboard.press('m');
    await expect(page.locator('#model-switch-menu')).toBeVisible();
    await expect(page.locator('#model-switch-menu')).toContainText('專案 alpha');
    await expect(page.locator('#model-switch-menu')).not.toContainText('beta');
    await hudClearOf('#model-switch-menu');
    expect(await page.evaluate(async () => [(await window.pixelApi.listCabinet()).projectName, (await window.pixelApi.listModelOptions()).projectName])).toEqual(['project', 'alpha']);
    await page.keyboard.press('Escape');
    await expect(page.locator('#model-switch-menu')).toBeHidden();
    await expectNoLeak();
  });

  await test.step("beta's session ends: only alpha is left, and every label goes, though beta's subagent still works", async () => {
    hook(sessionEnd(), 's-beta', beta);
    await expect(hud()).toHaveText('專案：alpha');
    await expect.poll(async () => (await state()).projects).toEqual([{ name: 'alpha', sessions: 1, grokExhausted: false }]);
    await expect(visibleLabels()).toHaveCount(0);
    expect(await byKey('subagent:agent-beta')).toMatchObject({ state: 'working', project: 'beta' });
    await shot('03-one-project-no-labels');
    await expectNoLeak();
  });
});
