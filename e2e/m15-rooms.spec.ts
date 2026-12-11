/**
 * 12/10 第 11 點: one room per project. The tabs at the top switch rooms (a click or 1–9); 「＋」 adds a project's room
 * and opens its terminal; 「✕」 unpins a room; a call from another room says so on the banner, the toast and its tab, and
 * its creature walks over once the player goes there; each room keeps its own controller; the pinned rooms and the
 * last one come back on the next start.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { preToolUse, stop } from '../fixtures/hook-payloads.ts';
import { HANDOFF_PROMPT } from '../src/shared/model-switch.ts';
import type { ControllerId, OfficeStateDump } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm15-rooms');
const AGY_OPUS: ControllerId = 'agy:claude-opus-5-5-high';

let dir: string;
let dataDir: string;
let alpha: string;
let beta: string;
let gamma: string;
let terminals: string;
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeAll(() => {
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
});
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-rooms-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  [alpha, beta, gamma] = ['alpha', 'beta', 'gamma'].map((name) => join(dataDir, name));
  for (const folder of [alpha, beta, gamma]) mkdirSync(folder);
  // Every terminal the office opens is this fake one, which appends what it was asked to start.
  terminals = join(dir, 'terminals.jsonl');
  const fake = join(dir, 'fake-terminal.cjs');
  writeFileSync(fake, `require('fs').appendFileSync(${JSON.stringify(terminals)}, JSON.stringify({ plan: JSON.parse(process.argv[2]), cwd: process.cwd() }) + '\\n');\n`);
  env = { ...(process.env as Record<string, string>), PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake };
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** An isolated office, opened with `args`. Isolated runs show no toast (the notifier's own rule); every sound is muted. */
async function open(args: string[] = ['--project', alpha]): Promise<void> {
  app = await electron.launch({ args: ['.', ...args], cwd: ROOT, env });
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

/** `emit.ts hook`, as the real hook sends it, for session `session` working in `cwd`. */
function hook(payload: object, session: string, cwd: string): void {
  const input = JSON.stringify({ ...payload, session_id: session, cwd });
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), 'hook'], { env, encoding: 'utf8', input });
  expect(r.status, r.stderr).toBe(0);
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
/** Each tab as `<number><name>[!][✕]`, the current one starred, then 「＋」. */
const tabTexts = () => page.locator('#room-tabs > *').evaluateAll((els) => els.map((el) => `${el.textContent}${el.classList.contains('current') ? '*' : ''}`));
const tab = (name: string) => page.locator('#room-tabs .tab').filter({ has: page.locator('.name', { hasText: new RegExp(`^${name}$`) }) });
const plus = () => page.locator('#room-tabs .add');
const title = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
const launched = (): { plan: { args: string[] }; cwd: string }[] => (existsSync(terminals) ? readFileSync(terminals, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
const launcher = () => JSON.parse(readFileSync(join(dataDir, 'electron-user-data', 'launcher.json'), 'utf8')) as { lastProject?: string; projects: string[] };
const controllerFile = () => JSON.parse(readFileSync(join(dataDir, 'electron-user-data', 'controller.json'), 'utf8')) as Record<string, unknown>;
/** The isolated stand-in for the folder dialog: the folder it would return, or none (a cancel). */
const pickNext = (folder: string | null) => (folder === null ? rmSync(join(dataDir, 'pick-folder.txt'), { force: true }) : writeFileSync(join(dataDir, 'pick-folder.txt'), folder));
/** Main has answered every click so far: a round trip through the same IPC queue. */
const settled = () => page.evaluate(() => window.pixelApi.listFindMe());
const current = async () => (await state()).currentRoom;

/** Neither the dump nor anything on screen holds a path of the run. */
async function expectNoLeak(): Promise<void> {
  const dump = JSON.stringify(await state());
  const text = await page.evaluate(() => document.body.innerText);
  for (const [what, haystack] of [['the dump', dump], ['the page text', text]] as const) {
    for (const leak of [dir, dir.replaceAll('\\', '/'), JSON.stringify(dir).slice(1, -1), basename(dir)]) expect(haystack.includes(leak), `${what} holds ${leak}`).toBe(false);
  }
}

test('M15 the tabs: 「＋」 adds a room and opens its terminal, a tab or 1–9 switches, 「✕」 unpins, and the rooms come back on the next start', async () => {
  test.setTimeout(180_000);
  await open();
  await expect.poll(tabTexts).toEqual(['1alpha*', '＋']);
  expect(await title()).toBe('Pixel Office: alpha');

  await test.step('「＋」 cancelled changes nothing: no tab, no terminal', async () => {
    pickNext(null);
    await plus().click();
    await settled();
    expect(await tabTexts()).toEqual(['1alpha*', '＋']);
    expect(launched()).toEqual([]);
  });

  await test.step('with a window open, a click on 「＋」 only closes the window (12/10 第 8 點): no room, no launch', async () => {
    pickNext(gamma);
    await page.keyboard.press('m');
    await expect(page.locator('#model-switch-menu')).toBeVisible();
    await plus().click({ force: true });
    await expect(page.locator('#model-switch-menu')).toBeHidden();
    await settled();
    expect(await tabTexts()).toEqual(['1alpha*', '＋']);
    expect(launched()).toEqual([]);
  });

  await test.step('「＋」 on a new project with no controller of its own: its room is pinned and shown, and plain Claude Code opens there, with no prompt', async () => {
    await plus().hover();
    await shot('01-plus-hover');
    await plus().click();
    await expect.poll(tabTexts).toEqual(['1alpha✕', '2gamma*', '＋']);
    await expect.poll(title).toBe('Pixel Office: gamma');
    await expect.poll(() => launched().length).toBe(1);
    const [opened] = launched();
    expect(opened.cwd).toBe(gamma);
    const command = opened.plan.args.at(-1)!;
    expect(command).toMatch(/claude/);
    expect(command).not.toContain('--model');
    expect(command).not.toContain(HANDOFF_PROMPT);
    expect(launcher()).toEqual({ lastProject: gamma, projects: [alpha, gamma] });
    await shot('02-gamma-added');
    await expectNoLeak();
  });

  await test.step('「＋」 on a project already there only switches to it: no terminal', async () => {
    pickNext(alpha);
    await plus().click();
    await expect.poll(current).toBe('alpha');
    await settled();
    expect(launched()).toHaveLength(1);
    expect(await tabTexts()).toEqual(['1alpha*', '2gamma✕', '＋']);
  });

  await test.step('the number keys and a click on a tab switch rooms; a key with no room does nothing', async () => {
    await page.keyboard.press('2');
    await expect.poll(current).toBe('gamma');
    await page.keyboard.press('9');
    await settled();
    expect(await current()).toBe('gamma');
    await tab('alpha').click();
    await expect.poll(current).toBe('alpha');
    expect(launcher().lastProject).toBe(alpha);
  });

  await test.step('「✕」 unpins a quiet room and closes its tab; the current one has none', async () => {
    await expect(tab('alpha').locator('.close')).toHaveCount(0);
    await tab('gamma').locator('.close').click();
    await expect.poll(tabTexts).toEqual(['1alpha*', '＋']);
    expect(launcher().projects).toEqual([alpha]);
  });

  await test.step('pinned again and shown last, the next start opens on it with every pinned tab', async () => {
    pickNext(gamma);
    await plus().click();
    await expect.poll(current).toBe('gamma');
    await app!.close();
    app = undefined;
    await open([]);
    await expect.poll(tabTexts).toEqual(['1alpha✕', '2gamma*', '＋']);
    await expect.poll(title).toBe('Pixel Office: gamma');
    await shot('03-reopened');
  });
});

test('M15 another room calls: the banner names the project, its tab shows 「!」, and Koru walks over once the player goes there', async () => {
  test.setTimeout(180_000);
  await open();

  await test.step("beta's Koru finishes while the player is in alpha: nobody walks here", async () => {
    hook(preToolUse('Edit', { file_path: 'b.ts', old_string: 'a', new_string: 'b' }, 'toolu_m15_1'), 's-beta', beta);
    await expect.poll(tabTexts).toEqual(['1alpha*', '2beta', '＋']);
    hook(stop([], 's-beta'), 's-beta', beta);
    await expect(page.locator('#find-me-banner')).toBeVisible();
    await expect(page.locator('#find-me-banner')).toHaveText(/^beta：Koru 找你→ 點這裡切過去$/);
    await expect(tab('beta').locator('.mark')).toHaveText('!');
    // A Tier 1 call: the sound, and the toast where one may show (titled `Pixel Office: beta`; unit-tested, never in isolated runs).
    // The sound counts once it really plays, after an IPC round and the file's load: a busy machine takes a moment.
    await expect.poll(async () => (await state()).notifications).toMatchObject({ tier1: 1, toast: 1, sound: 1 });
    expect((await state()).creatures.find((c) => c.id === 'opus')!.visit).toBe('seated');
    expect((await state()).rooms.find((r) => r.name === 'beta')).toMatchObject({ findMe: 1, attention: true });
    expect((await page.evaluate(() => window.pixelApi.listFindMe())).map((e) => [e.reason, e.project])).toEqual([['opus_stop', 'beta']]);
    await shot('04-call-from-beta');
    await expectNoLeak();
  });

  await test.step("a click on the banner goes to beta, and beta's Koru walks over to the player", async () => {
    await page.locator('#find-me-banner').click();
    await expect.poll(current).toBe('beta');
    await expect(page.locator('#find-me-banner')).toBeHidden();
    await expect.poll(async () => (await state()).creatures.find((c) => c.id === 'opus')!.visit, { timeout: 10_000 }).not.toBe('seated');
    // Going there clears beta's 「!」, though Koru still waits on the player's reply.
    expect((await state()).rooms.find((r) => r.name === 'beta')).toMatchObject({ findMe: 0, attention: false });
    await expect(tab('beta').locator('.mark')).toHaveCount(0);
    // A room that only showed up by its work is not the one a double-click opens: the last project stays as it was,
    // none here, since `--project` records none.
    expect(launcher()).toEqual({ projects: [alpha] });
    await shot('05-koru-walks-in-beta');
  });

  await test.step("a click on a toast from another room asks the office to go there, which it does", async () => {
    await tab('alpha').click();
    await expect.poll(current).toBe('alpha');
    // The player has seen beta's Koru waiting: leaving marks nothing.
    await expect(tab('beta').locator('.mark')).toHaveCount(0);
    // What main sends on that click (onToastClick, unit-tested), the room's id: isolated runs show no toast to click.
    const betaId = (await state()).rooms.find((r) => r.name === 'beta')!.id;
    await app!.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('office:open-room', id), betaId);
    await expect.poll(current).toBe('beta');
  });

  await test.step('「＋」 on the folder of a room that showed up by its work pins it there, with no terminal', async () => {
    await tab('alpha').click();
    await expect.poll(current).toBe('alpha');
    pickNext(beta);
    await plus().click();
    await expect.poll(current).toBe('beta');
    expect((await state()).rooms.find((r) => r.name === 'beta')).toMatchObject({ pinned: true });
    expect(launcher()).toEqual({ lastProject: beta, projects: [alpha, beta] });
    expect(launched()).toEqual([]);
  });
});

test("M15 each room keeps its own controller: a switch in beta leaves alpha on Claude Code, and both are saved", async () => {
  test.setTimeout(120_000);
  writeFileSync(join(dataDir, 'pick-folder.txt'), beta);
  await open();
  await page.locator('#room-tabs .add').click();
  await expect.poll(current).toBe('beta');
  expect((await state()).controller).toBe('claude');
  await page.evaluate(async () => (await window.pixelApi.listModelOptions()).rows.length);
  const result = await page.evaluate((id) => window.pixelApi.switchController(id, { kind: 'new' }), AGY_OPUS);
  expect(result).toMatchObject({ ok: true });
  await expect.poll(async () => (await state()).controller).toBe(AGY_OPUS);
  expect(launched().at(-1)!.cwd).toBe(beta);
  await tab('alpha').click();
  await expect.poll(current).toBe('alpha');
  expect((await state()).controller).toBe('claude');
  // Kept by the folder, resolved and on Windows in lower case (優化第 4 點: a room is its folder, not its name).
  expect(controllerFile()).toEqual({ controller: 'claude', projects: { [resolve(beta).toLowerCase()]: { controller: AGY_OPUS } } });
  await tab('beta').click();
  await expect.poll(async () => (await state()).controller).toBe(AGY_OPUS);

  // Closed and added again, beta opens on its own controller, agy alone with no hand-off prompt: nothing runs until the player types.
  await tab('alpha').click();
  await expect.poll(current).toBe('alpha');
  await tab('beta').locator('.close').click();
  await expect.poll(tabTexts).toEqual(['1alpha*', '＋']);
  const before = launched().length;
  await page.locator('#room-tabs .add').click();
  await expect.poll(current).toBe('beta');
  await expect.poll(() => launched().length).toBe(before + 1);
  const command = launched().at(-1)!.plan.args.at(-1)!;
  expect(command).toMatch(/ --model claude-opus-5-5-high \}/);
  expect(command).not.toContain(HANDOFF_PROMPT);
  expect(launched().at(-1)!.cwd).toBe(beta);
  expect((await state()).controller).toBe(AGY_OPUS);
});

test('M15 two folders of one name are two rooms: each tab adds the folder it is in, each keeps its own work, and both come back (優化第 4 點)', async () => {
  const twin = join(dataDir, 'other', 'alpha');
  mkdirSync(twin, { recursive: true });
  await open();
  expect(await tabTexts()).toEqual(['1alpha*', '＋']);

  // 「＋」 on the other alpha is a new room, not the alpha already open.
  pickNext(twin);
  await page.locator('#room-tabs .add').click();
  await expect.poll(current).toBe('alpha（other）');
  expect((await state()).rooms.map((r) => r.name)).toEqual(['alpha（data）', 'alpha（other）']);
  expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).toBe('Pixel Office: alpha（other）');
  await expect.poll(() => launched().at(-1)?.cwd).toBe(twin);
  // Its terminal's tab keeps the room's name, in the room's colour, which its tab here shows too (12/10 分頁).
  const rooms = (await state()).rooms;
  const colors = rooms.map((r) => r.color);
  expect(new Set(colors).size).toBe(2);
  const args = launched().at(-1)!.plan.args;
  const title = args.indexOf('--title');
  expect(args.slice(title, title + 5)).toEqual(['--title', 'alpha（other）', '--suppressApplicationTitle', '--tabColor', colors[1]]);
  const swatches = await page.locator('#room-tabs .tab .swatch').evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor));
  const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
  expect(swatches).toEqual(colors.map((c) => rgb(c!)));

  // Work in each folder goes to its own room; the same folder spelled in upper case is the same room.
  hook(preToolUse('Edit', { file_path: 'a.ts' }, 't-twin'), 's-twin', twin.toUpperCase());
  hook(preToolUse('Edit', { file_path: 'b.ts' }, 't-first'), 's-first', alpha);
  await expect.poll(async () => (await state()).rooms.map((r) => [r.name, r.sessions, r.busy])).toEqual([['alpha（data）', 1, 1], ['alpha（other）', 1, 1]]);
  await shot('06-two-alphas');
  await expectNoLeak();

  // Both are pinned by their folders, and come back as two rooms on the next start.
  expect(launcher().projects).toEqual([alpha, twin]);
  await app!.close();
  app = undefined;
  await open([]);
  expect((await state()).rooms.map((r) => r.name)).toEqual(['alpha（data）', 'alpha（other）']);
});

test('M15 back in a room, everyone is where they were: switching fast leaves each room its own places (12/11 第 5 點)', async () => {
  // Idle creatures doze or head for the pantry 1.5 s after the window is ready, and stay there until new work.
  env.PIXEL_OFFICE_IDLE_MS = '1500';
  env.PIXEL_OFFICE_IDLE_SEED = '1';
  await open();
  // Beta's Koru works; alpha has no work at all.
  hook(preToolUse('Edit', { file_path: 'b.ts', old_string: 'a', new_string: 'b' }, 'toolu_m15_places'), 's-beta', beta);
  await expect.poll(async () => (await state()).rooms.map((r) => r.name)).toEqual(['alpha', 'beta']);
  /** Each fixed creature's tile and what it does with nothing to do, in desk order. */
  const places = async () => (await state()).creatures.filter((c) => c.subagent === null).map((c) => `${c.id} ${c.tile.x},${c.tile.y} ${c.idle}`);
  const settled = async () => (await state()).creatures.every((c) => c.idle === 'dozing' || c.idle === 'at_pantry');
  await expect.poll(settled, { timeout: 20_000 }).toBe(true);
  const inAlpha = await places();
  expect(inAlpha.some((p) => p.endsWith('at_pantry'))).toBe(true);
  await shot('places-01-alpha');

  await page.keyboard.press('2');
  await expect.poll(async () => (await state()).currentRoom).toBe('beta');
  // A room shown for the first time: everyone at their seat.
  expect((await places()).every((p) => p.endsWith(' none'))).toBe(true);
  await page.keyboard.press('1');
  await expect.poll(async () => (await state()).currentRoom).toBe('alpha');
  expect(await places()).toEqual(inAlpha);
  await shot('places-02-alpha-again');

  // Beta settles too (its Koru keeps working at its desk), then both keep their own through a fast run of switches.
  await page.keyboard.press('2');
  await expect.poll(async () => (await state()).currentRoom).toBe('beta');
  await expect.poll(async () => (await state()).creatures.filter((c) => c.id !== 'opus').every((c) => c.idle === 'dozing' || c.idle === 'at_pantry'), { timeout: 20_000 }).toBe(true);
  const inBeta = await places();
  expect(inBeta).not.toEqual(inAlpha);
  await shot('places-03-beta');
  for (const key of ['1', '2', '1', '2', '1']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(120);
  }
  await expect.poll(async () => (await state()).currentRoom).toBe('alpha');
  expect(await places()).toEqual(inAlpha);
  await shot('places-04-alpha-after-fast');
  await page.keyboard.press('2');
  await expect.poll(async () => (await state()).currentRoom).toBe('beta');
  expect(await places()).toEqual(inBeta);
  await shot('places-05-beta-after-fast');
});

test('M15 back in a room, a visitor whose creature took new work while the player was away heads back at once (12/11 第 5 點 審查)', async () => {
  await open();
  hook(preToolUse('Edit', { file_path: 'a.ts' }, 'toolu_m15_back_1'), 's-alpha', alpha);
  hook(preToolUse('Edit', { file_path: 'b.ts' }, 'toolu_m15_back_2'), 's-beta', beta);
  await expect.poll(async () => (await state()).rooms.map((r) => r.name)).toEqual(['alpha', 'beta']);
  const koru = async () => (await state()).creatures.find((c) => c.id === 'opus')!;
  // Alpha's Koru finishes: once the Stop's wait is over it walks over to the player.
  hook(stop([], 's-alpha'), 's-alpha', alpha);
  await expect.poll(async () => (await koru()).visit, { timeout: 10_000 }).toBe('going');
  await page.keyboard.press('2');
  await expect.poll(current).toBe('beta');
  // The player answers in alpha's terminal meanwhile: new work.
  hook(preToolUse('Edit', { file_path: 'c.ts' }, 'toolu_m15_back_3'), 's-alpha', alpha);
  await expect.poll(async () => (await state()).rooms.find((r) => r.name === 'alpha')?.busy).toBe(1);
  // Long enough that the room's snapshot already has the new work when the player goes back: the visitor's creature
  // is working from the first frame there, so only what the scene saw before leaving tells it the work is new.
  await page.waitForTimeout(3_000);
  await page.keyboard.press('1');
  await expect.poll(current).toBe('alpha');
  await expect.poll(async () => (await koru()).visit, { timeout: 1_500 }).toMatch(/^(returning|seated)$/);
  // It never stops to talk on the way.
  for (let i = 0; i < 10; i++) {
    expect((await koru()).visit).not.toBe('talking');
    await page.waitForTimeout(200);
  }
  await expect.poll(async () => (await koru()).visit, { timeout: 10_000 }).toBe('seated');
  expect((await koru()).state).toBe('working');
  await shot('places-06-koru-back-to-work');
});
