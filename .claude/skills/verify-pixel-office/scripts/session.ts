/// <reference path="../../../../src/renderer/global.d.ts" />
/**
 * The isolated app a verify run drives: its scratch data dir and fakes, the process bookkeeping and teardown, and
 * the steps a journey takes in the window (keys, clicks, state, shots, checks). `drive.ts` runs it.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';
import { TILE_SIZE } from '../../../../src/shared/office.ts';
import type { CreatureDump, ModelId, OfficeStateDump, Tile } from '../../../../src/shared/types.ts';
import { HOOK_PAYLOADS, WAIT_STATE_MS, creatureIn, describe, holds, parseCondition, splitArgs, usage, valueAt, type Action, type HookName } from './actions.ts';

export const SKILL = 'node .claude/skills/verify-pixel-office/scripts/drive.ts';
export const ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const ELECTRON = createRequire(import.meta.url)('electron') as string;
export const EVIDENCE_ROOT = join(ROOT, 'test-results', 'verify');
const SCRATCH_PREFIX = 'pixel-office-verify-';
const OFFICE_TITLE = 'Pixel Office';
const OTHER_TITLE = 'verify-other';

// ---- Data shapes -------------------------------------------------------------------------------

type Player = OfficeStateDump['player'];
interface Sample { t: number; tile: Tile; moving: boolean; frame: number }
interface Walking { samples: number; movingSamples: number; frames: number[] }
interface Check { name: string; ok: boolean; detail: string }

/** `result`: what an emit printed, or what a wait-state saw. */
export interface StepRecord { step: number; action: string; before: Player; after: Player; walking: Walking; file?: string; result?: unknown }

/** What run.json records, so `cleanup` can finish a run whose driver died. */
export interface RunRecord {
  mode: string;
  args: string[];
  driverPid: number;
  scratch: string;
  appPid?: number;
  setup?: string[];
  startedAt: string;
  cleanup?: { appRunning: boolean; scratchRemoved: boolean; at: string };
}

interface Scratch { tmp: string; dataDir: string; terminalRecord: string; terminalLaunches: string; env: Record<string, string> }
export interface Session { app: ElectronApplication; page: Page; scratch: Scratch; evidence: string; step: number; checks: Check[] }

// ---- Isolation ---------------------------------------------------------------------------------

/** Windows paths compare without regard to case (Git Bash and Electron may spell the drive or user dir differently). */
export const fold = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
export const inside = (parent: string, child: string) => fold(child).startsWith(fold(parent) + sep);

/**
 * A fresh data dir, a fake terminal that records what `--launch` would start, and an env with no inherited app seams.
 * `idle` holds the idle variables only when the run asked for them (`idleEnv`).
 */
export function makeScratch(missingDataDir: boolean, idle: Record<string, string>): Scratch {
  const tmp = mkdtempSync(join(tmpdir(), SCRATCH_PREFIX));
  const data = join(tmp, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), data, { recursive: true });
  const fake = join(tmp, 'fake-terminal.cjs');
  const terminalRecord = join(tmp, 'terminal.json');
  const terminalLaunches = join(tmp, 'terminal-launches.jsonl');
  // terminal.json holds the last launch; terminal-launches.jsonl gets one line per launch, in order.
  writeFileSync(
    fake,
    `const fs = require('fs');\nconst launch = { plan: JSON.parse(process.argv[2]), cwd: process.cwd() };\n` +
      `fs.writeFileSync(${JSON.stringify(terminalRecord)}, JSON.stringify(launch, null, 2));\n` +
      `fs.appendFileSync(${JSON.stringify(terminalLaunches)}, JSON.stringify(launch) + '\\n');\n`,
  );
  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !/^(PIXEL_OFFICE_|ELECTRON_RUN_AS_NODE$)/i.test(entry[0]),
  );
  const dataDir = missingDataDir ? join(tmp, 'missing') : data;
  // The fake terminal is always set, so even a stray --launch can never open a real terminal or run claude.
  // The one-click setup names this as the installed exe; it only writes into `<data dir>/home`, and never runs it.
  const fakeExe = join(tmp, 'Programs', 'Pixel Office', 'Pixel Office.exe');
  // 12/9 第 4 點: the office looks for the CLIs only in `<data dir>/bin` (empty: nothing installed; `--set bin/codex.cmd=`
  // installs a fake it never runs), and asks their login only through this script, which answers from
  // `<data dir>/fake-logins.json` (`{"codex":"in"}`; none: not logged in) the way each real CLI would.
  const fakeStatus = join(tmp, 'fake-status.cjs');
  writeFileSync(fakeStatus, fakeStatusScript(join(data, 'fake-logins.json')));
  const env = {
    ...Object.fromEntries(inherited),
    ...idle,
    PIXEL_OFFICE_DATA_DIR: dataDir,
    PIXEL_OFFICE_TERMINAL: fake,
    PIXEL_OFFICE_CLAUDE_CMD: 'echo verify-run-no-claude',
    PIXEL_OFFICE_FAKE_EXE: fakeExe,
    PIXEL_OFFICE_PATH: join(data, 'bin'),
    PIXEL_OFFICE_STATUS_CMD: fakeStatus,
    // Keys still reach the office while a terminal or another program is in front, and `focus:other` still takes
    // them away (12/10 優化第 3 點): a long `all.ts` run no longer fails because someone used the computer meanwhile.
    PIXEL_OFFICE_ASSUME_FOCUS: '1',
  };
  return { tmp, dataDir, terminalRecord, terminalLaunches, env };
}

/** The fake status command: `<command>` logged in when `logins[command]` is `in`, answered as the real CLI answers. */
function fakeStatusScript(loginsFile: string): string {
  return `const fs = require('fs');
const command = process.argv[2];
let logins = {};
try { logins = JSON.parse(fs.readFileSync(${JSON.stringify(loginsFile)}, 'utf8')); } catch {}
const inn = logins[command] === 'in';
if (command === 'claude') { process.stdout.write(JSON.stringify({ loggedIn: inn })); process.exit(0); }
if (command === 'agy') { if (inn) { process.stdout.write('{"status":"SUCCESS"}'); process.exit(0); } process.stderr.write('not logged in'); process.exit(1); }
if (command === 'codex') { process.stdout.write(inn ? 'Logged in using ChatGPT' : 'Not logged in'); process.exit(inn ? 0 : 1); }
if (command === 'grok') { if (inn) { process.stdout.write('You are logged in with grok.com.\\n\\ngrok-4.7\\n'); process.exit(0); } process.stderr.write('You are not logged in. Run grok login.'); process.exit(1); }
process.exit(2);
`;
}

/** Where the app saves the current controller: its isolated userData. */
export const controllerFile = (s: Scratch) => join(s.dataDir, 'electron-user-data', 'controller.json');

/** Runs scripts/emit.ts against this run's data dir, as a test or a user would; `input` is its stdin. */
const runEmit = (s: Scratch, args: string[], input = '') =>
  spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env: s.env, encoding: 'utf8', input });

export function applySetup(s: Scratch, opts: { mkdir?: string[]; set?: string[]; emit?: string[] }): string[] {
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
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, pair.slice(at + 1));
    done.push(`set ${pair.slice(0, at)}`);
  }
  for (const line of opts.emit ?? []) {
    const r = runEmit(s, splitArgs(line));
    if (r.status !== 0) throw new Error(`emit ${line} exited ${r.status}: ${r.stderr.trim()}`);
    done.push(`emit ${line}`);
  }
  return done;
}

/** Refuses a build older than src/, which would prove the old app. */
export function checkBuild(): void {
  const outputs = ['dist/index.html', 'dist-electron/main/boot.js', 'dist-electron/main/index.js', 'dist-electron/preload/index.cjs'];
  const missing = outputs.find((p) => !existsSync(join(ROOT, p)));
  if (missing) usage(`no build (${missing} is missing): run npm run build`);
  const built = Math.min(...outputs.map((p) => statSync(join(ROOT, p)).mtimeMs));
  const sources = readdirSync(join(ROOT, 'src'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('.test.ts'));
  const stale = sources.find((e) => statSync(join(e.parentPath, e.name)).mtimeMs > built);
  if (stale) usage(`the build is older than src/ (${relative(ROOT, join(stale.parentPath, stale.name))}): run npm run build`);
}

/** Runs the app once and waits for it to exit, the way a terminal would. */
export const runOnce = (args: string[], env: Record<string, string>) => spawnSync(ELECTRON, ['.', ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });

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

export const readRun = (evidence: string) => JSON.parse(readFileSync(join(evidence, 'run.json'), 'utf8')) as RunRecord;
export const writeRun = (evidence: string, run: RunRecord) => writeFileSync(join(evidence, 'run.json'), `${JSON.stringify(run, null, 2)}\n`);

/** Copies side effects out of the scratch dir, ends the app, deletes the scratch dir. Evidence stays. Call it through `once` in main. */
export async function teardown(evidence: string, s: Scratch, app: ElectronApplication | undefined): Promise<void> {
  const run = readRun(evidence);
  if (run.cleanup) return;
  const keep = [
    [s.terminalRecord, 'terminal.json'],
    [s.terminalLaunches, 'terminal-launches.jsonl'],
    [join(s.dataDir, 'electron-user-data', 'launcher.json'), 'launcher.json'],
    [controllerFile(s), 'controller.json'],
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
export function cleanupStale(): void {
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

export const readState = (s: Session): Promise<OfficeStateDump> => s.page.evaluate(() => window.__pixelOffice.state());
export const sameTile = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
export const show = (value: unknown) => JSON.stringify(value);

/** Samples the player every animation frame while `act` runs: at least `minMs`, then until it stands still, `maxMs` at most. */
async function sampleWhile(s: Session, act: () => Promise<void>, minMs: number, maxMs = minMs + 2000): Promise<Sample[]> {
  const sampling = s.page.evaluate(
    ([min, max]) =>
      new Promise<Sample[]>((done) => {
        const samples: Sample[] = [];
        const start = performance.now();
        const tick = () => {
          const { tile, moving, frame } = window.__pixelOffice.state().player;
          const t = performance.now() - start;
          samples.push({ t: Math.round(t), tile, moving, frame });
          if ((t >= min && !moving) || t > max) done(samples);
          else requestAnimationFrame(tick);
        };
        tick();
      }),
    [minMs, maxMs] as const,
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

/** Polls the state until `action`'s condition holds or its time runs out; returns the last state read. */
async function waitForState(s: Session, action: Extract<Action, { kind: 'wait-state' }>): Promise<{ ok: boolean; last: OfficeStateDump; ms: number }> {
  const start = Date.now();
  let last = await readState(s);
  while (!holds(last, action.condition) && Date.now() - start < action.timeoutMs) {
    await s.page.waitForTimeout(100);
    last = await readState(s);
  }
  return { ok: holds(last, action.condition), last, ms: Date.now() - start };
}

/**
 * Does one action the way a user would, then records the player before and after in steps.jsonl. An emit that
 * exits non-zero, or a wait-state that times out, records a failed check and then throws.
 */
export async function perform(s: Session, action: Action): Promise<{ after: OfficeStateDump; record: StepRecord }> {
  const step = ++s.step;
  const numbered = (name: string) => `${String(step).padStart(2, '0')}-${name}`;
  const before = (await readState(s)).player;
  let samples: Sample[] = [];
  let file: string | undefined;
  let result: unknown;
  let failure: string | undefined;
  if (action.kind === 'press') samples = await sampleWhile(s, () => s.page.keyboard.press(action.key), 300);
  if (action.kind === 'hold') {
    samples = await sampleWhile(s, async () => {
      await s.page.keyboard.down(action.key);
      await s.page.waitForTimeout(action.ms);
      await s.page.keyboard.up(action.key);
    }, action.ms + 50);
  }
  // A click walk chains its steps with no stop between them, so sampling ends once the player stands on the last tile.
  if (action.kind === 'click') samples = await sampleWhile(s, () => s.page.mouse.click((action.tile.x + 0.5) * ROW, (action.tile.y + 0.5) * ROW), 300, WAIT_STATE_MS);
  if (action.kind === 'wait') await s.page.waitForTimeout(action.ms);
  if (action.kind === 'focus') await focus(s, action.target);
  if (action.kind === 'shot') {
    file = numbered(`${action.label}.png`);
    await s.page.screenshot({ path: join(s.evidence, file), clip: action.clip });
  }
  if (action.kind === 'emit' || action.kind === 'emit-hook' || action.kind === 'hook') {
    const r =
      action.kind === 'emit' ? runEmit(s.scratch, action.args)
      : action.kind === 'emit-hook' ? runEmit(s.scratch, ['hook'], JSON.stringify(HOOK_PAYLOADS[action.name]))
      : runEmit(s.scratch, ['hook', ...(action.ts ? ['--ts', action.ts] : [])], JSON.stringify(action.payload));
    result = { code: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() };
    check(s, describe(action), r.status === 0, result);
    if (r.status !== 0) failure = `${describe(action)} exited ${r.status}: ${r.stderr.trim()}`;
  }
  if (action.kind === 'wait-state') {
    const { ok, last, ms } = await waitForState(s, action);
    const { condition } = action;
    const value = valueAt(last, condition);
    result = { ok, ms, value: value === undefined ? '(missing)' : value };
    check(s, describe(action), ok, result);
    if (!ok) {
      file = numbered('wait-state-failed.state.json');
      writeFileSync(join(s.evidence, file), `${JSON.stringify(last, null, 2)}\n`);
      const scope = condition.creature === null ? last : creatureIn(last, condition.creature);
      failure = `${describe(action)} did not hold within ${action.timeoutMs} ms: ${condition.text.split('=')[0]} is ${value === undefined ? '(missing)' : show(value)}\nlast ${condition.creature === null ? 'state' : `creature ${condition.creature}`}: ${show(scope)}`;
    }
  }
  await s.page.waitForFunction(() => !window.__pixelOffice.state().player.moving, undefined, { timeout: 3_000 });
  const after = await readState(s);
  if (action.kind === 'state') {
    file = numbered(`${action.label}.state.json`);
    writeFileSync(join(s.evidence, file), `${JSON.stringify(after, null, 2)}\n`);
  }
  const record: StepRecord = { step, action: describe(action), before, after: after.player, walking: summarize(samples), ...(file && { file }), ...(result !== undefined && { result }) };
  appendFileSync(join(s.evidence, 'steps.jsonl'), `${JSON.stringify(record)}\n`);
  if (failure) throw new Error(failure);
  return { after, record };
}

export function check(s: Session, name: string, ok: boolean, detail: unknown): void {
  s.checks.push({ name, ok, detail: show(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

export const creatureOf = (state: OfficeStateDump, id: ModelId): CreatureDump => state.creatures.find((c) => c.id === id)!;

/** The steps every journey takes, bound to one session. */
export function stepsFor(s: Session) {
  const press = (key: string) => perform(s, { kind: 'press', key });
  const tile = async () => (await readState(s)).player.tile;
  return {
    press,
    /** A left click on a map tile, waiting until the click walk it starts is over. */
    click: (at: Tile) => perform(s, { kind: 'click', tile: at }),
    tile,
    shot: (label: string, clip?: Extract<Action, { kind: 'shot' }>['clip']) => perform(s, { kind: 'shot', label, clip }),
    snapshot: (label: string) => perform(s, { kind: 'state', label }),
    wait: (ms: number) => perform(s, { kind: 'wait', ms }),
    emit: (...args: string[]) => perform(s, { kind: 'emit', args }),
    emitHook: (name: HookName) => perform(s, { kind: 'emit-hook', name }),
    /** A hook payload the journey built, named `label` in steps.jsonl and result.json; `ts` backdates it. */
    hook: (label: string, payload: object, ts?: string) => perform(s, { kind: 'hook', label, payload, ts }),
    waitState: (text: string, timeoutMs = WAIT_STATE_MS) => perform(s, { kind: 'wait-state', condition: parseCondition(text), timeoutMs }),
    /** Taps `key` until the player's `axis` reaches `goal`; a tap that makes no progress fails with the window focus. */
    async walkTo(key: string, axis: 'x' | 'y', goal: number) {
      for (let t = await tile(); t[axis] !== goal; ) {
        const from = t[axis];
        t = (await press(key)).after.player.tile;
        if (t[axis] === from) {
          // The run counts the office as focused while another program has the OS focus (優化第 3 點): only another window
          // of the app takes the keys, so tell that from the office ignoring a key it had.
          const focus = { app: await s.page.evaluate(() => window.pixelApi.isWindowFocused()), os: await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isFocused())) };
          throw new Error(`${key} made no progress at ${axis}=${from}; window focus ${show(focus)}${focus.app ? ' (the office had the focus and ignored the key)' : ' (another window of the app has the focus)'}`);
        }
      }
    },
  };
}

/** What the boundary guards saw: toasts main tried to show, and every sound the page played with the volume the app set. */
interface SideEffects { realToasts: number; plays: { src: string; volume: number }[] }

/** Main's `Notification.show` only counts, so no run can put a real toast on the screen. Installed right after launch. */
export async function guardToasts(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ Notification }) => {
    const g = globalThis as { __verifyToasts?: number };
    g.__verifyToasts = 0;
    Notification.prototype.show = () => void (g.__verifyToasts! += 1);
  });
}

/**
 * The page records every sound it plays, with the volume the app set, then plays it at volume 0, not `muted`, so the
 * sound goes through the same autoplay rules as the app's own. As an init script it guards every later load; the
 * first window has usually started loading before it is added, so it runs again once the app is ready, and before
 * any action. A second run does nothing.
 */
export function guardSounds(): void {
  const w = window as unknown as { __verifyPlays?: { src: string; volume: number }[] };
  if (w.__verifyPlays) return;
  const plays: { src: string; volume: number }[] = [];
  w.__verifyPlays = plays;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    plays.push({ src: this.src, volume: this.volume });
    this.volume = 0;
    return play.call(this);
  };
}

export const sideEffects = async (s: Session): Promise<SideEffects> => ({
  realToasts: await s.app.evaluate(() => (globalThis as { __verifyToasts?: number }).__verifyToasts ?? 0),
  plays: await s.page.evaluate(() => (window as unknown as { __verifyPlays: SideEffects['plays'] }).__verifyPlays),
});

/** Polls `read` every 100 ms until `ok` holds, for up to `ms`; returns the last value read. */
export async function until<T>(s: Session, read: () => Promise<T>, ok: (value: T) => boolean, ms = WAIT_STATE_MS): Promise<T> {
  const start = Date.now();
  let value = await read();
  while (!ok(value) && Date.now() - start < ms) {
    await s.page.waitForTimeout(100);
    value = await read();
  }
  return value;
}

/** A walk across the office, a 5 s talk and the walk back. */
export const VISIT_MS = 20_000;

/** The window draws the office at 3x: one map pixel is 3 CSS pixels. */
export const ZOOM = 3;
export const ROW = TILE_SIZE * ZOOM;
