/// <reference path="../../../../src/renderer/global.d.ts" />
/**
 * Drives the real Pixel Office in a throwaway data dir and keeps the evidence under test-results/verify/.
 * Every run gets a fresh copy of fixtures/demo-data, a fake terminal, and its own Electron profile;
 * it never reads ~/.claude, never runs `claude`, and never opens a terminal. Usage: see USAGE or SKILL.md.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { _electron, type ElectronApplication, type Page } from 'playwright';
import { OFFICE_ROWS, parseOffice, tileAt } from '../../../../src/shared/office.ts';
import type { OfficeStateDump, Tile } from '../../../../src/shared/types.ts';

const SKILL = 'node .claude/skills/verify-pixel-office/scripts/drive.ts';
const USAGE = `usage:
  ${SKILL} app (--journey player-move | --do "<action> ...") [setup] [-- <app args>]
  ${SKILL} cli [setup] [--expect-code N] -- <app args>
  ${SKILL} cleanup
setup:   --name <label>  --mkdir <name>  --set <file>=<text>  --emit "<emit.ts args>"  --missing-data-dir
actions: press:<Key>  hold:<Key>:<ms>  wait:<ms>  state[:label]  shot[:label]  focus:other  focus:office
App args may use {tmp} (this run's scratch dir) and {evidence} (its evidence dir).`;

const ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const ELECTRON = createRequire(import.meta.url)('electron') as string;
const EVIDENCE_ROOT = join(ROOT, 'test-results', 'verify');
const SCRATCH_PREFIX = 'pixel-office-verify-';
const OFFICE_TITLE = 'Pixel Office';
const OTHER_TITLE = 'verify-other';

class UsageError extends Error {}
const usage = (message: string): never => {
  throw new UsageError(message);
};

// ---- Data shapes -------------------------------------------------------------------------------

type Player = OfficeStateDump['player'];
interface Sample { t: number; tile: Tile; moving: boolean; frame: number }
interface Walking { samples: number; movingSamples: number; frames: number[] }
interface Check { name: string; ok: boolean; detail: string }

type Action =
  | { kind: 'press'; key: string }
  | { kind: 'hold'; key: string; ms: number }
  | { kind: 'wait'; ms: number }
  | { kind: 'state'; label: string }
  | { kind: 'shot'; label: string }
  | { kind: 'focus'; target: 'other' | 'office' };

interface StepRecord { step: number; action: string; before: Player; after: Player; walking: Walking; file?: string }

/** What run.json records, so `cleanup` can finish a run whose driver died. */
interface RunRecord {
  mode: string;
  args: string[];
  driverPid: number;
  scratch: string;
  appPid?: number;
  setup?: string[];
  startedAt: string;
  cleanup?: { appRunning: boolean; scratchRemoved: boolean; at: string };
}

interface Scratch { tmp: string; dataDir: string; terminalRecord: string; env: Record<string, string> }
interface Session { app: ElectronApplication; page: Page; evidence: string; step: number; checks: Check[] }

// ---- Isolation ---------------------------------------------------------------------------------

/** Windows paths compare without regard to case (Git Bash and Electron may spell the drive or user dir differently). */
const fold = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
const inside = (parent: string, child: string) => fold(child).startsWith(fold(parent) + sep);
/** Names that become file or folder names in the evidence dir. */
const SAFE_NAME = /^[\w.-]+$/;

/** A fresh data dir, a fake terminal that records what `--launch` would start, and an env with no inherited app seams. */
function makeScratch(missingDataDir: boolean): Scratch {
  const tmp = mkdtempSync(join(tmpdir(), SCRATCH_PREFIX));
  const data = join(tmp, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), data, { recursive: true });
  const fake = join(tmp, 'fake-terminal.cjs');
  const terminalRecord = join(tmp, 'terminal.json');
  writeFileSync(fake, `require('fs').writeFileSync(${JSON.stringify(terminalRecord)}, JSON.stringify({ plan: JSON.parse(process.argv[2]), cwd: process.cwd() }, null, 2));\n`);
  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !/^(PIXEL_OFFICE_|ELECTRON_RUN_AS_NODE$)/i.test(entry[0]),
  );
  const dataDir = missingDataDir ? join(tmp, 'missing') : data;
  // The fake terminal is always set, so even a stray --launch can never open a real terminal or run claude.
  const env = { ...Object.fromEntries(inherited), PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake, PIXEL_OFFICE_CLAUDE_CMD: 'echo verify-run-no-claude' };
  return { tmp, dataDir, terminalRecord, env };
}

function applySetup(s: Scratch, opts: { mkdir?: string[]; set?: string[]; emit?: string[] }): string[] {
  const done: string[] = [];
  for (const name of opts.mkdir ?? []) {
    const dir = resolve(s.tmp, name);
    if (!inside(s.tmp, dir)) usage(`--mkdir must stay inside the scratch dir: ${name}`);
    mkdirSync(dir, { recursive: true });
    done.push(`mkdir {tmp}/${name}`);
  }
  for (const pair of opts.set ?? []) {
    const at = pair.indexOf('=');
    const file = resolve(s.dataDir, pair.slice(0, at));
    if (at < 1 || !inside(s.dataDir, file)) usage(`--set needs <file inside the data dir>=<text>: ${pair}`);
    writeFileSync(file, pair.slice(at + 1));
    done.push(`set ${pair.slice(0, at)}`);
  }
  for (const line of opts.emit ?? []) {
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...line.trim().split(/\s+/)], { env: s.env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`emit ${line} exited ${r.status}: ${r.stderr.trim()}`);
    done.push(`emit ${line}`);
  }
  return done;
}

/** Refuses a build older than src/, which would prove the old app. */
function checkBuild(): void {
  const outputs = ['dist/index.html', 'dist-electron/main/index.js', 'dist-electron/preload/index.cjs'];
  const missing = outputs.find((p) => !existsSync(join(ROOT, p)));
  if (missing) usage(`no build (${missing} is missing): run npm run build`);
  const built = Math.min(...outputs.map((p) => statSync(join(ROOT, p)).mtimeMs));
  const sources = readdirSync(join(ROOT, 'src'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('.test.ts'));
  const stale = sources.find((e) => statSync(join(e.parentPath, e.name)).mtimeMs > built);
  if (stale) usage(`the build is older than src/ (${relative(ROOT, join(stale.parentPath, stale.name))}): run npm run build`);
}

/** Runs the app once and waits for it to exit, the way a terminal would. */
const runOnce = (args: string[], env: Record<string, string>) => spawnSync(ELECTRON, ['.', ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });

// ---- Process bookkeeping -----------------------------------------------------------------------

const alive = (pid: number | undefined) => {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The image name of `pid`, so a recorded PID that the OS reused for another program is never killed. */
const imageOf = (pid: number) => spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout.split(',')[0]?.replaceAll('"', '').trim().toLowerCase();

/** Ends the app this run started, by PID, with its child processes. */
function killTree(pid: number, image: string): void {
  if (alive(pid) && imageOf(pid) === image) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8' });
}

const readRun = (evidence: string) => JSON.parse(readFileSync(join(evidence, 'run.json'), 'utf8')) as RunRecord;
const writeRun = (evidence: string, run: RunRecord) => writeFileSync(join(evidence, 'run.json'), `${JSON.stringify(run, null, 2)}\n`);

/** Copies side effects out of the scratch dir, ends the app, deletes the scratch dir. Evidence stays. Call it through `once` in main. */
async function teardown(evidence: string, s: Scratch, app: ElectronApplication | undefined): Promise<void> {
  const run = readRun(evidence);
  if (run.cleanup) return;
  const keep = [
    [s.terminalRecord, 'terminal.json'],
    [join(s.dataDir, 'electron-user-data', 'launcher.json'), 'launcher.json'],
  ];
  for (const [from, to] of keep) if (existsSync(from)) copyFileSync(from, join(evidence, to));
  if (app) await Promise.race([app.close().catch(() => undefined), new Promise((done) => setTimeout(done, 10_000))]);
  if (run.appPid !== undefined) killTree(run.appPid, 'electron.exe');
  removeScratch(s.tmp);
  writeRun(evidence, { ...run, cleanup: { appRunning: alive(run.appPid), scratchRemoved: !existsSync(s.tmp), at: new Date().toISOString() } });
}

/** A locked file (Windows EBUSY/EPERM) must not abort teardown: run.json then records the scratch dir as still there. */
function removeScratch(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.log(`warning: could not remove ${dir}: ${(error as Error).message}`);
  }
}

/** Finishes every recorded run whose driver is gone and that never cleaned up. Never touches evidence. */
function cleanupStale(): void {
  const dirs = existsSync(EVIDENCE_ROOT) ? readdirSync(EVIDENCE_ROOT).map((d) => join(EVIDENCE_ROOT, d)) : [];
  let finished = 0;
  for (const evidence of dirs.filter((d) => existsSync(join(d, 'run.json')))) {
    // A driver killed mid-write can leave a torn run.json: report it and go on to the other runs.
    try {
      const run = readRun(evidence);
      if (run.cleanup) continue;
      if (alive(run.driverPid) && imageOf(run.driverPid) === 'node.exe') {
        console.log(`skip ${relative(ROOT, evidence)}: its driver (pid ${run.driverPid}) is still running`);
        continue;
      }
      if (run.appPid !== undefined) killTree(run.appPid, 'electron.exe');
      if (basename(run.scratch).startsWith(SCRATCH_PREFIX) && inside(tmpdir(), run.scratch)) removeScratch(run.scratch);
      writeRun(evidence, { ...run, cleanup: { appRunning: alive(run.appPid), scratchRemoved: !existsSync(run.scratch), at: new Date().toISOString() } });
      console.log(`cleaned ${relative(ROOT, evidence)}: app ${alive(run.appPid) ? 'STILL RUNNING' : 'gone'}, scratch ${existsSync(run.scratch) ? 'STILL THERE' : 'removed'}`);
      finished++;
    } catch (error) {
      console.log(`warning: skipped ${relative(ROOT, evidence)}: ${(error as Error).message}`);
    }
  }
  console.log(`${finished} run(s) cleaned up; evidence kept under ${relative(ROOT, EVIDENCE_ROOT)}`);
}

// ---- Driving the window ------------------------------------------------------------------------

const readState = (s: Session): Promise<OfficeStateDump> => s.page.evaluate(() => window.__pixelOffice.state());
const sameTile = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const show = (value: unknown) => JSON.stringify(value);

/** Samples the player every animation frame while `act` runs: at least `minMs`, then until it stands still. */
async function sampleWhile(s: Session, act: () => Promise<void>, minMs: number): Promise<Sample[]> {
  const sampling = s.page.evaluate(
    (min) =>
      new Promise<Sample[]>((done) => {
        const samples: Sample[] = [];
        const start = performance.now();
        const tick = () => {
          const { tile, moving, frame } = window.__pixelOffice.state().player;
          const t = performance.now() - start;
          samples.push({ t: Math.round(t), tile, moving, frame });
          if ((t >= min && !moving) || t > min + 2000) done(samples);
          else requestAnimationFrame(tick);
        };
        tick();
      }),
    minMs,
  );
  await act();
  return sampling;
}

const summarize = (samples: Sample[]): Walking => {
  const moving = samples.filter((p) => p.moving);
  return { samples: samples.length, movingSamples: moving.length, frames: [...new Set(moving.map((p) => p.frame))].sort() };
};

async function focus(s: Session, target: 'other' | 'office'): Promise<void> {
  await s.app.evaluate(
    ({ BrowserWindow }, [target, office, other]) => {
      const windows = BrowserWindow.getAllWindows();
      const win = target === 'office' ? windows.find((w) => w.getTitle().startsWith(office)) : (windows.find((w) => w.getTitle() === other) ?? new BrowserWindow({ width: 200, height: 200, title: other }));
      win?.show();
      win?.focus();
    },
    [target, OFFICE_TITLE, OTHER_TITLE] as const,
  );
  await s.page.waitForFunction((want) => window.pixelApi.isWindowFocused() === want, target === 'office', { timeout: 5_000 });
}

function parseAction(token: string): Action {
  const [kind, a, b] = token.split(':');
  const ms = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : usage(`${token}: needs a time in ms`));
  if (kind === 'press' && a) return { kind, key: a };
  if (kind === 'hold' && a) return { kind, key: a, ms: ms(b) };
  if (kind === 'wait') return { kind, ms: ms(a) };
  if (kind === 'state' || kind === 'shot') {
    const label = a || kind;
    return SAFE_NAME.test(label) ? { kind, label } : usage(`${token}: a label may hold only letters, digits, '.', '_' and '-'`);
  }
  if (kind === 'focus' && (a === 'other' || a === 'office')) return { kind, target: a };
  return usage(`unknown action: ${token}`);
}

const describe = (a: Action) => [a.kind, 'key' in a ? a.key : '', 'ms' in a ? a.ms : '', 'label' in a ? a.label : '', 'target' in a ? a.target : ''].filter((x) => x !== '').join(':');

/** Does one action the way a user would, then records the player before and after in steps.jsonl. */
async function perform(s: Session, action: Action): Promise<{ after: OfficeStateDump; record: StepRecord }> {
  const step = ++s.step;
  const before = (await readState(s)).player;
  let samples: Sample[] = [];
  let file: string | undefined;
  if (action.kind === 'press') samples = await sampleWhile(s, () => s.page.keyboard.press(action.key), 300);
  if (action.kind === 'hold') {
    samples = await sampleWhile(s, async () => {
      await s.page.keyboard.down(action.key);
      await s.page.waitForTimeout(action.ms);
      await s.page.keyboard.up(action.key);
    }, action.ms + 50);
  }
  if (action.kind === 'wait') await s.page.waitForTimeout(action.ms);
  if (action.kind === 'focus') await focus(s, action.target);
  if (action.kind === 'shot') {
    file = `${String(step).padStart(2, '0')}-${action.label}.png`;
    await s.page.screenshot({ path: join(s.evidence, file) });
  }
  await s.page.waitForFunction(() => !window.__pixelOffice.state().player.moving, undefined, { timeout: 3_000 });
  const after = await readState(s);
  if (action.kind === 'state') {
    file = `${String(step).padStart(2, '0')}-${action.label}.state.json`;
    writeFileSync(join(s.evidence, file), `${JSON.stringify(after, null, 2)}\n`);
  }
  const record: StepRecord = { step, action: describe(action), before, after: after.player, walking: summarize(samples), ...(file && { file }) };
  appendFileSync(join(s.evidence, 'steps.jsonl'), `${JSON.stringify(record)}\n`);
  return { after, record };
}

function check(s: Session, name: string, ok: boolean, detail: unknown): void {
  s.checks.push({ name, ok, detail: show(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

// ---- Journeys ----------------------------------------------------------------------------------

/** Walls, desks, creatures, one tap, a held key, and the focus guard, all from the keyboard. */
async function playerMove(s: Session): Promise<void> {
  const office = parseOffice(OFFICE_ROWS);
  const kindAt = (t: Tile) => tileAt(office, t)?.kind;
  const press = (key: string) => perform(s, { kind: 'press', key });
  const shot = (label: string) => perform(s, { kind: 'shot', label });
  const tile = async () => (await readState(s)).player.tile;
  const walkTo = async (key: string, axis: 'x' | 'y', goal: number) => {
    for (let t = await tile(); t[axis] !== goal; ) {
      const from = t[axis];
      t = (await press(key)).after.player.tile;
      if (t[axis] === from) {
        // Tell a stolen OS focus (another window came to the front, so the focus guard rightly ate the key) from an app bug.
        const focus = { app: await s.page.evaluate(() => window.pixelApi.isWindowFocused()), os: await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isFocused())) };
        throw new Error(`${key} made no progress at ${axis}=${from}; window focus ${show(focus)}${focus.os.includes(true) ? '' : ' (another window has the OS focus: rerun on a quiet desktop)'}`);
      }
    }
  };

  const start = (await perform(s, { kind: 'state', label: 'before' })).after;
  await shot('spawn');
  check(s, 'the player starts on the spawn tile, facing down, standing', show(start.player) === show({ tile: office.spawn, facing: 'down', moving: false, frame: 0 }), start.player);
  check(s, 'five creatures sit on their seats', start.creatures.length === 5 && start.creatures.every((c) => sameTile(c.tile, office.seats[c.id])), start.creatures);

  const up = await press('ArrowUp');
  const oneUp = { x: start.player.tile.x, y: start.player.tile.y - 1 };
  check(s, 'a tap walks one tile, animates, then stands', sameTile(up.after.player.tile, oneUp) && up.after.player.facing === 'up' && up.record.walking.frames.length > 1 && up.after.player.frame === 0, up.record);

  let last = up;
  for (let i = 0; i < 25; i++) {
    const x = last.after.player.tile.x;
    last = await press('ArrowLeft');
    if (last.after.player.tile.x === x) break;
  }
  const atWall = last.after.player.tile;
  check(s, 'walking left stops at the wall', kindAt({ x: atWall.x - 1, y: atWall.y }) === 'wall' && last.after.player.facing === 'left' && last.record.walking.movingSamples === 0, last.record);
  await shot('wall');

  const desk = { x: office.seats.opus.x, y: office.seats.opus.y + 1 };
  await walkTo('ArrowRight', 'x', desk.x);
  await walkTo('ArrowUp', 'y', desk.y + 1);
  const bump = await press('ArrowUp');
  check(s, 'a desk blocks the way', kindAt(desk) === 'desk' && sameTile(bump.after.player.tile, { x: desk.x, y: desk.y + 1 }) && bump.record.walking.movingSamples === 0, bump.record);
  await shot('desk');

  const neon = start.creatures.find((c) => c.id === 'neon')!;
  await walkTo('ArrowRight', 'x', neon.tile.x + 1);
  await walkTo('ArrowUp', 'y', neon.tile.y);
  const blocked = await press('ArrowLeft');
  check(s, 'a creature blocks its seat, which is walkable when empty', kindAt(neon.tile) === 'seat' && sameTile(blocked.after.player.tile, { x: neon.tile.x + 1, y: neon.tile.y }) && blocked.after.player.facing === 'left' && blocked.record.walking.movingSamples === 0, blocked.record);
  await shot('creature');

  // One step only reaches walk frames 1 and 0; frame 2 shows only when steps chain while the key stays down.
  const held = await perform(s, { kind: 'hold', key: 'ArrowDown', ms: 1000 });
  const walked = held.after.player.tile.y - held.record.before.tile.y;
  check(s, 'holding a key keeps walking through the whole walk cycle, then stops on release', walked >= 3 && [1, 2].every((f) => held.record.walking.frames.includes(f)) && !held.after.player.moving && held.after.player.frame === 0, { walked, ...held.record });
  await shot('held');

  const t0 = await tile();
  for (const combo of ['Control+ArrowDown', 'Alt+ArrowDown']) await press(combo);
  check(s, 'Ctrl or Alt + arrow never walks', sameTile(await tile(), t0), await tile());

  await perform(s, { kind: 'focus', target: 'other' });
  const t1 = await tile();
  await press('ArrowUp');
  await press('ArrowLeft');
  check(s, 'arrow keys do nothing while another window has focus', sameTile(await tile(), t1), await tile());
  await perform(s, { kind: 'focus', target: 'office' });
  const back = await press('ArrowUp');
  check(s, 'the same key walks again once the office has focus', sameTile(back.after.player.tile, { x: t1.x, y: t1.y - 1 }), back.record);

  await perform(s, { kind: 'state', label: 'after' });
  await shot('after');
}

const JOURNEYS: Record<string, (s: Session) => Promise<void>> = { 'player-move': playerMove };

// ---- Main --------------------------------------------------------------------------------------

async function main(): Promise<number> {
  const parsed = (() => {
    try {
      return parseArgs({
        allowPositionals: true,
        options: {
          journey: { type: 'string' },
          do: { type: 'string' },
          name: { type: 'string' },
          mkdir: { type: 'string', multiple: true },
          set: { type: 'string', multiple: true },
          emit: { type: 'string', multiple: true },
          'missing-data-dir': { type: 'boolean' },
          'expect-code': { type: 'string' },
        },
      });
    } catch (error) {
      return usage((error as Error).message);
    }
  })();
  const { values: opts, positionals } = parsed;
  const [mode, ...rawArgs] = positionals;
  if (opts['expect-code'] !== undefined && !/^\d+$/.test(opts['expect-code'])) usage(`--expect-code needs a number: ${opts['expect-code']}`);
  if (opts.name !== undefined && !SAFE_NAME.test(opts.name)) usage(`--name may hold only letters, digits, '.', '_' and '-': ${opts.name}`);
  if (mode === 'cleanup') return (cleanupStale(), 0);
  if (mode !== 'app' && mode !== 'cli') return usage('the first argument is app, cli or cleanup');
  if (rawArgs.includes('--launch') && !rawArgs.includes('--project')) usage('--launch without --project opens a folder dialog that blocks the run: pass --project');
  const journey = opts.journey === undefined ? undefined : (JOURNEYS[opts.journey] ?? usage(`unknown journey: ${opts.journey} (have: ${Object.keys(JOURNEYS).join(', ')})`));
  const actions = opts.do?.trim().split(/\s+/).map(parseAction);
  if (mode === 'app' && !journey === !actions) usage('app needs exactly one of --journey or --do');
  if (mode === 'app' && rawArgs.some((a) => a === '--doctor' || a === '--dump-state')) usage('--doctor and --dump-state exit on their own: use cli');
  if (mode === 'cli' && rawArgs.length === 0) usage('cli needs app args after --');
  checkBuild();

  // Milliseconds and the driver's PID keep two runs started in the same second from sharing one evidence dir.
  const stamp = new Date().toISOString().replace(/[-:]/g, '');
  const evidence = join(EVIDENCE_ROOT, `${stamp}-${process.pid}-${opts.name ?? opts.journey ?? mode}`);
  mkdirSync(evidence, { recursive: true });
  const scratch = makeScratch(opts['missing-data-dir'] ?? false);
  const run: RunRecord = { mode, args: process.argv.slice(2), driverPid: process.pid, scratch: scratch.tmp, startedAt: new Date().toISOString() };
  writeRun(evidence, run);
  let app: ElectronApplication | undefined;
  // One teardown per run: a signal during `finally` joins the teardown already under way instead of starting a second.
  let tearingDown: Promise<void> | undefined;
  const once = () => (tearingDown ??= teardown(evidence, scratch, app));
  const interrupted = () => void once().finally(() => process.exit(130));
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  console.log(`evidence: ${relative(ROOT, evidence)}`);

  try {
    const setup = applySetup(scratch, opts);
    const appArgs = rawArgs.map((a) => a.replaceAll('{tmp}', scratch.tmp).replaceAll('{evidence}', evidence));
    writeRun(evidence, { ...run, setup });

    if (mode === 'cli') {
      const r = runOnce(appArgs, scratch.env);
      writeFileSync(join(evidence, 'cli.json'), `${JSON.stringify({ args: rawArgs, code: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr }, null, 2)}\n`);
      console.log(`exit code: ${r.status}${r.signal ? ` (signal ${r.signal})` : ''}\n--- stdout\n${r.stdout.trimEnd()}\n--- stderr\n${r.stderr.trimEnd()}`);
      const want = opts['expect-code'];
      return want === undefined || Number(want) === r.status ? 0 : (console.log(`FAIL  expected exit code ${want}`), 1);
    }

    // Doctor first: an instance whose data sources do not read cleanly is not worth driving.
    if (!opts['missing-data-dir']) {
      const doctor = runOnce(['--doctor', '--out', join(evidence, 'doctor.txt')], scratch.env);
      const text = existsSync(join(evidence, 'doctor.txt')) ? readFileSync(join(evidence, 'doctor.txt'), 'utf8') : '';
      if (doctor.status !== 0 || !text.includes('mode: isolated')) throw new Error(`doctor failed (exit ${doctor.status}): ${doctor.stderr.trim()}`);
      console.log(`doctor: ${text.trim().split('\n').at(-1)}`);
    }

    app = await _electron.launch({ args: ['.', ...appArgs], cwd: ROOT, env: scratch.env, timeout: 60_000 });
    writeRun(evidence, { ...readRun(evidence), appPid: app.process().pid });
    const page = await app.firstWindow();
    await page.waitForFunction(() => window.__pixelOffice !== undefined, undefined, { timeout: 30_000 }); // the ready signal
    const instance = await app.evaluate(({ app: electronApp, BrowserWindow }) => ({
      userData: electronApp.getPath('userData'),
      electron: process.versions.electron,
      windows: BrowserWindow.getAllWindows().map((w) => ({ title: w.getTitle(), visible: w.isVisible(), focused: w.isFocused(), content: w.getContentSize() })),
    }));
    writeFileSync(join(evidence, 'instance.json'), `${JSON.stringify({ pid: app.process().pid, ...instance }, null, 2)}\n`);
    if (!inside(scratch.dataDir, instance.userData)) throw new Error(`not an isolated instance: userData is ${instance.userData}`);
    console.log(`ready: pid ${app.process().pid}, window ${show(instance.windows.map((w) => w.title))}`);

    const session: Session = { app, page, evidence, step: 0, checks: [] };
    let error: string | undefined;
    try {
      if (journey) await journey(session);
      for (const action of actions ?? []) {
        const { record } = await perform(session, action);
        console.log(`${record.step}. ${record.action} -> ${show(record.after)}${record.file ? `  [${record.file}]` : ''}`);
      }
      // The fake terminal writes its record on its own schedule; give it up to 5 s before teardown copies it.
      for (let i = 0; rawArgs.includes('--launch') && !existsSync(scratch.terminalRecord) && i < 50; i++) await page.waitForTimeout(100);
    } catch (e) {
      error = (e as Error).message;
      await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined);
      console.log(`ERROR ${error}`);
    }
    const pass = error === undefined && session.checks.every((c) => c.ok);
    writeFileSync(join(evidence, 'result.json'), `${JSON.stringify({ journey: opts.journey, actions: opts.do, pass, error, checks: session.checks }, null, 2)}\n`);
    console.log(pass ? 'RESULT PASS' : 'RESULT FAIL');
    return pass ? 0 : 1;
  } finally {
    await once();
    const { cleanup } = readRun(evidence);
    console.log(`cleanup: app ${cleanup?.appRunning ? 'STILL RUNNING' : 'closed'}, scratch ${cleanup?.scratchRemoved ? 'removed' : 'STILL THERE'}; kept ${readdirSync(evidence).length} evidence file(s) in ${relative(ROOT, evidence)}`);
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof UsageError ? `${error.message}\n${USAGE}` : error);
    process.exit(error instanceof UsageError ? 2 : 1);
  },
);

