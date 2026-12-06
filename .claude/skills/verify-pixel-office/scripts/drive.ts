/// <reference path="../../../../src/renderer/global.d.ts" />
/**
 * Drives the real Pixel Office in a throwaway data dir and keeps the evidence under test-results/verify/.
 * Every run gets a fresh copy of fixtures/demo-data, a fake terminal, and its own Electron profile;
 * it never reads ~/.claude, never runs `claude`, and never opens a terminal. Usage: see USAGE or SKILL.md.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { _electron, type ElectronApplication, type Page } from 'playwright';
import { FAKE_KEY, KEYED_DESCRIPTION_SHOWN } from '../../../../fixtures/hook-payloads.ts';
import { STATE_CUE, popupLines, type Cue } from '../../../../src/renderer/visuals.ts';
import { findAgyGroup, parseAgyUsage } from '../../../../src/shared/formats.ts';
import { HANDOFF_PROMPT } from '../../../../src/shared/model-switch.ts';
import { OFFICE_ROWS, parseOffice, tileAt } from '../../../../src/shared/office.ts';
import { TIMEOUT_MS } from '../../../../src/shared/state-machine.ts';
import type { AgentState, ControllerId, CreatureDump, ModelId, OfficeStateDump, Tile } from '../../../../src/shared/types.ts';
import {
  AGY_DESCRIPTION,
  GROK_DESCRIPTION,
  HOOK_PAYLOADS,
  SAFE_NAME,
  UsageError,
  VERIFY_AGENT_ID,
  WAIT_STATE_MS,
  completeJsonLines,
  creatureIn,
  describe,
  facingTo,
  holds,
  nextTo,
  parseActions,
  parseCondition,
  splitArgs,
  usage,
  valueAt,
  type Action,
  type HookName,
} from './actions.ts';

const SKILL = 'node .claude/skills/verify-pixel-office/scripts/drive.ts';
const USAGE = `usage:
  ${SKILL} app (--journey <name> | --do "<action> ...") [setup] [-- <app args>]
  ${SKILL} cli [setup] [--expect-code N] -- <app args>
  ${SKILL} cleanup
setup:   --name <label>  --mkdir <name>  --set <file>=<text>  --emit "<emit.ts args>"  --missing-data-dir
actions: press:<Key>  hold:<Key>:<ms>  wait:<ms>  state[:label]  shot[:label]  focus:other  focus:office
         emit:"<emit.ts args>"  emit-hook:<${Object.keys(HOOK_PAYLOADS).join('|')}>
         wait-state:<path>=<value>   (a dotted path from the state root, or creature:<id>.<field>)
journeys: player-move  quota-red  live-activity  inspect-card  find-me  file-cabinet
          model-switch   (needs a project: --mkdir "switch project; demo" -- --project "{tmp}/switch project; demo")
--do and --emit split their text like a shell: quotes group words, e.g. --do 'emit:"quota --model neon --remaining 5"'.
App args may use {tmp} (this run's scratch dir) and {evidence} (its evidence dir).`;

const ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const ELECTRON = createRequire(import.meta.url)('electron') as string;
const EVIDENCE_ROOT = join(ROOT, 'test-results', 'verify');
const SCRATCH_PREFIX = 'pixel-office-verify-';
const OFFICE_TITLE = 'Pixel Office';
const OTHER_TITLE = 'verify-other';

// ---- Data shapes -------------------------------------------------------------------------------

type Player = OfficeStateDump['player'];
interface Sample { t: number; tile: Tile; moving: boolean; frame: number }
interface Walking { samples: number; movingSamples: number; frames: number[] }
interface Check { name: string; ok: boolean; detail: string }

/** `result`: what an emit printed, or what a wait-state saw. */
interface StepRecord { step: number; action: string; before: Player; after: Player; walking: Walking; file?: string; result?: unknown }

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

interface Scratch { tmp: string; dataDir: string; terminalRecord: string; terminalLaunches: string; env: Record<string, string> }
interface Session { app: ElectronApplication; page: Page; scratch: Scratch; evidence: string; step: number; checks: Check[] }

// ---- Isolation ---------------------------------------------------------------------------------

/** Windows paths compare without regard to case (Git Bash and Electron may spell the drive or user dir differently). */
const fold = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
const inside = (parent: string, child: string) => fold(child).startsWith(fold(parent) + sep);

/** A fresh data dir, a fake terminal that records what `--launch` would start, and an env with no inherited app seams. */
function makeScratch(missingDataDir: boolean): Scratch {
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
  const env = { ...Object.fromEntries(inherited), PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake, PIXEL_OFFICE_CLAUDE_CMD: 'echo verify-run-no-claude' };
  return { tmp, dataDir, terminalRecord, terminalLaunches, env };
}

/** Where the app saves the current controller: its isolated userData. */
const controllerFile = (s: Scratch) => join(s.dataDir, 'electron-user-data', 'controller.json');

/** Runs scripts/emit.ts against this run's data dir, as a test or a user would; `input` is its stdin. */
const runEmit = (s: Scratch, args: string[], input = '') =>
  spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env: s.env, encoding: 'utf8', input });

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
    const r = runEmit(s, splitArgs(line));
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
async function perform(s: Session, action: Action): Promise<{ after: OfficeStateDump; record: StepRecord }> {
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
  if (action.kind === 'wait') await s.page.waitForTimeout(action.ms);
  if (action.kind === 'focus') await focus(s, action.target);
  if (action.kind === 'shot') {
    file = numbered(`${action.label}.png`);
    await s.page.screenshot({ path: join(s.evidence, file), clip: action.clip });
  }
  if (action.kind === 'emit' || action.kind === 'emit-hook') {
    const r = action.kind === 'emit' ? runEmit(s.scratch, action.args) : runEmit(s.scratch, ['hook'], JSON.stringify(HOOK_PAYLOADS[action.name]));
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

function check(s: Session, name: string, ok: boolean, detail: unknown): void {
  s.checks.push({ name, ok, detail: show(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

const creatureOf = (state: OfficeStateDump, id: ModelId): CreatureDump => state.creatures.find((c) => c.id === id)!;

/** The steps every journey takes, bound to one session. */
function stepsFor(s: Session) {
  const press = (key: string) => perform(s, { kind: 'press', key });
  const tile = async () => (await readState(s)).player.tile;
  return {
    press,
    tile,
    shot: (label: string, clip?: Extract<Action, { kind: 'shot' }>['clip']) => perform(s, { kind: 'shot', label, clip }),
    snapshot: (label: string) => perform(s, { kind: 'state', label }),
    wait: (ms: number) => perform(s, { kind: 'wait', ms }),
    emit: (...args: string[]) => perform(s, { kind: 'emit', args }),
    emitHook: (name: HookName) => perform(s, { kind: 'emit-hook', name }),
    waitState: (text: string, timeoutMs = WAIT_STATE_MS) => perform(s, { kind: 'wait-state', condition: parseCondition(text), timeoutMs }),
    /** Taps `key` until the player's `axis` reaches `goal`; a tap that makes no progress fails with the window focus. */
    async walkTo(key: string, axis: 'x' | 'y', goal: number) {
      for (let t = await tile(); t[axis] !== goal; ) {
        const from = t[axis];
        t = (await press(key)).after.player.tile;
        if (t[axis] === from) {
          // Tell a stolen OS focus (another window came to the front, so the focus guard rightly ate the key) from an app bug.
          const focus = { app: await s.page.evaluate(() => window.pixelApi.isWindowFocused()), os: await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isFocused())) };
          throw new Error(`${key} made no progress at ${axis}=${from}; window focus ${show(focus)}${focus.os.includes(true) ? '' : ' (another window has the OS focus: rerun on a quiet desktop)'}`);
        }
      }
    },
  };
}

// ---- Journeys ----------------------------------------------------------------------------------

/** Walls, desks, creatures, one tap, a held key, and the focus guard, all from the keyboard. */
async function playerMove(s: Session): Promise<void> {
  const office = parseOffice(OFFICE_ROWS);
  const kindAt = (t: Tile) => tileAt(office, t)?.kind;
  const { press, shot, tile, walkTo } = stepsFor(s);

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

const GEMINI = ['neon', 'hydrogen'] as const;
const HOUR_MS = 3_600_000;

/** Rewrites a data file whole, through a temp file and a rename, the way agy's cache or a statusline script lands. */
function rewriteData(s: Session, name: string, edit: (text: string) => string): void {
  const path = join(s.scratch.dataDir, name);
  writeFileSync(`${path}.verify.tmp`, edit(readFileSync(path, 'utf8')));
  renameSync(`${path}.verify.tmp`, path);
}

/** Quota colors and countdowns from emit.ts and the data files, read from the state and seen in screenshots. */
async function quotaRed(s: Session): Promise<void> {
  const { emit, waitState, shot, snapshot, wait } = stepsFor(s);
  /** Waits until Neon and Hydrogen both show `field=value`, then returns them as one state read them. */
  const gemini = async (field: string, value: string) => {
    for (const id of GEMINI) await waitState(`creature:${id}.${field}=${value}`);
    const state = await readState(s);
    return GEMINI.map((id) => creatureOf(state, id));
  };

  await emit('quota', '--model', 'neon', '--remaining', '5');
  const yellow = await gemini('quotaColor', 'yellow');
  check(s, 'Neon at 5% turns Neon and Hydrogen yellow', yellow.every((c) => c.remainingPct === 5 && c.state === 'idle' && c.countdownSec === null), yellow);
  await shot('yellow');

  await emit('quota', '--model', 'neon', '--remaining', '0');
  const red = await gemini('quotaColor', 'red');
  check(s, 'at 0% both turn red and exhausted, with one countdown near an hour', red.every((c) => c.state === 'exhausted' && c.remainingPct === 0 && c.bubble === null && c.countdownSec! > 3500) && red[0].countdownSec === red[1].countdownSec, red);
  const first = creatureOf((await snapshot('countdown-1')).after, 'neon').countdownSec;
  await wait(2000);
  const second = creatureOf((await snapshot('countdown-2')).after, 'neon').countdownSec;
  check(s, 'the countdown runs down between two reads 2 s apart', first !== null && second !== null && second < first, { first, second });
  await shot('red');

  await emit('quota', '--model', 'neon', '--remaining', '50');
  const normal = await gemini('quotaColor', 'normal');
  check(s, 'at 50% both are back to normal, with no countdown', normal.every((c) => c.remainingPct === 50 && c.state === 'idle' && c.countdownSec === null), normal);
  await shot('normal');

  // agy writes 1970 for a window it never used. Read as data, this 5h bucket at 0% would turn both red.
  await emit('quota', '--model', 'neon', '--remaining', '0', '--resets-at', '1970-01-01T00:00:00Z');
  const never = await gemini('remainingPct', '60');
  check(s, 'a 1970 reset is no data: the 0% 5h bucket is skipped and the weekly 60% shows', never.every((c) => c.quotaColor === 'normal' && c.state === 'idle' && c.countdownSec === null), never);
  await shot('1970-no-data');

  await emit('quota', '--model', 'opus', '--used', '10');
  await waitState('creature:opus.quotaColor=normal');
  // Exhaust agy's Claude group, and move the Gemini 5h bucket to 25% so the office visibly read the new file.
  const inAnHour = new Date(Date.now() + HOUR_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
  rewriteData(s, 'agy-usage.json', (text) => {
    const usage = parseAgyUsage(text);
    for (const b of findAgyGroup(usage, 'Claude Opus 5.5')!.buckets) Object.assign(b, { remaining_fraction: 0, reset_time: inAnHour });
    Object.assign(findAgyGroup(usage, 'Gemini 4 Neon')!.buckets.find((b) => b.window === '5h')!, { remaining_fraction: 0.25, reset_time: inAnHour });
    return `${JSON.stringify(usage, null, 2)}\n`;
  });
  await waitState('creature:neon.remainingPct=25');
  const opus = creatureOf(await readState(s), 'opus');
  // The statusline's 7d window (55% used in the fixture) is tighter than the 5h 10%, so Opus shows 45%.
  check(s, "Opus reads only its statusline: agy's Claude group at 0% leaves it normal at 45%", opus.quotaColor === 'normal' && opus.remainingPct === 45 && opus.state === 'idle', opus);
  await shot('opus-ignores-agy-claude');

  await emit('quota', '--model', 'opus', '--used', '10', '--stale');
  await waitState('creature:opus.quotaColor=gray');
  const gray = creatureOf(await readState(s), 'opus');
  check(s, 'a stale statusline turns Opus gray, with no percentage and no countdown', gray.remainingPct === null && gray.countdownSec === null, gray);
  await shot('opus-gray');
}

/** The cue each shown state draws, as the M2 plan names them. */
const EXPECTED_CUE: Readonly<Record<AgentState, Cue>> = { idle: 'none', working: 'bounce', delegating: 'handoff', verifying: 'check', waiting_user: 'bubble', exhausted: 'countdown' };

/** Hook payloads and activity lines appended to events.jsonl while the window is open. */
async function liveActivity(s: Session): Promise<void> {
  const { emit, emitHook, waitState, shot } = stepsFor(s);
  const opusIs = async (state: AgentState) => {
    await waitState(`creature:opus.state=${state}`);
    const opus = creatureOf(await readState(s), 'opus');
    const cue = STATE_CUE[opus.state];
    const drawn = (opus.bubble === '!') === (cue === 'bubble') && (opus.countdownSec !== null) === (cue === 'countdown');
    check(s, `Opus ${state} shows the ${EXPECTED_CUE[state]} cue`, cue === EXPECTED_CUE[state] && drawn, { ...opus, cue });
    await shot(`opus-${state}`);
  };

  await opusIs('idle');
  for (const state of ['working', 'delegating', 'verifying', 'waiting_user'] as const) {
    await emit('activity', '--model', 'opus', '--state', state, '--task', `verify ${state}`);
    await opusIs(state);
  }
  // Exhausted wins over the activity and hides the bubble; the activity is back once the quota is.
  await emit('quota', '--model', 'opus', '--used', '100');
  await opusIs('exhausted');
  await emit('quota', '--model', 'opus', '--used', '10');
  await waitState('creature:opus.state=waiting_user');
  await emit('activity', '--model', 'opus', '--state', 'idle', '--task', 'verify idle');
  await waitState('creature:opus.state=idle');

  await emitHook('permission-bash');
  await waitState('creature:opus.bubble=!');
  const asking = creatureOf(await readState(s), 'opus');
  check(s, 'a PermissionRequest hook payload puts the ! bubble over Opus', asking.state === 'waiting_user', asking);
  await shot('permission-bubble');

  await emitHook('agy-neon');
  await emitHook('grok-search');
  await waitState('creature:neon.state=working');
  await waitState('creature:grok.state=working');
  const busy = await readState(s);
  const [opus, neon, hydrogen, grok] = (['opus', 'neon', 'hydrogen', 'grok'] as const).map((id) => creatureOf(busy, id));
  check(
    s,
    'an agy -p payload makes Neon work and a grok -p payload makes Grok work on their plain descriptions, with Opus delegating',
    neon.task === AGY_DESCRIPTION && grok.task === GROK_DESCRIPTION && hydrogen.state === 'idle' && opus.state === 'delegating',
    { opus, neon, hydrogen, grok },
  );
  check(s, 'no creature shows a command: no agy -p, grok -p, or command preview anywhere in the state', !/agy -p|grok -p|commandPreview|\$ /.test(show(busy)), busy.creatures);
  await shot('neon-grok-working');

  // Every subagent is its own creature (M4 D6): it walks in at the door to a guest seat, and Melo stays Sonnet itself.
  const subagent = `subagent:${VERIFY_AGENT_ID}` as const;
  const guestSeats = parseOffice(OFFICE_ROWS).guestSeats;
  await emitHook('subagent-start');
  await waitState(`creature:${subagent}.subagent.agentId=${VERIFY_AGENT_ID}`);
  await emitHook('subagent-launched');
  await waitState(`creature:${subagent}.subagent.actualModel=claude-sonnet-5`);
  await waitState(`creature:${subagent}.visit=seated`);
  const started = await readState(s);
  const own = creatureIn(started, subagent)!;
  const melo = creatureOf(started, 'sonnet');
  check(
    s,
    'a subagent start brings in its own creature, working at a guest seat and named with the model it really runs; Melo stays Sonnet itself',
    own.state === 'working' && guestSeats.some((g) => sameTile(g, own.tile)) && show(own.subagent) === show({ agentId: VERIFY_AGENT_ID, agentType: 'Explore', actualModel: 'claude-sonnet-5' }) && melo.instanceId === 'model:sonnet' && melo.subagent === null,
    { own, melo },
  );
  await shot('subagent-working');
  await emitHook('subagent-stop');
  await waitState(`creature:${subagent}.state=idle`);
  const gone = await until(s, () => readState(s), (state) => creatureIn(state, subagent) === undefined, VISIT_MS + 15_000);
  check(s, 'the subagent stop sends its creature out of the office, and Melo stays at its desk', creatureIn(gone, subagent) === undefined && sameTile(creatureOf(gone, 'sonnet').tile, creatureOf(gone, 'sonnet').seat!), gone.creatures);

  // Backdated so Grok's work timeout ends 15 s from now, with no newer event to end it.
  const margin = 15_000;
  await emit('activity', '--model', 'grok', '--state', 'working', '--task', 'zombie-check', '--ts', new Date(Date.now() - TIMEOUT_MS.work.grok + margin).toISOString());
  await waitState('creature:grok.task=zombie-check');
  const idle = await waitState('creature:grok.state=idle', margin + 15_000);
  const waited = idle.record.result as { ms: number };
  // Idle only after most of the margin: the deadline ended the work, not an early event.
  check(s, `with no newer event, Grok's ${TIMEOUT_MS.work.grok / 1000} s work timeout returns it to idle`, creatureOf(idle.after, 'grok').task === null && waited.ms > margin - 5000, { grok: creatureOf(idle.after, 'grok'), waited });
  await shot('grok-timed-out');
}

/** The card the player opens by walking up to a busy creature, read from the DOM and from state().popup at once. */
async function inspectCard(s: Session): Promise<void> {
  const { emitHook, waitState, walkTo, shot } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  /** Across the desk from a creature. */
  const front = (id: ModelId): Tile => ({ x: office.seats[id].x, y: office.seats[id].y + 2 });
  const card = () =>
    s.page.evaluate(() => {
      const el = document.getElementById('inspect-popup')!;
      const { player, popup } = window.__pixelOffice.state();
      return { tile: player.tile, popup, hidden: el.hidden === true, lines: [...el.children].map((c) => c.textContent ?? '') };
    });

  await emitHook('agy-neon-key');
  await waitState('creature:neon.state=working');
  const working = await readState(s);
  check(s, 'Neon works on the call\'s description, its key masked, and the state holds no key or command', creatureOf(working, 'neon').task === KEYED_DESCRIPTION_SHOWN && !show(working).includes(FAKE_KEY) && !/agy -p|GEMINI_API_KEY/.test(show(working)), creatureOf(working, 'neon'));

  const idle = front('hydrogen');
  await walkTo('ArrowRight', 'x', idle.x);
  await walkTo('ArrowUp', 'y', idle.y);
  await waitState('popup=null');
  const none = await card();
  check(s, 'in front of idle Hydrogen no card opens', sameTile(none.tile, idle) && none.popup === null && none.hidden, none);
  await shot('idle-no-card');

  const neon = front('neon');
  await walkTo('ArrowLeft', 'x', neon.x);
  await waitState('popup.instanceId=model:neon');
  // The card follows state().popup on the frame that sets it; give the DOM a moment, then compare the two.
  let open = await card();
  for (let i = 0; i < 20 && (open.popup === null || show(open.lines) !== show(popupLines(open.popup, 'Prizu'))); i++) {
    await s.page.waitForTimeout(100);
    open = await card();
  }
  check(s, "in front of Neon's desk the card opens, line for line what state().popup says", sameTile(open.tile, neon) && !open.hidden && open.popup !== null && show(open.lines) === show(popupLines(open.popup, 'Prizu')), open);
  const text = open.lines.join('\n');
  check(
    s,
    'the card shows the plain description, key masked and markup as text, and no command, $ prompt, key or raw event name',
    open.lines[2] === KEYED_DESCRIPTION_SHOWN && !open.lines.some((l) => l.startsWith('$ ')) && !/agy|gemini|GEMINI_API_KEY|review the diff|PreToolUse|Bash/.test(text) && !show(open).includes(FAKE_KEY),
    open.lines,
  );
  await shot('neon-card');

  await walkTo('ArrowDown', 'y', neon.y + 2);
  await waitState('popup=null');
  const closed = await card();
  check(s, 'walking away closes the card', closed.popup === null && closed.hidden, closed);
  await shot('card-closed');
}

const AGY_OPUS: ControllerId = 'agy:claude-opus-5-5-high';
/** The rows the fixture's agy-models.txt gives: Claude Code first, then agy's six claude-* models in agy's order. */
const FIXTURE_OPTIONS = ['claude', ...['opus-5-5-low', 'opus-5-5-medium', 'opus-5-5-high', 'sonnet-5-5-low', 'sonnet-5-5-medium', 'sonnet-5-5-high'].map((m) => `agy:claude-${m}`)];
/** Opus, its quota bar and countdown, and the AGY badge left of the bar. */
const OPUS_CLOSEUP = { x: 150, y: 90, width: 240, height: 210 };

/** One line of terminal-launches.jsonl: the plan the switch handed the fake terminal, and the cwd it ran in. */
interface Launch { plan: { file: string; args: string[]; cwd: string }; cwd: string }

/** The model switch with real keys: the terminal opens the menu, agy Opus 5.5 High through the fake terminal, M, and back to Claude Code. */
async function modelSwitch(s: Session): Promise<void> {
  const { press, emit, waitState, shot, tile, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  // Enter on a row starts a terminal: go on only if this very app would start the fake one, in a bound project.
  const app = await s.app.evaluate(() => ({ dataDir: process.env.PIXEL_OFFICE_DATA_DIR, terminal: process.env.PIXEL_OFFICE_TERMINAL, argv: process.argv }));
  if (app.dataDir === undefined || app.terminal === undefined || !inside(s.scratch.tmp, app.terminal)) throw new Error(`the app has no fake terminal: ${show(app)}`);
  const at = app.argv.indexOf('--project');
  if (at < 0) throw new Error(`model-switch needs a bound project: ${SKILL} app --journey model-switch --mkdir "switch project; demo" -- --project "{tmp}/switch project; demo"`);
  const project = resolve(app.argv[at + 1]);
  const agyCommand = `agy --model claude-opus-5-5-high -i '${HANDOFF_PROMPT}'`;

  const launches = (): Launch[] => (existsSync(s.scratch.terminalLaunches) ? (completeJsonLines(readFileSync(s.scratch.terminalLaunches, 'utf8')) as Launch[]) : []);
  /** The fake terminal runs on its own schedule: waits up to 5 s for launch number `n`. */
  const launched = async (n: number) => {
    for (let i = 0; launches().length < n && i < 50; i++) await s.page.waitForTimeout(100);
    return launches();
  };
  const saved = () => (existsSync(controllerFile(s.scratch)) ? (JSON.parse(readFileSync(controllerFile(s.scratch), 'utf8')) as unknown) : null);
  const menuText = () => s.page.evaluate(() => document.getElementById('model-switch-menu')!.textContent ?? '');
  const gemini = (state: OfficeStateDump) => GEMINI.map((id) => creatureOf(state, id));

  // Fresh readings: Opus from its statusline, Neon and Hydrogen from agy, so any stray change shows.
  await emit('quota', '--model', 'opus', '--used', '10');
  await emit('quota', '--model', 'neon', '--remaining', '40');
  await waitState('creature:opus.remainingPct=45');
  await waitState('creature:hydrogen.remainingPct=40');
  const start = await readState(s);
  const geminiBefore = gemini(start);
  check(s, 'Claude Code is the controller and Opus reads its statusline: normal at 45%', start.controller === 'claude' && creatureOf(start, 'opus').quotaColor === 'normal' && launches().length === 0 && saved() === null, { controller: start.controller, opus: creatureOf(start, 'opus') });

  const beside = { x: office.terminal.x, y: office.terminal.y - 1 };
  await walkTo('ArrowRight', 'x', beside.x);
  check(s, 'three steps right from the spawn stand the player beside the terminal', sameTile(await tile(), beside), await tile());
  await press('Enter');
  await waitState('modelMenu.open=true');
  // Opening asks main for the list again: the rows are there once a row is selected.
  await waitState('modelMenu.selectedController=claude');
  const opened = await readState(s);
  const text = await menuText();
  check(s, 'Enter beside the terminal opens the menu: Claude Code, then the six claude-* models, the cursor on the current one', show(opened.modelMenu) === show({ open: true, selectedIndex: 0, selectedController: 'claude', options: FIXTURE_OPTIONS, busy: false, error: null }), opened.modelMenu);
  check(s, 'the menu names the project folder, not its path, marks Claude Code as current, and lists no Gemini model', text.includes(`專案 ${basename(project)}`) && text.includes('▶ Claude Code (claude)（目前）') && !text.includes(s.scratch.tmp) && !text.includes('gemini'), text);
  await shot('menu-open');

  await perform(s, { kind: 'focus', target: 'other' });
  await press('ArrowDown');
  await press('Enter');
  const guarded = await readState(s);
  check(s, 'with another window focused, ArrowDown and Enter leave the open menu alone and start no terminal', show(guarded.modelMenu) === show(opened.modelMenu) && launches().length === 0, guarded.modelMenu);
  await perform(s, { kind: 'focus', target: 'office' });

  for (let i = 0; i < 3; i++) await press('ArrowDown');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  const picked = await readState(s);
  check(s, 'in the menu ArrowDown moves only the cursor: three rows down is agy Opus 5.5 High, and the player stays put', picked.modelMenu?.selectedIndex === 3 && sameTile(picked.player.tile, beside) && !picked.player.moving, { menu: picked.modelMenu, player: picked.player });
  await shot('menu-agy-opus');

  await press('Enter');
  await waitState('modelMenu.open=false');
  await waitState(`controller=${AGY_OPUS}`);
  const first = await launched(1);
  check(s, 'Enter starts one terminal in the project, running agy Opus 5.5 High with the hand-off prompt', first.length === 1 && first[0].cwd === project && first[0].plan.cwd === project && first[0].plan.args.at(-1) === agyCommand, first);
  check(s, 'the switch saves agy Opus 5.5 High in controller.json', show(saved()) === show({ controller: AGY_OPUS }), saved());

  await waitState('creature:opus.quotaColor=gray');
  const gray = creatureOf(await readState(s), 'opus');
  check(s, "under agy Opus reads agy's Claude group, which the fixture leaves at 1970 resets: gray, with no percentage", gray.remainingPct === null && gray.countdownSec === null, gray);
  await shot('agy-gray');

  await emit('quota', '--model', 'agy-claude', '--remaining', '5');
  await waitState('creature:opus.quotaColor=yellow');
  const yellow = await readState(s);
  check(s, "agy's Claude group at 5% turns Opus yellow, and Neon and Hydrogen keep their reading", creatureOf(yellow, 'opus').remainingPct === 5 && show(gemini(yellow)) === show(geminiBefore), { opus: creatureOf(yellow, 'opus'), before: geminiBefore, after: gemini(yellow) });
  await shot('agy-yellow');
  await shot('agy-badge-closeup', OPUS_CLOSEUP);

  await walkTo('ArrowLeft', 'x', office.spawn.x);
  await press('m');
  await waitState('modelMenu.open=true');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  const reopened = await readState(s);
  check(s, 'M opens the menu away from the terminal, with the cursor on agy Opus 5.5 High, now current', reopened.modelMenu?.selectedIndex === 3 && !sameTile(reopened.player.tile, beside) && (await menuText()).includes('▶ agy · Claude Opus 5.5 (High)（目前）'), { menu: reopened.modelMenu, player: reopened.player });
  for (let i = 0; i < 3; i++) await press('ArrowUp');
  await waitState('modelMenu.selectedController=claude');
  await press('Enter');
  await waitState('modelMenu.open=false');
  await waitState('controller=claude');
  await waitState('creature:opus.quotaColor=normal');
  const back = creatureOf(await readState(s), 'opus');
  check(s, 'back on Claude Code Opus reads its statusline again: normal at 45%', back.remainingPct === 45 && back.countdownSec === null, back);
  await shot('claude-again');
  await shot('badge-gone-closeup', OPUS_CLOSEUP);

  const both = await launched(2);
  check(
    s,
    'terminal-launches.jsonl holds exactly two launches, agy Opus then Claude Code, both in the project',
    both.length === 2 && both.every((l) => l.cwd === project && l.plan.cwd === project) && both[0].plan.args.at(-1) === agyCommand && both[1].plan.args.at(-1) === s.scratch.env.PIXEL_OFFICE_CLAUDE_CMD,
    both,
  );
  check(s, 'controller.json says claude', show(saved()) === show({ controller: 'claude' }), saved());
}

/** What the boundary guards saw: toasts main tried to show, and every sound the page played with the volume the app set. */
interface SideEffects { realToasts: number; plays: { src: string; volume: number }[] }

/** Main's `Notification.show` only counts, so no run can put a real toast on the screen. Installed right after launch. */
async function guardToasts(app: ElectronApplication): Promise<void> {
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
function guardSounds(): void {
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

const sideEffects = async (s: Session): Promise<SideEffects> => ({
  realToasts: await s.app.evaluate(() => (globalThis as { __verifyToasts?: number }).__verifyToasts ?? 0),
  plays: await s.page.evaluate(() => (window as unknown as { __verifyPlays: SideEffects['plays'] }).__verifyPlays),
});

/** Polls `read` every 100 ms until `ok` holds, for up to `ms`; returns the last value read. */
async function until<T>(s: Session, read: () => Promise<T>, ok: (value: T) => boolean, ms = WAIT_STATE_MS): Promise<T> {
  const start = Date.now();
  let value = await read();
  while (!ok(value) && Date.now() - start < ms) {
    await s.page.waitForTimeout(100);
    value = await read();
  }
  return value;
}

/** A walk across the office, a 5 s talk and the walk back. */
const VISIT_MS = 20_000;

/** 「AI 找我」: an Opus Stop (Tier 1) and a finished grok call (Tier 2) walk over and talk, then the log window lists both. */
async function findMe(s: Session): Promise<void> {
  const { press, emitHook, waitState, shot, snapshot, tile, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const player = office.spawn;
  const screen = () =>
    s.page.evaluate(() => {
      const text = (id: string) => ({ hidden: document.getElementById(id)!.hidden, text: document.getElementById(id)!.textContent ?? '' });
      const speech = [...document.querySelectorAll('#speech-layer .speech:not([hidden])')].map((el) => el.textContent ?? '');
      const log = document.getElementById('find-me-log')!;
      return { banner: text('find-me-banner'), speech, log: { ...text('find-me-log'), rows: [...log.querySelectorAll('div.row, div.selected')].map((el) => el.textContent ?? '') } };
    });

  const start = await readState(s);
  const isolated = await s.page.evaluate(() => window.pixelApi.isolated);
  check(s, 'the app runs isolated, and nothing reached the player yet', isolated && show(start.notifications) === show({ tier1: 0, tier2: 0, toast: 0, sound: 0 }) && start.banner === null, { isolated, notifications: start.notifications, banner: start.banner });

  await emitHook('opus-stop');
  await waitState('creature:opus.visit=going');
  // Four tiles out of about ten: far enough from the seat that the screenshot shows it on its way.
  const away = (c: CreatureDump) => Math.abs(c.tile.x - office.seats.opus.x) + Math.abs(c.tile.y - office.seats.opus.y);
  const leaving = await until(s, async () => creatureOf(await readState(s), 'opus'), (c) => away(c) >= 4);
  check(s, 'an Opus Stop with no background tasks sends Opus off its seat toward the player, idle and silent on the way', away(leaving) >= 4 && leaving.visit === 'going' && leaving.speech === null && leaving.state === 'idle', leaving);
  await shot('opus-walking');

  await waitState('creature:opus.visit=talking', VISIT_MS);
  const [talking, onScreen, counted] = [await readState(s), await screen(), await sideEffects(s)];
  const opus = creatureOf(talking, 'opus');
  check(s, 'Opus stands next to the player, faces them and says 找你！, on screen too', nextTo(opus.tile, player) && opus.facing === facingTo(opus.tile, player) && opus.speech === '找你！' && show(onScreen.speech) === show(['找你！']), { opus, speech: onScreen.speech });
  check(s, 'the banner shows Koru：這輪做完了', show(talking.banner) === show({ model: 'opus', summary: '這輪做完了' }) && !onScreen.banner.hidden && onScreen.banner.text === 'Koru：這輪做完了', { banner: talking.banner, dom: onScreen.banner });
  check(s, 'the call counts once as Tier 1 with a toast and a sound', show(talking.notifications) === show({ tier1: 1, tier2: 0, toast: 1, sound: 1 }), talking.notifications);
  check(s, 'isolated: no real toast, and the one sound played at volume 0', counted.realToasts === 0 && counted.plays.length === 1 && counted.plays[0].volume === 0 && counted.plays[0].src.endsWith('/sfx/find-me.wav'), counted);
  await shot('opus-talking');

  await waitState('creature:opus.visit=seated', VISIT_MS);
  const [home, homeScreen] = [await readState(s), await screen()];
  check(s, 'after the talk Opus is back on its seat facing down, the bubble and the banner gone', sameTile(creatureOf(home, 'opus').tile, office.seats.opus) && creatureOf(home, 'opus').facing === 'down' && creatureOf(home, 'opus').speech === null && home.banner === null && homeScreen.banner.hidden && homeScreen.speech.length === 0, { opus: creatureOf(home, 'opus'), banner: home.banner, dom: homeScreen });

  await emitHook('grok-call');
  await waitState('creature:grok.state=working');
  await emitHook('grok-done');
  await waitState('creature:grok.visit=talking', VISIT_MS);
  const [grokTalk, grokScreen, grokEffects] = [await readState(s), await screen(), await sideEffects(s)];
  const grok = creatureOf(grokTalk, 'grok');
  check(s, 'a finished grok call walks Grok over to say 做完了！', nextTo(grok.tile, player) && grok.facing === facingTo(grok.tile, player) && grok.speech === '做完了！' && show(grokScreen.speech) === show(['做完了！']), { grok, speech: grokScreen.speech });
  check(s, 'Tier 2 grows; toast, sound and banner stay as they were', show(grokTalk.notifications) === show({ tier1: 1, tier2: 1, toast: 1, sound: 1 }) && grokTalk.banner === null && grokScreen.banner.hidden && grokEffects.plays.length === 1 && grokEffects.realToasts === 0, { notifications: grokTalk.notifications, banner: grokTalk.banner, effects: grokEffects });
  await shot('grok-talking');
  await waitState('creature:grok.visit=seated', VISIT_MS);

  // The log window: Enter on the tile below the file icon.
  const beside = { x: office.file.x, y: office.file.y + 1 };
  await walkTo('ArrowRight', 'x', beside.x);
  await walkTo('ArrowUp', 'y', beside.y);
  await press('Enter');
  await waitState('logView.count=2');
  const [logState, logScreen] = [await readState(s), await screen()];
  const row = (marker: string, name: string, summary: string) => new RegExp(`^${marker} \\d\\d:\\d\\d ${name} · demo-office · ${summary}$`);
  check(
    s,
    'Enter beside the file icon opens the log: both calls, newest first, with name, project and plain summary',
    sameTile(await tile(), beside) && show(logState.logView) === show({ count: 2, selectedIndex: 0, error: null }) && !logScreen.log.hidden && logScreen.log.rows.length === 2 && row('▶', 'Zixi', GROK_DESCRIPTION).test(logScreen.log.rows[0]) && row(' ', 'Koru', '這輪做完了').test(logScreen.log.rows[1]),
    { logView: logState.logView, rows: logScreen.log.rows },
  );
  check(s, 'the log window and the state hold no grok -p and no key', !logScreen.log.text.includes('grok -p') && !logScreen.log.text.includes(FAKE_KEY) && !show(logState).includes(FAKE_KEY) && !show(logState).includes('grok -p'), logScreen.log.text);
  await shot('log-window');
  await press('Escape');
  await waitState('logView=null');
  const closed = await screen();
  const end = (await snapshot('after')).after;
  check(s, 'Esc closes the log; the counters never moved again', closed.log.hidden && sameTile(end.player.tile, beside) && show(end.notifications) === show({ tier1: 1, tier2: 1, toast: 1, sound: 1 }), { hidden: closed.log.hidden, player: end.player, notifications: end.notifications });
}

const SECRET = 'SECRET_PLUGIN_BODY_MUST_NOT_APPEAR';

/** The read-only file cabinet: three tabs, a skill read with its ~ path, back with the row kept, a plugin skill by name only. */
async function fileCabinet(s: Session): Promise<void> {
  const { press, waitState, shot, tile, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  /** Below the left cabinet tile: next to the cabinet, and not next to the file icon. */
  const beside = { x: office.cabinet[0].x, y: office.cabinet[0].y + 1 };
  const box = () =>
    s.page.evaluate(() => {
      const el = document.getElementById('file-cabinet')!;
      const all = (sel: string) => [...el.querySelectorAll(sel)].map((d) => d.textContent ?? '');
      return { hidden: el.hidden, lines: all(':scope > div'), rows: all('div.row, div.selected'), text: el.textContent ?? '', body: document.body.innerText };
    });
  /** Every key pressed while the cabinet is open, so the player can be checked to have stood still through all of them. */
  const keys: StepRecord[] = [];
  const key = async (k: string) => {
    const r = await press(k);
    keys.push(r.record);
    return r;
  };

  // Every text the window shows from now on, to check that no full path or plugin body ever reached it.
  await s.page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __verifyCabinet: string[] }).__verifyCabinet = seen;
    const el = document.getElementById('file-cabinet')!;
    new MutationObserver(() => seen.push(el.textContent ?? '')).observe(el, { childList: true, subtree: true, characterData: true });
  });

  await walkTo('ArrowRight', 'x', beside.x);
  await walkTo('ArrowUp', 'y', beside.y);
  check(s, 'the player stands below the cabinet', sameTile(await tile(), beside), await tile());
  await key('Enter');
  await waitState('cabinet.itemCount=3');
  const first = await box();
  check(s, 'Enter opens the CLAUDE.md tab: the global file and the two project files', !first.hidden && (await readState(s)).cabinet?.tab === 'claude_md' && show(first.rows) === show(['▶ 全域 · CLAUDE.md', '  專案 · CLAUDE.md', '  專案 · .claude/CLAUDE.md']), first.lines);
  await shot('tab-claude-md');

  await key('ArrowRight');
  await waitState('cabinet.tab=skills');
  const skills = await box();
  const skillRows = [
    '▶ 全域 · demo-review · Fake skill for the demo cabinet. Reviews a pretend diff.',
    '  全域 · demo-search · Fake skill for the demo cabinet. Searches a pretend index.',
    '  專案 · demo-deploy · Fake project skill for the demo cabinet. Deploys a pretend build.',
  ];
  check(s, '→ shows the skills demo-review, demo-search and demo-deploy with their scopes', show(skills.rows) === show(skillRows), skills.rows);
  await shot('tab-skills');

  await key('ArrowRight');
  await waitState('cabinet.tab=plugins');
  const plugins = await box();
  check(s, '→ again shows the plugin skill demo-lint from demo-toolkit', show(plugins.rows) === show(['▶ demo-toolkit · demo-lint · Fake plugin skill for the demo cabinet. Lints a pretend file.']), plugins.rows);
  await shot('tab-plugins');

  await key('ArrowLeft');
  await waitState('cabinet.tab=skills');
  await key('ArrowDown');
  await waitState('cabinet.selectedIndex=1');
  const listed = (await readState(s)).cabinet!;
  await key('Enter');
  await waitState(`cabinet.viewingId=${listed.selectedId}`);
  const reading = await until(s, box, (b) => b.lines[0] === 'demo-search' && b.lines.includes('# Demo search'));
  check(
    s,
    'Enter on demo-search reads it: its title, a ~ path, and its body as plain text; no drive letter anywhere on the page',
    reading.lines[0] === 'demo-search' && /^~[\\/].*[\\/]cabinet[\\/]skills[\\/]demo-search[\\/]SKILL\.md$/.test(reading.lines[1]) && reading.lines.includes('# Demo search') && !/[A-Za-z]:[\\/]/.test(reading.body),
    reading.lines.slice(0, 8),
  );
  await shot('reading-skill');

  await key('Backspace');
  await waitState('cabinet.viewingId=null');
  const back = await readState(s);
  const backBox = await box();
  check(s, 'Backspace goes back to the list with demo-search still selected', back.cabinet?.tab === 'skills' && back.cabinet.selectedIndex === 1 && back.cabinet.selectedId === listed.selectedId && backBox.rows[1] === `▶${skillRows[1].slice(1)}`, { cabinet: back.cabinet, rows: backBox.rows });

  await key('ArrowRight');
  await waitState('cabinet.tab=plugins');
  const plugin = (await readState(s)).cabinet!;
  await key('Enter');
  await waitState(`cabinet.viewingId=${plugin.selectedId}`);
  const view = await until(s, box, (b) => b.lines[0] === 'demo-lint');
  const pluginState = await readState(s);
  check(
    s,
    'the plugin skill shows only its name, plugin and description, and its body is nowhere: not in the window, the page or the state',
    show(view.lines) === show(['demo-lint', 'demo-toolkit', 'Fake plugin skill for the demo cabinet. Lints a pretend file.', '外掛技能只顯示名稱和說明', '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單']) && !view.text.includes(SECRET) && !view.body.includes(SECRET) && !show(pluginState).includes(SECRET),
    view.lines,
  );
  await shot('plugin-skill');

  await key('Backspace');
  await waitState('cabinet.viewingId=null');
  await key('Escape');
  await waitState('cabinet=null');
  const shut = await box();
  const seen = await s.page.evaluate(() => (window as unknown as { __verifyCabinet: string[] }).__verifyCabinet);
  check(s, 'Esc closes the cabinet', shut.hidden === true, shut.hidden);
  check(s, 'no text the cabinet ever showed holds a drive-letter path or the plugin body', seen.length > 5 && seen.every((t) => !/[A-Za-z]:[\\/]/.test(t) && !t.includes(SECRET)), { texts: seen.length, offending: seen.filter((t) => /[A-Za-z]:[\\/]/.test(t) || t.includes(SECRET)) });
  check(s, 'no key pressed while the cabinet was open moved the player', keys.every((r) => sameTile(r.before.tile, beside) && sameTile(r.after.tile, beside) && r.walking.movingSamples === 0), keys.map((r) => ({ action: r.action, before: r.before.tile, after: r.after.tile, moving: r.walking.movingSamples })));

  const walked = await press('ArrowDown');
  check(s, 'once closed, the arrows walk again', sameTile(walked.after.player.tile, { x: beside.x, y: beside.y + 1 }), walked.record);
}

const JOURNEYS: Record<string, (s: Session) => Promise<void>> = {
  'player-move': playerMove,
  'quota-red': quotaRed,
  'live-activity': liveActivity,
  'inspect-card': inspectCard,
  'model-switch': modelSwitch,
  'find-me': findMe,
  'file-cabinet': fileCabinet,
};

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
  const actions = opts.do === undefined ? undefined : parseActions(opts.do);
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
    // The toast guard goes in before the window, so not even a startup bug could show a real toast.
    await guardToasts(app);
    await app.context().addInitScript(guardSounds);
    const page = await app.firstWindow();
    // The ready signal: the scene drew its first frame and applied the first data snapshot.
    await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0, undefined, { timeout: 30_000 });
    const instance = await app.evaluate(({ app: electronApp, BrowserWindow }) => ({
      userData: electronApp.getPath('userData'),
      electron: process.versions.electron,
      windows: BrowserWindow.getAllWindows().map((w) => ({ title: w.getTitle(), visible: w.isVisible(), focused: w.isFocused(), content: w.getContentSize() })),
    }));
    writeFileSync(join(evidence, 'instance.json'), `${JSON.stringify({ pid: app.process().pid, ...instance }, null, 2)}\n`);
    if (!inside(scratch.dataDir, instance.userData)) throw new Error(`not an isolated instance: userData is ${instance.userData}`);
    console.log(`ready: pid ${app.process().pid}, window ${show(instance.windows.map((w) => w.title))}`);
    await page.evaluate(guardSounds);

    const session: Session = { app, page, scratch, evidence, step: 0, checks: [] };
    let error: string | undefined;
    try {
      if (journey) await journey(session);
      for (const action of actions ?? []) {
        const { record } = await perform(session, action);
        console.log(`${record.step}. ${record.action} -> ${show(record.after)}${record.file ? `  [${record.file}]` : ''}`);
      }
      // The fake terminal writes its records on its own schedule; give it up to 5 s before teardown copies them.
      // `--launch` always starts it, and a saved controller.json means a menu switch (a journey or `--do`) did too.
      const pending = () =>
        (rawArgs.includes('--launch') && !existsSync(scratch.terminalRecord)) ||
        (existsSync(controllerFile(scratch)) && !existsSync(scratch.terminalLaunches));
      for (let i = 0; pending() && i < 50; i++) await page.waitForTimeout(100);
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

