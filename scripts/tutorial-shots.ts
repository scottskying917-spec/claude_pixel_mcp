/**
 * Takes the tutorial's pictures (12/10 第 7 點) from the real office, run isolated on the demo data the e2e tests and the
 * verify journeys use, and writes `assets/tutorial/*.png`, one per page at 480×300. Run it again whenever the office
 * changes: `npm run tutorial-shots` builds first, then runs this. It never reads the real ~/.claude, never runs a real
 * CLI or terminal, and refuses a picture while the page or its state shows a path of this run, the home folder, the
 * account name, or a room other than alpha and beta.
 *
 * That check reads the page's text and the office's state, not what Phaser draws on the canvas (desk labels, speech
 * bubbles): look at every picture before committing them (審查 F2).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { _electron, type ElectronApplication, type Page } from 'playwright';
import { preToolUse, stop, subagentStart } from '../fixtures/hook-payloads.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import { TUTORIAL_IMAGE, TUTORIAL_PAGE_IDS, tutorialImage, type TutorialPageId } from '../src/shared/tutorial.ts';
import type { OfficeStateDump, Tile } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'assets', 'tutorial');
const ZOOM = 3;
const WINDOW = { width: 960, height: 672 } as const;
/** The pictures together stay under this. */
const MAX_TOTAL_BYTES = 1024 * 1024;
const ROOMS = ['alpha', 'beta'];
const HOUR_MS = 3_600_000;
const office = parseOffice(OFFICE_ROWS);

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A tile's box on screen. */
const tileRect = ({ x, y }: Tile): Rect => ({ x: x * TILE_SIZE * ZOOM, y: y * TILE_SIZE * ZOOM, width: TILE_SIZE * ZOOM, height: TILE_SIZE * ZOOM });

const union = (rects: Rect[]): Rect => {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return { x, y, width: Math.max(...rects.map((r) => r.x + r.width)) - x, height: Math.max(...rects.map((r) => r.y + r.height)) - y };
};

/**
 * The smallest box of the pictures' shape, at least their size, around `rects` with a margin, inside the window: shown
 * pixel for pixel when it can be, else shrunk to fit.
 */
function around(rects: Rect[], margin = 16): Rect {
  const u = union(rects);
  const ratio = TUTORIAL_IMAGE.width / TUTORIAL_IMAGE.height;
  const width = Math.min(WINDOW.width, Math.max(TUTORIAL_IMAGE.width, u.width + 2 * margin, (u.height + 2 * margin) * ratio));
  const height = width / ratio;
  const clamp = (v: number, size: number, max: number) => Math.round(Math.min(Math.max(0, v), max - size));
  return { x: clamp(u.x + u.width / 2 - width / 2, width, WINDOW.width), y: clamp(u.y + u.height / 2 - height / 2, height, WINDOW.height), width: Math.round(width), height: Math.round(height) };
}

/** A box of the pictures' size with its top left at `x`, `y`: pixel for pixel. */
const at = (x: number, y: number): Rect => ({ x: Math.round(x), y: Math.round(y), ...TUTORIAL_IMAGE });

/** A box a third wider and taller than the pictures with its top left at `x`, `y`, kept in the window: shrunk to fit. */
function wideAt(x: number, y: number): Rect {
  const width = Math.round((TUTORIAL_IMAGE.width * 4) / 3);
  const height = Math.round((TUTORIAL_IMAGE.height * 4) / 3);
  return { x: Math.round(Math.min(Math.max(0, x), WINDOW.width - width)), y: Math.round(Math.min(Math.max(0, y), WINDOW.height - height)), width, height };
}

// ---- An isolated office on demo data -------------------------------------------------------

interface Run {
  tmp: string;
  data: string;
  alpha: string;
  beta: string;
  env: Record<string, string>;
}

/**
 * A copy of the demo data, the projects alpha and beta inside it, a fake terminal, and fake Claude Code and Codex CLIs
 * that are never run: the office asks their login only through a script that says Claude Code is logged in.
 */
function makeRun(): Run {
  const tmp = mkdtempSync(join(tmpdir(), 'pixel-office-tutorial-'));
  const data = join(tmp, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), data, { recursive: true });
  const [alpha, beta] = ROOMS.map((name) => join(data, name));
  const resetsAt = new Date(Date.now() + 2 * HOUR_MS).toISOString();
  for (const [dir, quota] of [
    [alpha, `- grok exhausted_at=${new Date().toISOString()} resets_at=${resetsAt}`],
    [beta, ''],
  ]) {
    mkdirSync(join(dir, '.ai'), { recursive: true });
    writeFileSync(join(dir, '.ai', 'STATE.md'), `# STATE\n\n## 額度\n${quota}\n`);
  }
  const bin = join(data, 'bin');
  mkdirSync(bin);
  for (const cli of ['claude.cmd', 'codex.cmd']) writeFileSync(join(bin, cli), '');
  const terminal = join(tmp, 'fake-terminal.cjs');
  writeFileSync(terminal, '// The office would start a terminal here: it starts nothing.\n');
  const status = join(tmp, 'fake-status.cjs');
  writeFileSync(
    status,
    `const command = process.argv[2];
if (command === 'claude') { process.stdout.write(JSON.stringify({ loggedIn: true })); process.exit(0); }
if (command === 'codex') { process.stdout.write('Not logged in'); process.exit(1); }
process.exit(2);
`,
  );
  const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !/^(PIXEL_OFFICE_|ELECTRON_RUN_AS_NODE$)/i.test(entry[0]));
  const env = {
    ...Object.fromEntries(inherited),
    PIXEL_OFFICE_DATA_DIR: data,
    PIXEL_OFFICE_TERMINAL: terminal,
    PIXEL_OFFICE_CLAUDE_CMD: 'echo tutorial-shots-no-claude',
    PIXEL_OFFICE_FAKE_EXE: join(tmp, 'Programs', 'Pixel Office', 'Pixel Office.exe'),
    PIXEL_OFFICE_PATH: bin,
    PIXEL_OFFICE_STATUS_CMD: status,
  };
  return { tmp, data, alpha, beta, env };
}

function emit(run: Run, args: string[], payload?: object): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env: run.env, encoding: 'utf8', input: payload === undefined ? '' : JSON.stringify(payload) });
  if (r.status !== 0) throw new Error(`emit ${args.join(' ')} exited ${r.status}: ${r.stderr.trim()}`);
}

/** A hook payload from session `session` working in `cwd`, as Claude Code sends it. */
const hook = (run: Run, payload: object, session: string, cwd: string) => emit(run, ['hook'], { ...payload, session_id: session, cwd });

// ---- Driving it ----------------------------------------------------------------------------

const state = (page: Page): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());

async function until<T>(page: Page, what: string, read: () => Promise<T>, ok: (value: T) => boolean, timeoutMs = 20_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    // Only the shape of what was read: a state can hold this run's paths, which the report must not print (審查 F2).
    if (Date.now() > end) throw new Error(`${what} did not happen within ${timeoutMs} ms (read: ${shapeOf(value)})`);
    await page.waitForTimeout(100);
  }
}

/** `value`'s type, and an object's keys: never its text. */
const shapeOf = (value: unknown): string =>
  value !== null && typeof value === 'object' ? `{${Object.keys(value).join(', ')}}` : value === null ? 'null' : typeof value;

const anyWindow = (s: OfficeStateDump) => Boolean(s.modelMenu?.open || s.logView || s.subagentList || s.cabinet || s.workflowBoard || s.setup || s.accounts || s.tutorial);

/** Escape until no window is open, so the next click walks. */
async function closeWindows(page: Page): Promise<void> {
  for (let i = 0; i < 4 && anyWindow(await state(page)); i++) await page.keyboard.press('Escape');
  await until(page, 'every window closed', () => state(page), (s) => !anyWindow(s));
}

const clickTile = (page: Page, tile: Tile) => page.mouse.click((tile.x + 0.5) * TILE_SIZE * ZOOM, (tile.y + 0.5) * TILE_SIZE * ZOOM);

async function box(page: Page, selector: string): Promise<Rect> {
  const b = await page.locator(selector).boundingBox();
  if (b === null) throw new Error(`${selector} is not on screen`);
  return b;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What may never show in a picture, in any case: this run's folders and the home folder in every slash style, and the
 * account name as a word of its own (`waiting_user` is no hit for an account named user).
 */
function forbidden(run: Run): RegExp[] {
  const paths = [run.tmp, basename(run.tmp), homedir()].flatMap((p) => [p, p.replaceAll('\\', '/'), p.replaceAll('\\', '\\\\')]);
  const login = userInfo().username;
  return [...[...new Set(paths)].map((p) => new RegExp(escape(p), 'i')), ...(login.length >= 2 ? [new RegExp(`(?<![\\w-])${escape(login)}(?![\\w-])`, 'i')] : [])];
}

/** Refuses a picture while the page's visible text or its state shows a forbidden word, or a room not of the demo. */
async function checkPrivacy(page: Page, run: Run, id: TutorialPageId): Promise<void> {
  const text = await page.evaluate(() => document.body.innerText);
  const dump = JSON.stringify(await state(page));
  const found = forbidden(run).filter((pattern) => pattern.test(text) || pattern.test(dump)).length;
  const rooms = (await state(page)).rooms.filter((r) => r.name === null || !ROOMS.includes(r.name)).length;
  // Counted, never named: the report must not print what it guards.
  if (found > 0 || rooms > 0) throw new Error(`picture ${id} would show what is not demo data: ${found} path or account word(s), ${rooms} other room(s)`);
}

/** The picture of `clip`, 480×300: as it is when it is that size, else shrunk in the page's own canvas. */
async function picture(page: Page, clip: Rect): Promise<Buffer> {
  const shot = await page.screenshot({ clip });
  if (clip.width === TUTORIAL_IMAGE.width && clip.height === TUTORIAL_IMAGE.height) return shot;
  const png = await page.evaluate(
    async ({ bytes, width, height }) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, width, height);
      return [...new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())];
    },
    { bytes: [...shot], ...TUTORIAL_IMAGE },
  );
  return Buffer.from(png);
}

async function take(page: Page, run: Run, id: TutorialPageId, clip: Rect, pictures: Map<TutorialPageId, Buffer>): Promise<void> {
  await checkPrivacy(page, run, id);
  pictures.set(id, await picture(page, clip));
  console.log(`took ${id} from ${clip.width}×${clip.height} at ${clip.x},${clip.y}`);
}

/** Every page's scene, set up on the demo data in an order that builds on the last, and its picture. */
async function takeAll(page: Page, run: Run): Promise<Map<TutorialPageId, Buffer>> {
  const pictures = new Map<TutorialPageId, Buffer>();
  const { alpha, beta } = run;
  const creature = async (id: string) => (await state(page)).creatures.find((c) => c.instanceId === id || c.id === id);

  // Work under way in alpha: Opus hands a review to Neon through agy, and a subagent sits down on a guest seat.
  emit(run, ['quota', '--model', 'opus', '--remaining', '62']);
  emit(run, ['quota', '--model', 'neon', '--remaining', '8']);
  hook(run, preToolUse('Bash', { command: 'agy -p "review the diff" --model gemini-4-neon-high', description: '審查這次的修改' }, 'toolu_tutorial_agy'), 's-alpha', alpha);
  hook(run, subagentStart('agent-tutorial', 'Explore'), 's-alpha', alpha);
  await until(page, 'Neon at work, the subagent seated, Grok out and Neon low', () => state(page), (s) => {
    const by = (id: string) => s.creatures.find((c) => c.instanceId === id || c.id === id);
    return by('neon')?.state === 'working' && by('subagent:agent-tutorial')?.visit === 'seated' && by('grok')?.quotaColor === 'red' && by('neon')?.quotaColor === 'yellow';
  });
  await take(page, run, 'welcome', around([{ x: 0, y: 0, ...WINDOW }]), pictures);
  await take(page, run, 'quota', around([tileRect(office.seats.neon), tileRect({ x: office.seats.grok.x, y: office.seats.grok.y + 1 })], 24), pictures);

  // The card: a click on Neon's desk walks the player in front of it.
  await clickTile(page, { x: office.seats.neon.x, y: office.seats.neon.y + 1 });
  await until(page, "Neon's card", () => state(page), (s) => s.popup?.id === 'neon' && !s.player.moving);
  await take(page, run, 'status', around([await box(page, '#inspect-popup'), tileRect(office.seats.neon), tileRect((await state(page)).player.tile)]), pictures);

  // Walking: a click on the terminal, caught on the way, a few steps short; the menu it opens there is the next picture.
  const toTerminal = (t: Tile) => Math.abs(t.x - office.terminal.x) + Math.abs(t.y - office.terminal.y);
  await clickTile(page, office.terminal);
  await until(page, 'the player a few steps from the terminal', () => state(page), (s) => s.player.moving && toTerminal(s.player.tile) <= 3, 15_000);
  await take(page, run, 'walking', around([tileRect((await state(page)).player.tile), tileRect(office.terminal)], 48), pictures);
  await until(page, 'the model step, listed', () => state(page), (s) => s.modelMenu?.step === 'model' && s.modelMenu.selectedController !== null && s.modelMenu.detect === 'done', 20_000);
  await take(page, run, 'switch', around([await box(page, '#model-switch-menu')]), pictures);
  await closeWindows(page);

  // The tabs: someone in beta is done, so beta's tab shows 「!」.
  hook(run, stop([], 's-beta'), 's-beta', beta);
  await until(page, "beta's tab with 「!」", () => page.evaluate(() => document.querySelector('#room-tabs .tab:not(.current) .mark')?.textContent ?? null), (mark) => mark === '!');
  const tabs = await box(page, '#room-tabs');
  await take(page, run, 'rooms', at(WINDOW.width / 2 - TUTORIAL_IMAGE.width / 2, Math.max(0, tabs.y - 8)), pictures);

  // AI 找你: Opus in alpha is done, walks over and says so; the banner shows, and so does its card, which it faces.
  hook(run, stop([], 's-alpha'), 's-alpha', alpha);
  await until(page, 'Opus talking to the player', async () => creature('opus'), (c) => c?.visit === 'talking', 20_000);
  await until(page, "Opus's banner", () => state(page), (s) => s.banner?.model === 'opus' && s.banner.offersRoom === null);
  const opus = (await creature('opus'))!;
  const card = (await page.locator('#inspect-popup').isVisible()) ? [await box(page, '#inspect-popup')] : [];
  await take(page, run, 'find-me', around([tileRect((await state(page)).player.tile), tileRect(opus.tile), await box(page, '#find-me-banner'), ...card]), pictures);
  await until(page, 'Opus back at its desk', async () => creature('opus'), (c) => c?.visit === 'seated', 20_000);

  // The workflow board, from a click on the whiteboard: its top left at three quarters, wide enough that a row's
  // columns show whole (審查 F6), its text still readable.
  await clickTile(page, office.board[0]);
  await until(page, 'the workflow board', () => state(page), (s) => s.workflowBoard !== null && s.workflowBoard.row !== null, 20_000);
  const board = await box(page, '#workflow-board');
  await take(page, run, 'board', wideAt(board.x - 8, board.y - 8), pictures);
  await closeWindows(page);

  // The control panel opens the accounts window: its top left at three quarters, as the board's.
  await clickTile(page, office.console);
  await until(page, 'the accounts listed', () => state(page), (s) => s.accounts?.step === 'list', 20_000);
  const accounts = await box(page, '#accounts-window');
  await take(page, run, 'console', wideAt(accounts.x - 8, accounts.y - 8), pictures);
  await closeWindows(page);
  return pictures;
}

/** Writes every page's picture, removes any other picture there, and fails past the size budget. */
function writePictures(pictures: Map<TutorialPageId, Buffer>): void {
  const missing = TUTORIAL_PAGE_IDS.filter((id) => !pictures.has(id));
  if (missing.length > 0) throw new Error(`no picture for ${missing.join(', ')}`);
  mkdirSync(OUT, { recursive: true });
  const names = new Set(TUTORIAL_PAGE_IDS.map((id) => basename(tutorialImage(id))));
  for (const name of readdirSync(OUT)) if (!names.has(name)) rmSync(join(OUT, name));
  let total = 0;
  for (const id of TUTORIAL_PAGE_IDS) {
    const file = join(ROOT, 'assets', tutorialImage(id));
    writeFileSync(file, pictures.get(id)!);
    const size = statSync(file).size;
    total += size;
    console.log(`${tutorialImage(id)}  ${(size / 1024).toFixed(1)} KB`);
  }
  console.log(`total ${(total / 1024).toFixed(1)} KB`);
  if (total > MAX_TOTAL_BYTES) throw new Error(`the pictures take ${total} bytes, over ${MAX_TOTAL_BYTES}`);
}

async function main(): Promise<void> {
  const run = makeRun();
  let app: ElectronApplication | undefined;
  try {
    app = await _electron.launch({ args: ['.', '--project', run.alpha], cwd: ROOT, env: run.env, timeout: 60_000 });
    await app.evaluate(({ Notification }) => {
      Notification.prototype.show = () => undefined;
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0, undefined, { timeout: 30_000 });
    if (!(await page.evaluate(() => window.pixelApi.isolated))) throw new Error('the office is not isolated');
    const size = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
    if (size[0] !== WINDOW.width || size[1] !== WINDOW.height) throw new Error(`the window is ${size.join('×')}, not ${WINDOW.width}×${WINDOW.height}`);
    writePictures(await takeAll(page, run));
  } finally {
    // An office that does not close in 10 s is killed, so no Electron is left holding the run's files (審查 F1).
    const closed = await Promise.race([app?.close().then(() => true, () => false) ?? Promise.resolve(true), new Promise<boolean>((done) => setTimeout(() => done(false), 10_000))]);
    if (!closed) app?.process().kill();
    try {
      rmSync(run.tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Never in place of the run's own error; the folder is in the system's temp dir.
      console.warn('the run\'s temp folder could not be removed');
    }
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
