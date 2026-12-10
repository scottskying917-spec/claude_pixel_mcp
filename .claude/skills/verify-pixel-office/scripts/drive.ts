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
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { _electron, type ElectronApplication, type Page } from 'playwright';
import { DEMO_AGY, DEMO_CLAUDE, DEMO_SNIPPETS, seedDemoConversations } from '../../../../fixtures/conversation-fixtures.ts';
import { FAKE_KEY, KEYED_DESCRIPTION_SHOWN, agentInput, agentLaunched, permissionRequest, postToolUse, preToolUse, sessionEnd, stop, subagentStart, subagentStop, type Caller } from '../../../../fixtures/hook-payloads.ts';
import { MONITOR_SCREEN, STATE_CUE, ZZZ, popupLines, type Cue } from '../../../../src/renderer/visuals.ts';
import { findAgyGroup, parseAgyUsage } from '../../../../src/shared/formats.ts';
import { CODEX_HOOK_EVENTS, CODEX_SHIM_NAME, HOOK_EVENTS, codexHookGroup, codexShimText, packagedAgyHookSnippet } from '../../../../src/shared/hook-snippet.ts';
import { HANDOFF_PROMPT } from '../../../../src/shared/model-switch.ts';
import { MANUAL_CHAPTER_IDS } from '../../../../src/shared/manual.ts';
import { TUTORIAL_IMAGE, TUTORIAL_PAGES, TUTORIAL_PAGE_IDS, tutorialImage } from '../../../../src/shared/tutorial.ts';
import { OFFICE_ROWS, TILES, TILE_SIZE, parseOffice, tileAt } from '../../../../src/shared/office.ts';
import { findGitBash, parseStatuslineCommand } from '../../../../src/shared/statusline.ts';
import { TIMEOUT_MS } from '../../../../src/shared/state-machine.ts';
import { MODEL_IDS, type AgentState, type ControllerId, type CreatureDump, type Facing, type IdleMode, type ModelId, type MonitorColor, type OfficeStateDump, type Tile, type VisitState } from '../../../../src/shared/types.ts';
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
  idleEnv,
  nextTo,
  onePixelRgb,
  parseActions,
  parseCondition,
  splitArgs,
  usage,
  valueAt,
  type Action,
  type CreatureSelector,
  type HookName,
} from './actions.ts';

const SKILL = 'node .claude/skills/verify-pixel-office/scripts/drive.ts';
/** The `idle` journey's threshold and seed: seed 6 rolls the pantry, doze, the pantry, doze, the pantry in seat order. */
const IDLE_MS = 1500;
const IDLE_SEED = 6;
/** The `multi-project` journey binds its first project, a folder it makes in the data dir. */
const MULTI_PROJECT_ARGS = '-- --project "{tmp}/data/alpha"';
/** The `auto-update` journey's stand-in for GitHub Releases: a version on offer whose first download fails. */
const AUTO_UPDATE_ARGS = `--set 'fake-update.json={"version":"0.2.1","failDownloads":1}'`;
/**
 * The `setup` journey's isolated home: Claude Code with the user's own status line, agy installed (12/9 第 1 點), and
 * Codex with the user's own PreToolUse hook (12/10 第 6 點).
 */
const SETUP_ARGS = `--set 'home/.claude/settings.json={"model":"opus","statusLine":{"type":"command","command":"echo mine"}}' --set 'home/.gemini/config/hooks.json={}' --set 'home/.codex/hooks.json={"hooks":{"PreToolUse":[{"matcher":"Bash|PowerShell","hooks":[{"type":"command","command":"\\"C:/Python/python.exe\\" -I C:/demo/block.py","timeout":10}]}]}}'`;
/** The `accounts` journey's fake CLIs: Claude Code and Codex installed, Claude Code logged in (12/9 第 4 點), and a bound project. */
const ACCOUNTS_ARGS = `--set bin/claude.cmd= --set bin/codex.cmd= --set 'fake-logins.json={"claude":"in"}' --mkdir "accounts project" -- --project "{tmp}/accounts project"`;
/** The `tutorial` journey's first start: the demo data has seen the tutorial, and this takes that away. */
const TUTORIAL_ARGS = `--set 'settings.json={}'`;
const USAGE = `usage:
  ${SKILL} app (--journey <name> | --do "<action> ...") [setup] [-- <app args>]
  ${SKILL} cli [setup] [--expect-code N] -- <app args>
  ${SKILL} cleanup
setup:   --name <label>  --mkdir <name>  --set <file>=<text>  --emit "<emit.ts args>"  --missing-data-dir
         --idle-ms <ms> [--idle-seed <n>]   (the app idles after <ms> with nothing to do; without it, never)
actions: press:<Key>  hold:<Key>:<ms>  click:<x>,<y>  wait:<ms>  state[:label]  shot[:label]  focus:other  focus:office
         emit:"<emit.ts args>"  emit-hook:<${Object.keys(HOOK_PAYLOADS).join('|')}>
         wait-state:<path>=<value>   (a dotted path from the state root, or creature:<id>.<field>)
journeys: player-move  click-walk  quota-red  live-activity  inspect-card  find-me  file-cabinet  desk-monitor  subagents  workflow-board
          model-switch   (needs a project: --mkdir "switch project; demo" -- --project "{tmp}/switch project; demo")
          idle           (needs --idle-ms ${IDLE_MS} --idle-seed ${IDLE_SEED})
          multi-project  (needs alpha bound: ${MULTI_PROJECT_ARGS})
          auto-update    (needs a fake update: ${AUTO_UPDATE_ARGS})
          setup          (needs an isolated home: ${SETUP_ARGS})
          accounts       (needs fake CLIs and a project: ${ACCOUNTS_ARGS})
          tutorial       (needs a first start: ${TUTORIAL_ARGS})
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

/**
 * A fresh data dir, a fake terminal that records what `--launch` would start, and an env with no inherited app seams.
 * `idle` holds the idle variables only when the run asked for them (`idleEnv`).
 */
function makeScratch(missingDataDir: boolean, idle: Record<string, string>): Scratch {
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
  check(s, 'the player starts on the spawn tile, facing down, standing', show(start.player) === show({ tile: office.spawn, facing: 'down', moving: false, frame: 0, route: null }), start.player);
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

/**
 * Left-click walking (12/9 第 6 點): a click walks the player there tile by tile with the walk animation, then uses what it
 * clicked: the terminal opens the menu, the board and the file icon their windows, a creature shows its card (an idle
 * one 「閒置中」). An arrow mid-walk takes over, and a click with a window open does nothing.
 */
async function clickWalk(s: Session): Promise<void> {
  const { click, press, emit, waitState, shot, tile } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const cardLines = () => s.page.locator('#inspect-popup div').allTextContents();
  const floor = { x: 3, y: 10 };
  /** Next to the creature on `seat` or across its desk, facing it: where its card shows. */
  const facesSeat = (p: OfficeStateDump['player'], seat: Tile) => (nextTo(p.tile, seat) || sameTile(p.tile, { x: seat.x, y: seat.y + 2 })) && p.facing === facingTo(p.tile, seat);

  const walk = await click(floor);
  check(s, 'a click on the floor walks there a tile at a time, through the whole walk cycle, then stands with no walk left', sameTile(walk.after.player.tile, floor) && walk.record.walking.movingSamples > 0 && [1, 2].every((f) => walk.record.walking.frames.includes(f)) && !walk.after.player.moving && walk.after.player.route === null, walk.record);
  await shot('floor');

  const menu = await click(office.terminal);
  check(s, 'a click on the terminal walks beside it, faces it, and opens the model switch menu', nextTo(menu.after.player.tile, office.terminal) && menu.after.player.facing === facingTo(menu.after.player.tile, office.terminal) && menu.after.modelMenu?.open === true && menu.record.walking.movingSamples > 0, { player: menu.after.player, menu: menu.after.modelMenu?.open });
  await waitState('modelMenu.selectedModel=claude:opus');
  await waitState('modelMenu.detect=done');
  const rescan = (await readState(s)).modelMenu;
  check(s, 'the click on the terminal opens the model step, which detects agy\'s models again (12/9 D7, 12/10 第 9 點)', rescan?.step === 'model' && rescan.detect === 'done', rescan);
  await shot('terminal-menu');
  const inside = await s.page.locator('#model-switch-menu').evaluate((box) => {
    const r = box.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + 8 };
  });
  await s.page.mouse.click(inside.x, inside.y);
  await s.page.waitForTimeout(300);
  const kept = await readState(s);
  check(s, 'a click inside the open menu does nothing: it stays open and the player stays put (12/10 第 8 點)', kept.modelMenu?.open === true && sameTile(kept.player.tile, menu.after.player.tile) && kept.player.route === null, { menu: kept.modelMenu?.open, player: kept.player });
  // Above the menu, which covers the floor below the desks, and a tile the player could walk to.
  const still = await click({ x: 6, y: 3 });
  check(s, 'a click outside the open menu only closes it: no walk (12/10 第 8 點)', still.after.modelMenu?.open === false && sameTile(still.after.player.tile, menu.after.player.tile) && still.after.player.route === null && still.record.walking.movingSamples === 0, { menu: still.after.modelMenu, record: still.record });

  const board = await click(office.board[0]);
  check(s, 'a click on the workflow board walks beside it first, then opens it', office.board.some((b) => nextTo(board.after.player.tile, b)) && board.after.workflowBoard !== null && board.record.walking.movingSamples > 0, { player: board.after.player, open: board.after.workflowBoard !== null });
  await shot('board');
  await press('Escape');
  await waitState('workflowBoard=null');

  const log = await click(office.file);
  check(s, 'a click on the file icon walks beside it first, then opens the AI 找我 log', nextTo(log.after.player.tile, office.file) && log.after.logView !== null && log.record.walking.movingSamples > 0, { player: log.after.player, log: log.after.logView });
  await press('Escape');
  await waitState('logView=null');

  const hydrogen = await click(office.seats.hydrogen);
  await waitState('popup.instanceId=model:hydrogen');
  let idleCard = await cardLines();
  for (let i = 0; i < 20 && idleCard[1] !== '閒置中'; i++) {
    await s.page.waitForTimeout(100);
    idleCard = await cardLines();
  }
  check(s, 'a click on idle Hydrogen walks up to it, faces it, and its card says 閒置中', facesSeat(hydrogen.after.player, office.seats.hydrogen) && hydrogen.record.walking.movingSamples > 0 && idleCard[1] === '閒置中', { player: hydrogen.after.player, idleCard });
  await shot('idle-card');

  await emit('activity', '--model', 'grok', '--state', 'working', '--task', '查社群反應');
  await waitState('creature:grok.state=working');
  const desk = { x: office.seats.grok.x, y: office.seats.grok.y + 1 };
  const grok = await click(desk);
  await waitState('popup.instanceId=model:grok');
  const busy = (await readState(s)).popup;
  check(s, "a click on busy Grok's desk walks up to Grok, and its card shows the work", facesSeat(grok.after.player, office.seats.grok) && grok.record.walking.movingSamples > 0 && busy?.state === 'working' && busy.task === '查社群反應', { player: grok.after.player, busy });
  await shot('busy-card');

  // An arrow mid-walk: the click walk ends at once, and the arrow walks on its own.
  const from = await tile();
  await s.page.mouse.click((floor.x + 0.5) * ROW, (floor.y + 0.5) * ROW);
  // Not `wait-state:`: every step waits for the player to stand, and this walk is longer than that wait.
  await s.page.waitForFunction(() => window.__pixelOffice.state().player.moving, undefined, { polling: 'raf', timeout: 5_000 });
  const taken = await press('ArrowDown');
  check(s, 'an arrow mid-walk ends the click walk short of its goal, and the player stands facing the arrow', taken.after.player.route === null && !sameTile(taken.after.player.tile, floor) && !sameTile(taken.after.player.tile, from) && taken.after.player.facing === 'down', taken.record);
  await shot('arrow-took-over');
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

/** The card the player opens by walking up to a busy creature, or by facing an idle one, read from the DOM and from state().popup at once. */
async function inspectCard(s: Session): Promise<void> {
  const { emitHook, waitState, walkTo, shot, press } = stepsFor(s);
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

  // Up the spawn's column to the row in front of the desks, then right: passing idle Hydrogen's desk opens nothing.
  const idle = front('hydrogen');
  await walkTo('ArrowUp', 'y', idle.y);
  await walkTo('ArrowRight', 'x', idle.x);
  await waitState('popup=null');
  const none = await card();
  check(s, 'in front of idle Hydrogen, not facing it, no card opens', sameTile(none.tile, idle) && none.popup === null && none.hidden, none);
  await shot('idle-no-card');
  // Turning to it (the desk stops the step) opens its card, which says it is idle (D6).
  await press('ArrowUp');
  await waitState('popup.instanceId=model:hydrogen');
  let faced = await card();
  for (let i = 0; i < 20 && faced.lines[1] !== '閒置中'; i++) {
    await s.page.waitForTimeout(100);
    faced = await card();
  }
  check(s, 'facing idle Hydrogen opens its card, which says 閒置中 and no task', sameTile(faced.tile, idle) && !faced.hidden && faced.popup?.state === 'idle' && faced.popup.task === null && faced.lines[1] === '閒置中', faced);
  await shot('idle-card');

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
/** agy's conversation step on the demo conversations (12/8 v2): the newest first, a new one, then the project's two others. */
const AGY_ROWS = [`resume:${DEMO_AGY.recent}`, 'new', `resume:${DEMO_AGY.handoff}`, `resume:${DEMO_AGY.subfolder}`];
/** Claude Code's: the conversation in use first, a new one, the project's older one, Claude Code's own picker. */
const CLAUDE_ROWS = [`resume:${DEMO_CLAUDE.current}`, 'new', `resume:${DEMO_CLAUDE.older}`, 'resume-picker'];
const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The rows the fixture's agy-models.txt gives (12/9 第 2 點): Claude Code four ways, then every agy model, one row each with its efforts. */
const FIXTURE_MODELS = [
  ...['opus', 'sonnet', 'haiku', 'fable'].map((m) => ({ key: `claude:${m}`, efforts: ALL_EFFORTS })),
  { key: 'agy:claude-opus-5-5', efforts: ['low', 'medium', 'high'] },
  { key: 'agy:claude-sonnet-5-5', efforts: ['low', 'medium', 'high'] },
  { key: 'agy:gemini-4-neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { key: 'agy:gemini-4-carbon', efforts: ['low', 'medium', 'high'] },
  { key: 'agy:gemini-4-hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
  ...['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon'].map((id) => ({ key: `agy:${id}`, efforts: [null] })),
];
/** agy Opus's row. */
const AGY_OPUS_ROW = FIXTURE_MODELS.findIndex((m) => m.key === 'agy:claude-opus-5-5');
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
  const agyCommand = `$env:PIXEL_OFFICE_AGY_ROLE='controller'; try { agy --model claude-opus-5-5-high -i '${HANDOFF_PROMPT}' } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`;
  /** The command a launch runs, as PowerShell gets it: wt reads `\;` as a plain `;`. */
  const commandOf = (launch: Launch) => launch.plan.args.at(-1)?.replaceAll('\\;', ';');
  // 12/8 v2: demo conversations for this run's project; the conversation in use started outside it.
  const startDir = join(s.scratch.tmp, 'launched here; 起點');
  seedDemoConversations({ dataDir: app.dataDir, projectDir: project, startDir, otherDir: join(s.scratch.tmp, 'other project') });

  const launches = (): Launch[] => (existsSync(s.scratch.terminalLaunches) ? (completeJsonLines(readFileSync(s.scratch.terminalLaunches, 'utf8')) as Launch[]) : []);
  /** The fake terminal runs on its own schedule: waits up to 5 s for launch number `n`. */
  const launched = async (n: number) => {
    for (let i = 0; launches().length < n && i < 50; i++) await s.page.waitForTimeout(100);
    return launches();
  };
  const saved = () => (existsSync(controllerFile(s.scratch)) ? (JSON.parse(readFileSync(controllerFile(s.scratch), 'utf8')) as unknown) : null);
  const menuText = () => s.page.evaluate(() => document.getElementById('model-switch-menu')!.textContent ?? '');
  /** The line under the cursor. */
  const selectedLine = () => s.page.evaluate(() => document.querySelector('#model-switch-menu .selected')?.textContent ?? '');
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
  // The terminal opens the model step itself, which shows main's last list and detects again (12/10 第 9 點).
  await waitState('modelMenu.detect=done');
  await waitState('modelMenu.selectedController=claude');
  const opened = await readState(s);
  const text = await menuText();
  check(
    s,
    'Enter beside the terminal opens the model step itself and detects again: one row per model, Claude Code four ways first, every agy model after, the cursor on Claude Code Opus at Medium',
    show(opened.modelMenu) ===
      show({ open: true, step: 'model', homeItem: null, detect: 'done', selectedIndex: 0, models: FIXTURE_MODELS, selectedModel: 'claude:opus', selectedEffort: 'medium', selectedController: 'claude', selectedClaude: { model: 'opus', effort: 'medium' }, rows: [], selectedRow: null, busy: false, error: null }),
    opened.modelMenu,
  );
  const openedLine = await selectedLine();
  check(s, 'the menu names the project folder, not its path, says the list was detected again, marks Claude Code Opus as current with ◀ Medium ▶, and lists Hydrogen and an Orchestrator with one more row below', text.includes(`專案 ${basename(project)} · 已更新`) && /^▶ Claude Code · Opus +◀ Medium ▶（目前）$/.test(openedLine) && text.includes('agy · Gemini 4 Hydrogen') && text.includes('agy · Orchestrator (Carbon)') && text.includes('▼ 下面還有 1 個') && !text.includes(s.scratch.tmp), { line: openedLine, text });
  const fits = await s.page.locator('#model-switch-menu').evaluate((box) => ({ rows: box.querySelectorAll('.option, .selected').length, bottom: box.getBoundingClientRect().bottom, height: window.innerHeight, spill: box.scrollWidth > box.clientWidth }));
  check(s, 'eleven of its twelve rows show at once, inside the window, with nothing spilling sideways', fits.rows === 11 && fits.bottom <= fits.height && !fits.spill, fits);
  const menuLines = await s.page.locator('#model-switch-menu > div').allTextContents();
  check(s, 'under its title the menu says what it is for, the row below the eleven shown is counted, and Esc closes it, opened at the terminal (12/9 第 5 點, 第 2 點, 12/10 第 9 點)', menuLines[1] === MENU_ABOUT && menuLines.at(-2) === '▼ 下面還有 1 個' && menuLines.at(-1) === '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 關閉', menuLines);
  await shot('menu-open');

  await perform(s, { kind: 'focus', target: 'other' });
  await press('ArrowDown');
  await press('Enter');
  const guarded = await readState(s);
  check(s, 'with another window focused, ArrowDown and Enter leave the open menu alone and start no terminal', show(guarded.modelMenu) === show(opened.modelMenu) && launches().length === 0, guarded.modelMenu);
  await perform(s, { kind: 'focus', target: 'office' });

  for (let i = 0; i < AGY_OPUS_ROW; i++) await press('ArrowDown');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  const picked = await readState(s);
  check(s, 'in the menu ArrowDown moves only the cursor: four rows down is agy Opus 5.5, starting at High, and the player stays put', picked.modelMenu?.selectedIndex === AGY_OPUS_ROW && picked.modelMenu.selectedEffort === 'high' && sameTile(picked.player.tile, beside) && !picked.player.moving, { menu: picked.modelMenu, player: picked.player });
  // 12/9 D3: ←→ changes the effort, stops at the end, and never walks.
  await press('ArrowLeft');
  await waitState('modelMenu.selectedController=agy:claude-opus-5-5-medium');
  const medium = await readState(s);
  const mediumLine = await selectedLine();
  await shot('menu-agy-opus-medium');
  await press('ArrowRight');
  await press('ArrowRight');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  const high = await readState(s);
  const highLine = await selectedLine();
  check(
    s,
    '←→ moves agy Opus between its efforts, each its own model id, stops at High, its last, and the player stays put',
    medium.modelMenu?.selectedEffort === 'medium' && /^▶ agy · Claude Opus 5\.5 +◀ Medium ▶$/.test(mediumLine) && high.modelMenu?.selectedEffort === 'high' && /^▶ agy · Claude Opus 5\.5 +◀ High$/.test(highLine) && sameTile(high.player.tile, beside) && !high.player.moving,
    { medium: medium.modelMenu, mediumLine, high: high.modelMenu, highLine },
  );
  await shot('menu-agy-opus');

  // 12/8: Enter picks the model; a second step picks the conversation.
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  const step2 = await readState(s);
  const step2Text = await menuText();
  check(
    s,
    "Enter on agy Opus starts no terminal yet: it lists this project's conversations newest first by what the user last said, 開新對話 second, no /plan run or other project, the cursor on the newest",
    step2.modelMenu?.step === 'conversation' &&
      show(step2.modelMenu.rows) === show(AGY_ROWS) &&
      launches().length === 0 &&
      step2Text.includes(`▶ ${DEMO_SNIPPETS[DEMO_AGY.recent]}（`) &&
      step2Text.includes(' · 進行中）') &&
      step2Text.includes('開新對話（讀 STATE.md）') &&
      step2Text.includes('接手未完成的工作（') &&
      !/\/plan|別的專案|untitled|Resume/.test(step2Text),
    { menu: step2.modelMenu, text: step2Text },
  );
  await shot('menu-agy-conversations');
  await press('Escape');
  await waitState('modelMenu.step=model');
  const stepBack = await readState(s);
  check(s, 'Esc goes back to the models with the cursor still on agy Opus 5.5 High', stepBack.modelMenu?.open === true && stepBack.modelMenu.selectedController === AGY_OPUS && launches().length === 0, stepBack.modelMenu);
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  await press('ArrowDown');
  await waitState('modelMenu.selectedRow=new');

  await press('Enter');
  await waitState('modelMenu.open=false');
  await waitState(`controller=${AGY_OPUS}`);
  const first = await launched(1);
  check(s, 'Enter on 開新對話 starts one terminal in the project, running agy Opus 5.5 High with the hand-off prompt', first.length === 1 && first[0].cwd === project && first[0].plan.cwd === project && commandOf(first[0]) === agyCommand, first);
  // Each room keeps its own controller under `projects`, by folder name (12/10 第 11 點); the top level stays the fallback.
  check(s, 'the switch saves agy Opus 5.5 High in controller.json, under the project', show(saved()) === show({ controller: 'claude', projects: { [basename(project)]: { controller: AGY_OPUS } } }), saved());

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
  await waitState('modelMenu.step=home');
  const home = await readState(s);
  const homeLines = await s.page.locator('#model-switch-menu > div').allTextContents();
  check(
    s,
    'M opens the home step away from the terminal (12/10 第 9 點): 切換模型, 新增模型, 模型 hook 設定 and 使用說明, the cursor on 切換模型, no list asked for yet',
    home.modelMenu?.homeItem === 'model' && home.modelMenu.models.length === 0 && show(homeLines) === show(['選單', '選一項，Enter 進入', '▶ 切換模型', '  新增模型（登入 Claude、Gemini、ChatGPT、Grok）', '  模型 hook 設定', '  使用說明', '↑↓ 選擇 · Enter 進入 · Esc 關閉']),
    { menu: home.modelMenu, lines: homeLines },
  );
  await shot('menu-home');
  await press('Enter');
  await waitState('modelMenu.detect=done');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  const reopened = await readState(s);
  const reopenedLine = await selectedLine();
  const reopenedHint = (await s.page.locator('#model-switch-menu > div').allTextContents()).at(-1);
  check(s, 'Enter on 切換模型 opens the model step, detects again, with the cursor on agy Opus 5.5 High, now current, and Esc goes back home', reopened.modelMenu?.selectedIndex === AGY_OPUS_ROW && !sameTile(reopened.player.tile, beside) && /^▶ agy · Claude Opus 5\.5 +◀ High +（目前）$/.test(reopenedLine) && reopenedHint === '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 返回', { menu: reopened.modelMenu, player: reopened.player, line: reopenedLine, hint: reopenedHint });
  for (let i = 0; i < AGY_OPUS_ROW; i++) await press('ArrowUp');
  await waitState('modelMenu.selectedController=claude');
  await press('ArrowRight');
  await waitState('modelMenu.selectedEffort=high');
  await shot('menu-claude-opus-high');
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${CLAUDE_ROWS[0]}`);
  const claudeRows = await readState(s);
  const claudeText = await menuText();
  check(
    s,
    "Claude Code Opus at High: its step lists the conversation in use first (it started outside the project), a new one, the project's older one and Claude's own list, the cursor on the one in use",
    show(claudeRows.modelMenu?.rows) === show(CLAUDE_ROWS) && claudeText.includes('Claude Code · Opus · High · 選擇對話') && claudeText.includes(`▶ ${DEMO_SNIPPETS[DEMO_CLAUDE.current]}（`) && claudeText.includes(DEMO_SNIPPETS[DEMO_CLAUDE.older]) && claudeText.includes('從 Claude 的對話清單挑…'),
    { menu: claudeRows.modelMenu, text: claudeText },
  );
  await shot('menu-claude-conversations');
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
    'terminal-launches.jsonl holds exactly two launches: agy Opus in the project, then Claude Code as Opus at High resuming the conversation in use by id (the stand-in command) in the folder it started in',
    both.length === 2 &&
      both[0].cwd === project &&
      both[0].plan.cwd === project &&
      commandOf(both[0]) === agyCommand &&
      both[1].cwd === startDir &&
      both[1].plan.cwd === startDir &&
      both[1].plan.args.at(-1) === `${s.scratch.env.PIXEL_OFFICE_CLAUDE_CMD} --model opus --effort high --resume ${DEMO_CLAUDE.current}`,
    both,
  );
  check(s, 'controller.json says claude for the project, with Opus at High', show(saved()) === show({ controller: 'claude', projects: { [basename(project)]: { controller: 'claude', claude: { model: 'opus', effort: 'high' } } } }), saved());

  // M5: Opus running out under Claude Code offers agy's Opus; a click on the banner opens the menu on it.
  await emit('quota', '--model', 'opus', '--used', '100');
  await waitState('banner.offersSwitch=true');
  const out = await readState(s);
  const hint = await s.page.evaluate(() => document.querySelector('#find-me-banner .hint')?.textContent ?? null);
  check(s, "Opus running out under Claude Code: the banner offers agy Opus, with a hint line", out.banner?.model === 'opus' && out.banner.summary === '額度用完了，可以改用 agy Opus' && hint === '點這裡（或按 M）打開切換選單', { banner: out.banner, hint });
  await s.page.locator('#find-me-banner').click();
  await waitState('modelMenu.open=true');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  check(s, 'a click on that banner opens the menu with agy Opus 5.5 High picked, and starts no terminal', (await launched(2)).length === 2, launches());
  await shot('quota-out-menu');
  await press('Escape');
  await waitState('modelMenu.open=false');
  check(s, 'Esc closes it with the controller still Claude Code and no third launch', (await readState(s)).controller === 'claude' && launches().length === 2, launches());

  // 12/8: resume an older agy conversation of this project by its id.
  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  for (let i = 0; i < 2; i++) await press('ArrowDown');
  await waitState(`modelMenu.selectedRow=resume:${DEMO_AGY.handoff}`);
  await shot('menu-agy-older');
  await press('Enter');
  await waitState('modelMenu.open=false');
  await waitState(`controller=${AGY_OPUS}`);
  const third = await launched(3);
  check(s, 'picking an older conversation starts a third terminal in the project running agy with --conversation and its id, and no prompt', third.length === 3 && third[2].cwd === project && commandOf(third[2]) === `$env:PIXEL_OFFICE_AGY_ROLE='controller'; try { agy --model claude-opus-5-5-high --conversation ${DEMO_AGY.handoff} } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`, third[2]);
  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  await press('m');
  await waitState('modelMenu.open=false');
  check(s, 'M closes the menu from the conversation step and starts nothing', launches().length === 3, launches());

  // 12/10 第 8 點: a click outside the menu closes it from the conversation step, and does nothing else.
  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  const standing = await tile();
  const outside = await perform(s, { kind: 'click', tile: { x: 6, y: 3 } });
  check(s, 'a click on the floor outside the menu closes it from the conversation step, and neither walks nor starts anything', outside.after.modelMenu?.open === false && sameTile(outside.after.player.tile, standing) && outside.after.player.route === null && outside.record.walking.movingSamples === 0 && launches().length === 3, { menu: outside.after.modelMenu, player: outside.after.player, launches: launches().length });
  await shot('menu-closed-by-click');

  // 12/9 第 5 點, 12/10 第 9 點: 「使用說明」 on the home step opens the tutorial (12/10 第 7 點), whose last page opens
  // the file cabinet on its manual.
  await press('m');
  await waitState('modelMenu.step=home');
  await press('ArrowUp');
  await waitState('modelMenu.homeItem=help');
  const onHelp = await readState(s);
  const helpLines = await s.page.locator('#model-switch-menu > div').allTextContents();
  check(s, 'ArrowUp on the home step wraps to 「使用說明」, and no model is listed', onHelp.modelMenu?.step === 'home' && onHelp.modelMenu.selectedController === null && show(helpLines.slice(-2)) === show(['▶ 使用說明', '↑↓ 選擇 · Enter 進入 · Esc 關閉']), { menu: onHelp.modelMenu, lines: helpLines.slice(-2) });
  await shot('menu-help-row');
  await press('Enter');
  await waitState('modelMenu.open=false');
  await waitState('tutorial.page=1');
  check(s, 'Enter on 「使用說明」 closes the menu and opens the tutorial on its first page', (await readState(s)).tutorial?.id === 'welcome', (await readState(s)).tutorial);
  for (let i = 1; i < TUTORIAL_PAGE_IDS.length; i++) await press('ArrowRight');
  await waitState(`tutorial.page=${TUTORIAL_PAGE_IDS.length}`);
  await press('Enter');
  await waitState('cabinet.tab=manual');
  const manual = await readState(s);
  check(s, "Enter on the tutorial's last page closes it and opens the file cabinet on the manual, with no launch and the controller unchanged", manual.tutorial === null && manual.cabinet?.viewingId === null && manual.cabinet.selectedId === 'walking' && manual.cabinet.itemCount === MANUAL_CHAPTER_IDS.length && launches().length === 3 && manual.controller === AGY_OPUS, { tutorial: manual.tutorial, cabinet: manual.cabinet, controller: manual.controller, launches: launches().length });
  await shot('help-manual');
  await press('Escape');
  await waitState('cabinet=null');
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
  check(s, 'the app runs isolated, and nothing reached the player yet', isolated && show(start.notifications) === show({ tier1: 0, tier2: 0, toast: 0, sound: 0, lastSound: null }) && start.banner === null, { isolated, notifications: start.notifications, banner: start.banner });

  await emitHook('opus-stop');
  await waitState('creature:opus.visit=going');
  // Four tiles out of about ten: far enough from the seat that the screenshot shows it on its way.
  const away = (c: CreatureDump) => Math.abs(c.tile.x - office.seats.opus.x) + Math.abs(c.tile.y - office.seats.opus.y);
  const leaving = await until(s, async () => creatureOf(await readState(s), 'opus'), (c) => away(c) >= 4);
  check(s, 'an Opus Stop with no background tasks sends Opus off its seat toward the player, waiting for the reply and silent on the way', away(leaving) >= 4 && leaving.visit === 'going' && leaving.speech === null && leaving.state === 'waiting_user' && leaving.bubble === '!' && leaving.task === '等你回覆', leaving);
  await shot('opus-walking');

  await waitState('creature:opus.visit=talking', VISIT_MS);
  const [talking, onScreen, counted] = [await readState(s), await screen(), await sideEffects(s)];
  const opus = creatureOf(talking, 'opus');
  check(s, 'Opus stands next to the player, faces them and says 找你！, on screen too', nextTo(opus.tile, player) && opus.facing === facingTo(opus.tile, player) && opus.speech === '找你！' && show(onScreen.speech) === show(['找你！']), { opus, speech: onScreen.speech });
  check(s, 'the banner shows Koru：這輪做完了', show(talking.banner) === show({ model: 'opus', summary: '這輪做完了', offersSwitch: false, offersWorkflow: false, offersRoom: null }) && !onScreen.banner.hidden && onScreen.banner.text === 'Koru：這輪做完了', { banner: talking.banner, dom: onScreen.banner });
  check(s, 'the call counts once as Tier 1 with a toast and a sound', show(talking.notifications) === show({ tier1: 1, tier2: 0, toast: 1, sound: 1, lastSound: 'default' }), talking.notifications);
  check(s, 'isolated: no real toast, and the one sound played at volume 0', counted.realToasts === 0 && counted.plays.length === 1 && counted.plays[0].volume === 0 && counted.plays[0].src.endsWith('/sfx/find-me.wav'), counted);
  await shot('opus-talking');

  await waitState('creature:opus.visit=seated', VISIT_MS);
  const [home, homeScreen] = [await readState(s), await screen()];
  const opusHome = creatureOf(home, 'opus');
  check(s, 'after the talk Opus is back on its seat facing down with the ! waiting cue, the speech bubble and the banner gone', sameTile(opusHome.tile, office.seats.opus) && opusHome.facing === 'down' && opusHome.speech === null && opusHome.state === 'waiting_user' && opusHome.bubble === '!' && opusHome.task === '等你回覆' && home.banner === null && homeScreen.banner.hidden && homeScreen.speech.length === 0, { opus: opusHome, banner: home.banner, dom: homeScreen });

  await emitHook('grok-call');
  await waitState('creature:grok.state=working');
  const opusNext = creatureOf(await readState(s), 'opus');
  check(s, "the session's next tool call clears Opus's waiting ! cue", opusNext.state === 'delegating' && opusNext.bubble === null, opusNext);
  await emitHook('grok-done');
  await waitState('creature:grok.visit=talking', VISIT_MS);
  const [grokTalk, grokScreen, grokEffects] = [await readState(s), await screen(), await sideEffects(s)];
  const grok = creatureOf(grokTalk, 'grok');
  check(s, 'a finished grok call walks Grok over to say 做完了！', nextTo(grok.tile, player) && grok.facing === facingTo(grok.tile, player) && grok.speech === '做完了！' && show(grokScreen.speech) === show(['做完了！']), { grok, speech: grokScreen.speech });
  check(s, 'Tier 2 grows; toast, sound and banner stay as they were', show(grokTalk.notifications) === show({ tier1: 1, tier2: 1, toast: 1, sound: 1, lastSound: 'default' }) && grokTalk.banner === null && grokScreen.banner.hidden && grokEffects.plays.length === 1 && grokEffects.realToasts === 0, { notifications: grokTalk.notifications, banner: grokTalk.banner, effects: grokEffects });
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
  check(s, 'Esc closes the log; the counters never moved again', closed.log.hidden && sameTile(end.player.tile, beside) && show(end.notifications) === show({ tier1: 1, tier2: 1, toast: 1, sound: 1, lastSound: 'default' }), { hidden: closed.log.hidden, player: end.player, notifications: end.notifications });
}

const SECRET = 'SECRET_PLUGIN_BODY_MUST_NOT_APPEAR';

/** What the cabinet says it is for, under its title (12/9 第 5 點). */
const CABINET_ABOUT = '看 Claude Code 的設定檔、技能，和辦公室的使用說明（只能看，不能改）';
/** What the model switch menu says it is for, under its title. */
const MENU_ABOUT = '選一個模型，開新的終端機接手目前的工作';

/** The read-only file cabinet: three tabs of files, a skill read with its ~ path, back with the row kept, a plugin skill by name only, and the manual. */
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
  check(s, 'under its title the cabinet says what it is for, and its tabs end with 使用說明', first.lines[1] === CABINET_ABOUT && first.lines[2] === '【CLAUDE.md】  技能  外掛技能  使用說明', first.lines.slice(0, 3));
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
  // 12/9 第 5 點: the manual, the last tab, is fixed text: Enter reads a chapter at once.
  await key('ArrowRight');
  await waitState('cabinet.tab=manual');
  const chapters = await box();
  check(s, '→ once more shows the manual: every chapter by its title and summary, 怎麼走路 first', (await readState(s)).cabinet?.itemCount === MANUAL_CHAPTER_IDS.length && chapters.rows.length === MANUAL_CHAPTER_IDS.length && chapters.rows[0] === '▶ 怎麼走路 · 方向鍵和滑鼠' && chapters.rows.at(-1)!.startsWith('  常見問題 · '), chapters.rows);
  await shot('tab-manual');
  await key('ArrowDown');
  await waitState('cabinet.selectedId=objects');
  await key('Enter');
  await waitState('cabinet.viewingId=objects');
  const chapter = await box();
  check(s, 'Enter on 辦公室裡的東西 reads it: its title, the objects and their keys, and the scroll hint', chapter.lines[0] === '辦公室裡的東西' && chapter.text.includes('終端機') && chapter.text.includes('按 M') && chapter.text.includes('檔案櫃') && chapter.lines.at(-1) === '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單', chapter.lines);
  await shot('reading-manual');
  await key('Escape');
  await waitState('cabinet.viewingId=null');
  const backToChapters = await readState(s);
  check(s, 'Esc goes back to the chapters with 辦公室裡的東西 still selected', backToChapters.cabinet?.tab === 'manual' && backToChapters.cabinet.selectedId === 'objects', backToChapters.cabinet);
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

// ---- M4: desks, idle, subagents, projects ------------------------------------------------------

/** The window draws the office at 3x: one map pixel is 3 CSS pixels. */
const ZOOM = 3;
const ROW = TILE_SIZE * ZOOM;
/** The five desks with the heads above them, at 3x. */
const DESKS_CLOSEUP = { x: 180, y: 140, width: 720, height: 160 };
/** The pantry and its counter, top left, at 3x. */
const PANTRY_CLOSEUP = { x: 0, y: 0, width: 6 * ROW, height: 5 * ROW };
const hex = (rgb: number) => `#${rgb.toString(16).padStart(6, '0')}`;

/** The RGB on screen at a CSS pixel, from a one-pixel screenshot. */
const pixelAt = async (s: Session, at: { x: number; y: number }) => onePixelRgb(await s.page.screenshot({ clip: { ...at, width: 1, height: 1 }, scale: 'css' }));
/** The middle of the screen of the monitor on the desk below `seat` (M4 D2). */
const screenOf = (seat: Tile) => ({ x: (seat.x * TILE_SIZE + 7) * ZOOM + 1, y: ((seat.y + 1) * TILE_SIZE + 11) * ZOOM + 1 });

/** Waits for `who`'s monitor to be `color` in the dump, then reads that colour off the monitor on its desk. One check for both. */
async function glows(s: Session, who: CreatureSelector, color: MonitorColor, why: string): Promise<void> {
  await stepsFor(s).waitState(`creature:${who}.monitorColor=${color}`);
  const seat = creatureIn(await readState(s), who)!.seat!;
  // The canvas draws the snapshot on its next frame: give it a moment.
  const pixel = await until(s, () => pixelAt(s, screenOf(seat)), (p) => p === MONITOR_SCREEN[color], 3_000);
  check(s, `${why}: ${who}'s monitor is ${color}, in the dump and on the desk below ${seat.x},${seat.y}`, pixel === MONITOR_SCREEN[color], { seat, pixel: hex(pixel), want: hex(MONITOR_SCREEN[color]) });
}

/** Where one creature stood in one trace sample. */
interface Spot { visit: VisitState; idle: IdleMode; facing: Facing; tile: Tile }
interface TraceSample { player: Tile; creatures: Record<string, Spot> }

/**
 * Samples the player and every creature every 50 ms, page-side and read-only, for steps too short to catch by
 * polling the state: the door tile a subagent shows for one step, the first tile a visitor leaves from.
 */
const startTrace = (s: Session) =>
  s.page.evaluate(() => {
    const trace: TraceSample[] = [];
    (window as unknown as { __verifyTrace: TraceSample[] }).__verifyTrace = trace;
    window.setInterval(() => {
      const { player, creatures } = window.__pixelOffice.state();
      trace.push({ player: player.tile, creatures: Object.fromEntries(creatures.map((c) => [c.instanceId, { visit: c.visit, idle: c.idle, facing: c.facing, tile: c.tile }])) });
    }, 50);
  });
const readTrace = (s: Session) => s.page.evaluate(() => (window as unknown as { __verifyTrace: TraceSample[] }).__verifyTrace);

/** One creature's spots in the trace with repeats dropped; null while it is not in the dump. */
function pathOf(trace: TraceSample[], key: string): (Spot | null)[] {
  const out: (Spot | null)[] = [];
  for (const sample of trace) {
    const spot = sample.creatures[key] ?? null;
    if (out.length === 0 || show(out.at(-1)) !== show(spot)) out.push(spot);
  }
  return out;
}
const spotText = (p: Spot | null) => (p === null ? 'gone' : `${p.visit}${p.idle === 'none' ? '' : `/${p.idle}`}@${p.tile.x},${p.tile.y}:${p.facing}`);
/** Every sample in which a creature stood on the player's tile. */
const onThePlayer = (trace: TraceSample[]) => trace.flatMap((t) => Object.entries(t.creatures).filter(([, c]) => sameTile(c.tile, t.player)).map(([key, c]) => `${key}@${c.tile.x},${c.tile.y}`));

/** What the toast and sound guards saw over the whole run. */
async function quiet(s: Session): Promise<void> {
  const seen = await sideEffects(s);
  check(s, 'isolated: no real toast, and every sound played at volume 0', seen.realToasts === 0 && seen.plays.every((p) => p.volume === 0), seen);
}

/** Hydrogen's five finished tasks, oldest first, for its card's 上次 and 更早 rows. */
const HYDROGEN_DONE = ['A：整理測試清單', 'B：補單元測試', 'C：修型別錯誤', 'D：更新 README', 'E：整理這次的 diff'];
const HYDROGEN_TASK = 'Piko：檢查測試結果';
/** A subagent on each guest seat, and the tool it runs. */
const GUEST_TOOLS: { agentId: string; tool: string; input: Record<string, unknown>; color: MonitorColor }[] = [
  { agentId: 'agent-desk-bash', tool: 'Bash', input: { command: 'git status', description: '看工作區狀態' }, color: 'orange' },
  { agentId: 'agent-desk-edit', tool: 'Edit', input: { file_path: 'src/office.ts', old_string: 'a', new_string: 'b' }, color: 'blue' },
  { agentId: 'agent-desk-read', tool: 'Read', input: { file_path: 'README.md' }, color: 'cyan' },
];

/** The monitor on every desk glows by what its creature does, in the dump and on screen; then a busy creature's card. */
async function deskMonitor(s: Session): Promise<void> {
  const { emit, hook, waitState, walkTo, shot } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const monitors = async () => Object.fromEntries((await readState(s)).creatures.map((c) => [c.instanceId, c.monitorColor]));

  const start = await monitors();
  check(s, 'with everyone idle every monitor is off', show(start) === show(Object.fromEntries(MODEL_IDS.map((id) => [`model:${id}`, 'off']))), start);
  for (const id of MODEL_IDS) await glows(s, id, 'off', 'idle');
  await shot('all-off', DESKS_CLOSEUP);

  // Finished work for Hydrogen's card: each pair of activity lines ends one task.
  for (const task of HYDROGEN_DONE) {
    await emit('activity', '--model', 'hydrogen', '--state', 'working', '--task', task);
    await emit('activity', '--model', 'hydrogen', '--state', 'idle', '--task', task);
  }

  // Three subagents on the guest seats, each lighting its own guest desk by its own tool.
  for (const g of GUEST_TOOLS) await hook(`${g.agentId} SubagentStart`, subagentStart(g.agentId, 'Explore'));
  for (const [i, g] of GUEST_TOOLS.entries()) {
    await waitState(`creature:subagent:${g.agentId}.visit=seated`, 15_000);
    await waitState(`creature:subagent:${g.agentId}.tile=${show(office.guestSeats[i])}`);
  }
  for (const g of GUEST_TOOLS) {
    await hook(`${g.agentId} ${g.tool}`, preToolUse(g.tool, g.input, `toolu_desk_${g.tool}`, { agent_id: g.agentId, agent_type: 'Explore' }));
    await glows(s, `subagent:${g.agentId}`, g.color, `a subagent's ${g.tool}`);
  }

  await hook('opus mcp__demo__lookup', preToolUse('mcp__demo__lookup', { query: 'office' }, 'toolu_desk_mcp'));
  await waitState('creature:opus.state=working');
  await glows(s, 'opus', 'white', 'a tool in no group');
  // A test run is Bash, but verifying wins over the tool.
  await hook('opus Bash npx vitest run', preToolUse('Bash', { command: 'npx vitest run' }, 'toolu_desk_vitest'));
  await waitState('creature:opus.state=verifying');
  await glows(s, 'opus', 'green', 'verifying through Bash');
  await emit('activity', '--model', 'neon', '--state', 'verifying', '--task', '跑單元測試');
  await glows(s, 'neon', 'green', 'verifying');
  // An agy -p call: Opus delegates, and Hydrogen works on it with no tool of its own.
  await hook('opus Bash agy -p hydrogen', preToolUse('Bash', { command: 'agy -p "check the tests" --model gemini-4-hydrogen-high', description: HYDROGEN_TASK }, 'toolu_desk_agy'));
  await waitState('creature:opus.state=delegating');
  await glows(s, 'opus', 'purple', 'delegating through Bash, an agy -p call');
  await waitState('creature:hydrogen.state=working');
  await glows(s, 'hydrogen', 'white', 'the delegate, working with no tool');

  const all = await monitors();
  const want = { 'model:opus': 'purple', 'model:neon': 'green', 'model:hydrogen': 'white', 'model:grok': 'off', 'model:sonnet': 'off', ...Object.fromEntries(GUEST_TOOLS.map((g) => [`subagent:${g.agentId}`, g.color])) };
  check(s, 'all seven colours at once: purple, green, white, off and off on the five desks; orange, blue and cyan on the guest desks', show(all) === show(want), all);
  await shot('desks-glowing');
  await shot('desks-closeup', DESKS_CLOSEUP);

  // Hydrogen's card: across its desk, from a tile no guest seat touches.
  const front = { x: office.seats.hydrogen.x, y: office.seats.hydrogen.y + 2 };
  await walkTo('ArrowUp', 'y', front.y);
  await walkTo('ArrowRight', 'x', front.x);
  await waitState('popup.instanceId=model:hydrogen');
  const card = () =>
    s.page.evaluate(() => {
      const el = document.getElementById('inspect-popup')!;
      return { popup: window.__pixelOffice.state().popup, hidden: el.hidden, lines: [...el.children].map((c) => c.textContent ?? '') };
    });
  const open = await until(s, card, (c) => c.popup !== null && show(c.lines) === show(popupLines(c.popup, 'Piko')), 2_000);
  const earlier = open.lines.slice(open.lines.indexOf('更早') + 1);
  const done = HYDROGEN_DONE.toReversed();
  check(s, "Hydrogen's card is line for line what state().popup says", !open.hidden && open.popup !== null && show(open.lines) === show(popupLines(open.popup, 'Piko')), open);
  check(
    s,
    'the card shows the task, 專案：demo-office, 上次 for the newest result and four 更早 rows as HH:mm 完成 · task, newest first',
    open.lines[2] === HYDROGEN_TASK &&
      open.lines[3] === '專案：demo-office' &&
      open.popup?.project === 'demo-office' &&
      show(open.popup.history.map((h) => [h.outcome, h.summary])) === show(done.map((t) => ['done', t])) &&
      open.lines.includes(`上次 完成 · ${done[0]}`) &&
      earlier.length === 4 &&
      earlier.every((line, i) => new RegExp(`^\\d\\d:\\d\\d 完成 · ${done[i + 1]}$`).test(line)),
    open.lines,
  );
  await shot('hydrogen-card');

  await walkTo('ArrowDown', 'y', front.y + 2);
  await waitState('popup=null');
  await emit('activity', '--model', 'opus', '--state', 'idle', '--task', '休息');
  await glows(s, 'opus', 'off', 'idle again');
  await quiet(s);
}

/** Seed 6 rolls in seat order: the pantry, doze, the pantry, doze, the pantry. */
const SEED_6: Readonly<Record<ModelId, IdleMode>> = { opus: 'at_pantry', neon: 'dozing', hydrogen: 'at_pantry', grok: 'dozing', sonnet: 'at_pantry' };
const ZZZ_WHITE = 0xfffaf0;

/**
 * The `zzz` over the head of the creature at `seat`, read off the screen: the big z's top bar (white) and the plate
 * beside it (dark). It is drawn centered on the seat, its bottom row one pixel above the head.
 */
async function zzzOver(s: Session, seat: Tile): Promise<boolean> {
  const left = seat.x * TILE_SIZE + TILE_SIZE / 2 - ZZZ[0].length / 2;
  const top = seat.y * TILE_SIZE - ZZZ.length - 1;
  const at = (col: number, row: number) => pixelAt(s, { x: (left + col) * ZOOM + 1, y: (top + row) * ZOOM + 1 });
  return (await at(8, 1)) === ZZZ_WHITE && (await at(2, 1)) !== ZZZ_WHITE && (await at(2, 3)) === ZZZ_WHITE;
}

/** Idle creatures doze or take tea, only a seated one blocks the player, and work or a call brings them back. */
async function idle(s: Session): Promise<void> {
  const { press, emit, waitState, shot, tile, wait, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const args = await s.page.evaluate(() => window.pixelApi.idleArgs);
  if (show(args) !== show([`--pixel-office-idle-ms=${IDLE_MS}`, `--pixel-office-idle-seed=${IDLE_SEED}`])) {
    throw new Error(`idle needs its threshold and seed: ${SKILL} app --journey idle --idle-ms ${IDLE_MS} --idle-seed ${IDLE_SEED} (the app got ${show(args)})`);
  }
  const isPantry = (t: Tile) => office.pantry.some((p) => sameTile(p, t));
  const zzzWhile = (seat: Tile, want: boolean) => until(s, () => zzzOver(s, seat), (z) => z === want, 3_000);
  await startTrace(s);

  for (const id of MODEL_IDS) await waitState(`creature:${id}.idle=${SEED_6[id]}`, 15_000);
  const settled = await readState(s);
  const inPantry = settled.creatures.filter((c) => c.idle === 'at_pantry');
  check(
    s,
    'seed 6: Opus, Hydrogen and Sonnet stand in the pantry, one per tile along the counter, facing up',
    show(inPantry.map((c) => c.id)) === show(['opus', 'hydrogen', 'sonnet']) && show(inPantry.map((c) => c.tile)) === show(office.pantry.slice(0, 3)) && inPantry.every((c) => c.visit === 'seated' && c.facing === 'up'),
    inPantry,
  );
  const empty = await Promise.all(inPantry.map(async (c) => ({ id: c.id, zzz: await zzzOver(s, office.seats[c.id]) })));
  check(s, 'no zzz over their empty seats', empty.every((e) => !e.zzz), empty);
  const dozers = settled.creatures.filter((c) => c.idle === 'dozing');
  const zzz = [];
  for (const c of dozers) zzz.push({ id: c.id, zzz: await zzzWhile(office.seats[c.id], true) });
  check(
    s,
    'Neon and Grok doze on their seats facing down, a zzz over each head on screen',
    show(dozers.map((c) => c.id)) === show(['neon', 'grok']) && dozers.every((c) => c.visit === 'seated' && c.facing === 'down' && sameTile(c.tile, office.seats[c.id])) && zzz.every((z) => z.zzz),
    { dozers, zzz },
  );
  await shot('dozing-zzz', DESKS_CLOSEUP);
  await shot('pantry-facing-counter', PANTRY_CLOSEUP);
  await shot('office-idle');

  await walkTo('ArrowUp', 'y', office.seats.neon.y);
  const blocked = await press('ArrowLeft');
  check(s, "dozing Neon's seat blocks the player", sameTile(blocked.after.player.tile, { x: office.seats.neon.x + 1, y: office.seats.neon.y }) && blocked.after.player.facing === 'left' && blocked.record.walking.movingSamples === 0, blocked.record);
  await walkTo('ArrowRight', 'x', office.seats.hydrogen.x);
  check(s, "the player walks onto Hydrogen's empty seat", sameTile(await tile(), office.seats.hydrogen), await tile());

  await emit('activity', '--model', 'neon', '--state', 'working', '--task', '醒來工作');
  await emit('activity', '--model', 'hydrogen', '--state', 'working', '--task', '回座工作');
  await waitState('creature:neon.idle=none');
  const woke = creatureOf(await readState(s), 'neon');
  const zzzLeft = await zzzWhile(office.seats.neon, false);
  check(s, 'new work wakes Neon at once: working on its seat facing down, the zzz gone', woke.state === 'working' && sameTile(woke.tile, office.seats.neon) && woke.facing === 'down' && !zzzLeft, woke);
  await waitState('creature:hydrogen.idle=returning');
  await wait(1_500);
  const held = await readState(s);
  const others = Object.fromEntries(held.creatures.map((c) => [c.id, c.idle]));
  check(
    s,
    'Hydrogen heads back but waits in the pantry while the player stands on its seat; Grok dozes on, Opus and Sonnet stay in the pantry',
    creatureOf(held, 'hydrogen').idle === 'returning' && isPantry(creatureOf(held, 'hydrogen').tile) && others.grok === 'dozing' && others.opus === 'at_pantry' && others.sonnet === 'at_pantry',
    { hydrogen: creatureOf(held, 'hydrogen'), idle: others },
  );

  await press('ArrowRight');
  const onTheWay = await until(s, async () => creatureOf(await readState(s), 'hydrogen'), (c) => c.idle === 'returning' && !isPantry(c.tile) && !sameTile(c.tile, office.seats.hydrogen));
  await shot('walking-back');
  await waitState('creature:hydrogen.idle=none', 10_000);
  const sat = creatureOf(await readState(s), 'hydrogen');
  const bump = await press('ArrowLeft');
  check(
    s,
    'once the player steps off, Hydrogen walks back from the pantry, sits facing down, and blocks its seat again',
    onTheWay.idle === 'returning' && !isPantry(onTheWay.tile) && sat.visit === 'seated' && sameTile(sat.tile, office.seats.hydrogen) && sat.facing === 'down' && bump.record.walking.movingSamples === 0,
    { onTheWay, sat, bump: bump.record },
  );

  // An 「AI 找我」 call to Opus in the pantry, with the player back on the spawn tile.
  await walkTo('ArrowDown', 'y', office.spawn.y);
  await walkTo('ArrowLeft', 'x', office.spawn.x);
  const from = creatureOf(await readState(s), 'opus');
  await emit('notify', '--model', 'opus', '--summary', '來找你');
  await waitState('creature:opus.visit=going');
  await until(s, async () => creatureOf(await readState(s), 'opus'), (c) => c.visit === 'going' && c.tile.y >= 5);
  await shot('pantry-to-player');
  await waitState('creature:opus.visit=talking', VISIT_MS);
  const talking = creatureOf(await readState(s), 'opus');
  check(s, 'Opus stands next to the player and says 找你！', nextTo(talking.tile, office.spawn) && talking.speech === '找你！', talking);
  await shot('opus-talking');
  // Once on its seat it may idle again 1.5 s later: poll for the moment it sits, not for the end state.
  const home = await until(s, async () => creatureOf(await readState(s), 'opus'), (c) => c.visit === 'seated' && sameTile(c.tile, office.seats.opus), VISIT_MS);
  check(s, 'after the talk Opus walks back to its own seat, not the pantry, and sits facing down', home.visit === 'seated' && home.idle === 'none' && sameTile(home.tile, office.seats.opus) && home.facing === 'down', home);
  const trace = await readTrace(s);
  const path = pathOf(trace, 'model:opus');
  const going = path.findIndex((p) => p?.visit === 'going');
  const talked = path.findIndex((p) => p?.visit === 'talking');
  const first = path[going];
  check(
    s,
    'the call walks Opus straight from the pantry tile it stood on, never by way of its seat',
    from.idle === 'at_pantry' && going > 0 && path[going - 1]?.idle === 'at_pantry' && sameTile(path[going - 1]!.tile, from.tile) && first !== null && nextTo(first.tile, from.tile) && first.idle === 'none' && talked > going && !path.slice(going, talked).some((p) => p !== null && sameTile(p.tile, office.seats.opus)),
    { samples: trace.length, path: path.map(spotText) },
  );
  check(s, 'no creature ever stood on the player', onThePlayer(trace).length === 0, onThePlayer(trace));
  await quiet(s);
}

/** Subagents walk in at a door to the guest seats, then a waiting tile; one done reports and leaves; one timed out just leaves. */
async function subagents(s: Session): Promise<void> {
  const { hook, waitState, shot, wait } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const [G1, G2, G3] = office.guestSeats;
  const W = office.waitingTiles;
  const ids = ['agent-sub-1', 'agent-sub-2', 'agent-sub-3', 'agent-sub-4'];
  const key = (id: string) => `subagent:${id}` as const;
  const isDoor = (t: Tile) => office.doors.some((d) => sameTile(d, t));
  const atDoor = (p: Spot | null | undefined) => p != null && isDoor(p.tile);
  /** The trace once it has caught up with `last`, which the state already shows. */
  const traceTo = (id: string, last: (p: Spot | null) => boolean) => until(s, () => readTrace(s), (t) => last(pathOf(t, key(id)).at(-1) ?? null), 5_000);
  /**
   * A guest desk stays dark, in the dump and on screen, until its subagent sits there (M4 D2); read while it still
   * walks. Dark is the guest desk's own monitor drawn `off`, so a missing or covered monitor fails too.
   */
  const darkUntilSeated = async (id: string, seat: Tile, why: string) => {
    const off = MONITOR_SCREEN.off;
    const pixel = await until(s, () => pixelAt(s, screenOf(seat)), (rgb) => rgb === off, 3_000);
    const c = creatureIn(await readState(s), key(id));
    check(
      s,
      `${why}: the guest desk below ${seat.x},${seat.y} stays dark while its subagent walks to it`,
      c !== undefined && c.visit === 'returning' && !sameTile(c.tile, seat) && c.monitorColor === null && pixel === off,
      { subagent: c && { tile: c.tile, visit: c.visit, monitorColor: c.monitorColor }, pixel: hex(pixel), want: hex(off) },
    );
  };
  const player = (await readState(s)).player.tile;
  await startTrace(s);

  await hook(`${ids[0]} SubagentStart`, subagentStart(ids[0], 'Explore'));
  await until(s, async () => creatureIn(await readState(s), key(ids[0])), (c) => c !== undefined && c.visit === 'returning' && !isDoor(c.tile));
  await shot('walking-in');
  await darkUntilSeated(ids[0], G1, 'walking in from a door');
  await waitState(`creature:${key(ids[0])}.visit=seated`, 15_000);
  const first = pathOf(await traceTo(ids[0], (p) => p !== null && sameTile(p.tile, G1)), key(ids[0]));
  check(s, 'a subagent start brings its own creature in: first seen on a door tile, it walks to the first guest seat', first[0] === null && first[1]?.visit === 'returning' && atDoor(first[1]) && first.at(-1)?.visit === 'seated' && sameTile(first.at(-1)!.tile, G1), first.map(spotText));

  for (const id of ids.slice(1)) await hook(`${id} SubagentStart`, subagentStart(id, 'Explore'));
  const tools: [string, Record<string, unknown>][] = [
    ['Bash', { command: 'ls src' }],
    ['Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }],
    ['Read', { file_path: 'src/b.ts' }],
    ['Grep', { pattern: 'todo' }],
  ];
  for (const [i, [tool, input]] of tools.entries()) await hook(`${ids[i]} ${tool}`, preToolUse(tool, input, `toolu_sub_${i + 1}`, { agent_id: ids[i], agent_type: 'Explore' }));
  for (const id of ids.slice(1)) await waitState(`creature:${key(id)}.visit=seated`, 15_000);
  const full = await readState(s);
  const [one, two, three, four] = ids.map((id) => creatureIn(full, key(id))!);
  check(
    s,
    'three sit on the guest seats left to right, the fourth on the first waiting tile with no monitor; Melo stays model:sonnet at desk 5',
    sameTile(one.tile, G1) && sameTile(two.tile, G2) && sameTile(three.tile, G3) && sameTile(four.tile, W[0]) && sameTile(four.seat!, W[0]) && four.monitorColor === null &&
      show(full.creatures.map((c) => c.instanceId)) === show([...MODEL_IDS.map((id) => `model:${id}`), ...ids.map(key)]) && full.offstageSubagents === 0 &&
      creatureOf(full, 'sonnet').instanceId === 'model:sonnet' && creatureOf(full, 'sonnet').subagent === null && sameTile(creatureOf(full, 'sonnet').tile, office.seats.sonnet),
    full.creatures,
  );
  await glows(s, key(ids[0]), 'orange', 'Bash on the first guest seat');
  await glows(s, key(ids[1]), 'blue', 'Edit on the second guest seat');
  await glows(s, key(ids[2]), 'cyan', 'Read on the third guest seat');
  const arrivals = await readTrace(s);
  check(s, 'the other three came in at a door too', ids.slice(1).every((id) => atDoor(pathOf(arrivals, key(id))[1])), Object.fromEntries(ids.slice(1).map((id) => [id, pathOf(arrivals, key(id)).slice(0, 3).map(spotText)])));
  // The last step's tween ends just after the dump says seated.
  await wait(150);
  await shot('three-seated-one-waiting');

  const before = (await readState(s)).notifications;
  await hook(`${ids[1]} SubagentStop`, subagentStop(ids[1], 'Explore'));
  await waitState(`creature:${key(ids[1])}.seat=null`);
  await waitState(`creature:${key(ids[3])}.seat=${show(G2)}`);
  await darkUntilSeated(ids[3], G2, 'moving up from a waiting tile');
  check(s, 'the finished one gets up and frees its guest seat at once: the waiting one sets off for it', creatureIn(await readState(s), key(ids[1]))?.state === 'idle', creatureIn(await readState(s), key(ids[1])));
  await waitState(`creature:${key(ids[1])}.visit=talking`, VISIT_MS);
  const [report, bubbles] = [await readState(s), await s.page.evaluate(() => [...document.querySelectorAll('#speech-layer .speech:not([hidden])')].map((el) => el.textContent ?? ''))];
  const done = creatureIn(report, key(ids[1]))!;
  check(
    s,
    'it walks to the player and says 做完了！ itself, a Tier 2 call with no toast or sound',
    nextTo(done.tile, player) && done.speech === '做完了！' && show(bubbles) === show(['做完了！']) && show(report.notifications) === show({ ...before, tier2: before.tier2 + 1 }),
    { done, bubbles, notifications: report.notifications },
  );
  await shot('reporting');

  // The door step lasts about one step: catch it on the animation frame.
  const door = (await (
    await s.page.waitForFunction(
      (id) => {
        const c = window.__pixelOffice.state().creatures.find((x) => x.instanceId === id);
        return c !== undefined && c.tile.y === 13 ? c.tile : null;
      },
      key(ids[1]),
      { polling: 'raf', timeout: VISIT_MS },
    )
  ).jsonValue()) as Tile;
  await shot('leaving-at-the-door');
  const gone = await until(s, () => readState(s), (st) => creatureIn(st, key(ids[1])) === undefined, 5_000);
  const floor = TILES[OFFICE_ROWS[door.y][door.x]].color;
  const bare = await until(s, async () => Promise.all([3, 7, 11, 14].map((dy) => pixelAt(s, { x: (door.x * TILE_SIZE + 8) * ZOOM + 1, y: (door.y * TILE_SIZE + dy) * ZOOM + 1 }))), (px) => px.every((p) => p === floor), 3_000);
  const out = pathOf(await traceTo(ids[1], (p) => p === null), key(ids[1]));
  const talkedAt = out.findIndex((p) => p?.visit === 'talking');
  check(
    s,
    'then it walks out by a door and is gone from the dump and the screen; it never sat down again',
    isDoor(door) && creatureIn(gone, key(ids[1])) === undefined && bare.every((p) => p === floor) && out.at(-1) === null && atDoor(out.at(-2)) && talkedAt >= 0 && !out.slice(talkedAt).some((p) => p?.visit === 'seated'),
    { door, bare: bare.map(hex), path: out.map(spotText) },
  );
  await waitState(`creature:${key(ids[3])}.visit=seated`, 15_000);
  await waitState(`creature:${key(ids[3])}.tile=${show(G2)}`);
  await glows(s, key(ids[3]), 'cyan', 'the waiting one moved up to the freed guest seat, and its Grep');

  const tier2 = (await readState(s)).notifications.tier2;
  const late = 'agent-sub-timeout';
  // Backdated so its work timeout ends about 6 s from now, with no newer event to end it.
  await hook(`${late} SubagentStart`, subagentStart(late, 'Explore'), new Date(Date.now() - TIMEOUT_MS.work.sonnet + 6_000).toISOString());
  await waitState(`creature:${key(late)}.seat=${show(W[0])}`);
  await waitState(`creature:${key(late)}.visit=seated`, 15_000);
  await waitState(`creature:${key(late)}.seat=null`, 15_000);
  const left = await until(s, () => readState(s), (st) => creatureIn(st, key(late)) === undefined, VISIT_MS);
  const lateOut = pathOf(await traceTo(late, (p) => p === null), key(late));
  check(
    s,
    'one that ends by timeout, with no find-me push, walks straight out of the door without visiting the player',
    creatureIn(left, key(late)) === undefined && atDoor(lateOut.at(-2)) && !lateOut.some((p) => p !== null && ['going', 'talking', 'queued'].includes(p.visit)) && left.notifications.tier2 === tier2,
    { path: lateOut.map(spotText), tier2: left.notifications.tier2 },
  );

  const trace = await readTrace(s);
  const melo = trace.filter((t) => show(t.creatures['model:sonnet']) !== show({ visit: 'seated', idle: 'none', facing: 'down', tile: office.seats.sonnet }));
  check(s, 'through the whole run Melo sat at desk 5, and no creature stood on the player', melo.length === 0 && onThePlayer(trace).length === 0, { meloElsewhere: melo.slice(0, 3), onThePlayer: onThePlayer(trace) });
  await overflow(s, [ids[0], ids[2], ids[3]]);
  await quiet(s);
}

/** The models the overflow's subagents run, and the look each gets: one vendor, one animal (12/9 第 3 點). */
const OVERFLOW_MODELS: [string, string][] = [
  ['claude-fable-5-2', 'fable'],
  ['claude-haiku-5-5', 'haiku'],
  ['claude-opus-5-5', 'opus'],
  ['claude-sonnet-5', 'sonnet'],
  ['claude-fable-5-2', 'fable'],
  ['claude-haiku-5-5', 'haiku'],
  ['claude-sonnet-5', 'sonnet'],
];

/**
 * Seven more subagents join the three still running: each wears its model's look, the eight spots fill, and the two
 * left over show as 「+2」 at the doors. A click on a door walks beside it and opens the list of all ten; ↓ scrolls
 * the two never drawn into view; Esc closes it.
 */
async function overflow(s: Session, running: string[]): Promise<void> {
  const { hook, waitState, shot, click, press } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const spots = office.guestSeats.length + office.waitingTiles.length;
  const more = OVERFLOW_MODELS.map(([model, look], i) => ({ id: `agent-more-${i + 1}`, model, look }));
  for (const [i, m] of more.entries()) {
    await hook(`${m.id} SubagentStart`, subagentStart(m.id, 'Explore'));
    await hook(`${m.id} launched on ${m.model}`, postToolUse('Agent', agentInput('Explore'), `toolu_more_${i + 1}`, agentLaunched(m.id, m.model)));
  }
  await waitState('offstageSubagents=2', 15_000);
  const full = await until(s, () => readState(s), (st) => st.creatures.filter((c) => c.subagent !== null && c.visit === 'seated').length === spots, 20_000);
  const drawn = more.filter((m) => creatureIn(full, `subagent:${m.id}`) !== undefined);
  check(
    s,
    'ten subagents: eight drawn on the guest seats and waiting tiles, each new one in its model’s look, two offstage',
    full.offstageSubagents === 2 && drawn.length === more.length - 2 && drawn.every((m) => creatureIn(full, `subagent:${m.id}`)!.look === m.look) && running.every((id) => creatureIn(full, `subagent:${id}`)?.look === 'sonnet'),
    full.creatures.map((c) => ({ instanceId: c.instanceId, look: c.look, visit: c.visit })),
  );
  const plus = await s.page.locator('#subagent-overflow').evaluate((el) => ({ hidden: (el as HTMLElement).hidden, text: el.textContent }));
  check(s, '「+2」 shows at the doors', !plus.hidden && plus.text === '+2', plus);
  await shot('overflow-plus-two');

  const doorXs = office.doors.map((d) => d.x);
  const plusBox = (await s.page.locator('#subagent-overflow').boundingBox())!;
  const doorsMid = ((Math.min(...doorXs) + Math.max(...doorXs) + 1) / 2) * ROW;
  check(s, '「+2」 sits centred over the doors, on their top edge', Math.abs(plusBox.x + plusBox.width / 2 - doorsMid) <= 1 && plusBox.y >= office.doors[0].y * ROW && plusBox.y < (office.doors[0].y + 0.5) * ROW, { plusBox, doorsMid });

  await click(office.doors[0]);
  await waitState(`subagentList.count=${spots + 2}`);
  const at = (await readState(s)).player.tile;
  check(s, 'a click on a door walks the player beside it and opens the subagent list', office.doors.some((d) => d.x === at.x && d.y === at.y + 1), at);
  const overCanvas = () =>
    s.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#desk-labels .desk-label, #subagent-overflow')].filter((el) => !el.hidden).map((el) => el.id || el.dataset.desk));
  const coveredWhileOpen = await until(s, overCanvas, (shown) => shown.length === 0, 3_000);
  check(s, 'with the list open, no desk label and no 「+N」 shows through it', coveredWhileOpen.length === 0, coveredWhileOpen);
  await shot('subagent-list');
  for (let i = 0; i < spots + 2; i++) await press('ArrowDown');
  await waitState(`subagentList.selectedIndex=${spots + 1}`);
  const rows = await s.page.locator('#subagent-list').textContent();
  check(s, 'scrolled to the end, the list shows the two subagents the office could not draw', rows !== null && more.slice(-2).every((m) => rows.includes(m.model)), rows);
  await shot('subagent-list-scrolled');
  await press('Escape');
  await waitState('subagentList=null');
  const backAfterClose = await until(s, overCanvas, (shown) => shown.includes('subagent-overflow') && shown.includes('opus'), 3_000);
  check(s, 'the list closed, the desk labels and 「+2」 show again', backAfterClose.includes('subagent-overflow') && backAfterClose.includes('opus'), backAfterClose);
}

/** What each project's STATE.md says besides its 額度 block: it must never reach the screen or the dump. */
const FREE_TEXT = 'FREE-TEXT-MARKER-verify';

/**
 * Two projects, two rooms (12/10 第 11 點): a tab each, every room its own Koru, subagents and Grok, the number keys and
 * a click switching, a call from the other room on the banner and its tab, its creature walking over once the player
 * goes there, and no leak.
 */
async function multiProject(s: Session): Promise<void> {
  const { press, hook, waitState, shot, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const [G1] = office.guestSeats;
  const [alpha, beta] = ['alpha', 'beta'].map((name) => join(s.scratch.dataDir, name));
  const argv = await s.app.evaluate(() => process.argv);
  const at = argv.indexOf('--project');
  if (at < 0 || fold(argv[at + 1]) !== fold(alpha)) throw new Error(`multi-project needs alpha bound: ${SKILL} app --journey multi-project ${MULTI_PROJECT_ARGS} (the app got ${show(argv.slice(1))})`);

  /** A STATE.md with a task and a phase in free text, then the 額度 block, landed whole like an editor's save. */
  const writeState = (dir: string, ...quota: string[]) => {
    mkdirSync(join(dir, '.ai'), { recursive: true });
    const file = join(dir, '.ai', 'STATE.md');
    writeFileSync(`${file}.verify.tmp`, `# STATE\n\n## 目前任務\n- ${FREE_TEXT} 任務\n- 階段：${FREE_TEXT}\n\n## 額度\n${quota.join('\n')}\n`);
    renameSync(`${file}.verify.tmp`, file);
  };
  const quotaLine = (model: string) => `- ${model} exhausted_at=${new Date().toISOString()} resets_at=${new Date(Date.now() + HOUR_MS).toISOString()}`;
  /** A hook payload from session `id`, working in `cwd`. */
  const from = (payload: object, id: string, cwd: string) => ({ ...payload, session_id: id, cwd });
  /** Each tab as `<number><name>[!][✕]`, the current one starred, then 「＋」. */
  const tabs = () => s.page.evaluate(() => [...document.querySelectorAll('#room-tabs > *')].map((el) => `${el.textContent}${el.classList.contains('current') ? '*' : ''}`).join(' '));
  const clickTab = (name: string) =>
    s.page.evaluate((n) => [...document.querySelectorAll<HTMLElement>('#room-tabs .tab')].find((el) => el.querySelector('.name')?.textContent === n)!.click(), name);
  const clearOfTabs = async (selector: string) => {
    const r = await s.page.evaluate((sel) => {
      const box = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      };
      const tabsEl = document.getElementById('room-tabs')!;
      const other = document.querySelector(sel)!;
      return { tabs: [...tabsEl.children].map(box), other: box(other), drawnOver: Boolean(tabsEl.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) };
    }, selector);
    const overlap = r.tabs.some((t) => t.x < r.other.x + r.other.width && r.other.x < t.x + t.width && t.y < r.other.y + r.other.height && r.other.y < t.y + t.height);
    check(s, `the tabs cover none of ${selector}, which is drawn over them`, r.other.width > 0 && !overlap && r.drawnOver, r);
  };
  const noLeak = async (when: string) => {
    const dump = show(await readState(s));
    const text = await s.page.evaluate(() => document.body.innerText);
    const tmp = s.scratch.tmp;
    const found = [tmp, tmp.replaceAll('\\', '/'), JSON.stringify(tmp).slice(1, -1), basename(tmp), FREE_TEXT, '任務', '階段'].filter((n) => dump.includes(n) || text.includes(n));
    check(s, `${when}: neither the dump nor the page text holds a path of this run or a word of a STATE.md's free text`, found.length === 0, found);
  };

  writeState(alpha);
  writeState(beta, quotaLine('neon'));
  const alone = await until(s, tabs, (t) => t === '1alpha* ＋');
  const start = await readState(s);
  check(s, 'the project the office opened on is the only tab, pinned and current, and Grok is not out', alone === '1alpha* ＋' && start.currentRoom === 'alpha' && start.rooms.length === 1 && start.rooms[0].pinned && creatureOf(start, 'grok').quotaColor !== 'red', { tabs: alone, rooms: start.rooms });

  await hook('alpha SubagentStart', from(subagentStart('agent-alpha', 'Explore'), 's-alpha', alpha));
  await hook('beta SubagentStart', from(subagentStart('agent-beta', 'Explore'), 's-beta', beta));
  await hook('beta Edit', from(preToolUse('Edit', { file_path: 'src/b.ts', old_string: 'a', new_string: 'b' }, 'toolu_multi_1'), 's-beta', beta));
  const both = await until(s, tabs, (t) => t === '1alpha* 2beta ＋');
  await waitState('creature:subagent:agent-alpha.visit=seated', 15_000);
  const inAlpha = await readState(s);
  check(
    s,
    "a session in each project: beta gets its own tab, and alpha's room shows alpha's subagent on the first guest seat, none of beta's",
    both === '1alpha* 2beta ＋' && show(creatureIn(inAlpha, 'subagent:agent-alpha')?.tile) === show(G1) && creatureIn(inAlpha, 'subagent:agent-beta') === undefined && creatureOf(inAlpha, 'opus').state !== 'working',
    { tabs: both, rooms: inAlpha.rooms },
  );
  await shot('room-alpha');

  await press('2');
  await waitState('currentRoom=beta');
  await waitState('creature:subagent:agent-beta.visit=seated', 15_000);
  const inBeta = await readState(s);
  const title = await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
  check(
    s,
    "the 2 key shows beta's room: its own Koru at work, its own subagent on the first guest seat, the window titled after it",
    (await tabs()) === '1alpha 2beta* ＋' && creatureOf(inBeta, 'opus').state === 'working' && creatureOf(inBeta, 'opus').project === 'beta' && show(creatureIn(inBeta, 'subagent:agent-beta')?.tile) === show(G1) && creatureIn(inBeta, 'subagent:agent-alpha') === undefined && title === 'Pixel Office: beta',
    { title, creatures: inBeta.creatures.filter((c) => c.subagent !== null || c.id === 'opus').map((c) => [c.instanceId, c.state, c.project]) },
  );
  await shot('room-beta');

  const cardText = () => s.page.evaluate(() => document.getElementById('inspect-popup')!.textContent ?? '');
  await walkTo('ArrowUp', 'y', G1.y - 1);
  await walkTo('ArrowLeft', 'x', G1.x);
  await waitState('popup.instanceId=subagent:agent-beta');
  const betaCard = await until(s, cardText, (t) => t.includes('專案：beta'), 2_000);
  check(s, "beta's subagent's card shows 專案：beta", (await readState(s)).popup?.project === 'beta' && betaCard.includes('專案：beta') && !betaCard.includes('alpha'), betaCard);
  await clearOfTabs('#inspect-popup');
  await noLeak('with a card open');
  await shot('card-beta');

  writeState(beta, quotaLine('grok'));
  await waitState('creature:grok.quotaColor=red');
  await press('1');
  await waitState('currentRoom=alpha');
  const alphaGrok = await until(s, () => readState(s), (st) => creatureOf(st, 'grok').quotaColor !== 'red', 3_000);
  check(s, "Grok turns red in beta's room, whose own STATE.md says Grok is out, and stays normal in alpha's", creatureOf(alphaGrok, 'grok').quotaColor !== 'red', creatureOf(alphaGrok, 'grok').quotaColor);

  await hook('beta Stop', from(stop([], 's-beta'), 's-beta', beta));
  const banner = await until(s, () => s.page.evaluate(() => document.getElementById('find-me-banner')!.innerText), (t) => t.includes('beta：'), 5_000);
  const called = await readState(s);
  check(
    s,
    "beta's Koru finishes while the player is in alpha: the banner names beta and offers the switch, beta's tab shows 「!」, and nobody walks here",
    banner.includes('beta：Koru 找你') && banner.includes('→ 點這裡切過去') && (await tabs()).includes('2beta!') && creatureOf(called, 'opus').visit === 'seated',
    { banner, tabs: await tabs() },
  );
  await clearOfTabs('#find-me-banner');
  await shot('call-from-beta');
  await s.page.evaluate(() => document.getElementById('find-me-banner')!.click());
  await waitState('currentRoom=beta');
  const walking = await until(s, () => readState(s), (st) => creatureOf(st, 'opus').visit !== 'seated', 5_000);
  check(
    s,
    "a click on the banner goes to beta, beta's Koru walks over to the player, and beta's tab loses its 「!」",
    creatureOf(walking, 'opus').visit !== 'seated' && (await tabs()).includes('2beta') && !(await tabs()).includes('2beta!'),
    { visit: creatureOf(walking, 'opus').visit, tabs: await tabs() },
  );
  await shot('koru-walks-in-beta');

  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState('modelMenu.step=model');
  const menu = await until(s, () => s.page.evaluate(() => document.getElementById('model-switch-menu')!.textContent ?? ''), (t) => t.includes('專案 beta'), 2_000);
  check(s, 'the model menu names the room shown, beta', menu.includes('專案 beta') && !menu.includes('alpha'), menu);
  await clearOfTabs('#model-switch-menu');
  await shot('model-menu');
  await press('m');
  await waitState('modelMenu.open=false');
  await clickTab('alpha');
  await waitState('currentRoom=alpha');
  await noLeak('with the windows closed again');
  await quiet(s);
}

/**
 * A new version from the isolated fake: the banner and the glowing box with its label, the box in the way, a click on
 * the banner whose download fails and says so, ✕ closing the banner, then Enter by the box: the progress, and the
 * record of the silent install that would restart the app. No network, and no installer runs.
 */
async function autoUpdate(s: Session): Promise<void> {
  const { press, waitState, shot, tile, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const box = office.updateBox;
  const offered = (() => {
    try {
      return JSON.parse(readFileSync(join(s.scratch.dataDir, 'fake-update.json'), 'utf8')) as { version?: unknown; failDownloads?: unknown };
    } catch {
      return null;
    }
  })();
  if (typeof offered?.version !== 'string' || typeof offered.failDownloads !== 'number' || offered.failDownloads < 1) {
    throw new Error(`auto-update needs a fake update whose first download fails: ${SKILL} app --journey auto-update ${AUTO_UPDATE_ARGS}`);
  }
  const version = offered.version;
  const record = join(s.scratch.dataDir, 'update-install.json');
  const ui = () =>
    s.page.evaluate(() => {
      const banner = document.getElementById('update-banner')!;
      return { bannerHidden: banner.hidden, text: banner.querySelector('.text')!.textContent ?? '', pointer: getComputedStyle(banner).pointerEvents, labelHidden: document.getElementById('update-box-label')!.hidden };
    });
  /** The close-up: the box and its glow with a tile of floor around, and its label on the wall below. */
  const boxClip = { x: (box.x - 1) * ROW, y: (box.y - 1) * ROW, width: 3 * ROW, height: 3 * ROW };

  await waitState('update.phase=available');
  const offer = await ui();
  check(s, `the banner offers ${version} at the bottom right and takes a click; the box stands with its 「新版本」 label`, !offer.bannerHidden && offer.text === `有新版本 ${version}，點這裡更新` && offer.pointer === 'auto' && !offer.labelHidden, offer);
  await shot('offer');
  await shot('box-closeup', boxClip);

  await walkTo('ArrowLeft', 'x', box.x);
  const blocked = await press('ArrowDown');
  check(s, 'the box is in the way: a step down onto it only turns the player', sameTile(blocked.after.player.tile, { x: box.x, y: box.y - 1 }) && blocked.after.player.facing === 'down', blocked.after.player);

  await s.page.locator('#update-banner').click();
  await waitState('update.phase=downloading');
  await shot('downloading');
  await waitState('update.phase=failed');
  const failed = await ui();
  check(s, 'the first download fails: the banner says so in plain words and offers a retry, and nothing is installed', failed.text === '更新失敗：下載沒有完成，點這裡再試一次' && failed.pointer === 'auto' && !existsSync(record), { ...failed, installed: existsSync(record) });
  await shot('failed');

  await s.page.locator('#update-banner .close').click();
  await waitState('update.bannerShown=false');
  const closed = await ui();
  check(s, '✕ closes the banner, and the box stays', closed.bannerHidden && !closed.labelHidden && (await readState(s)).update.phase === 'failed', closed);

  check(s, 'the player stands right above the box, facing it', sameTile(await tile(), { x: box.x, y: box.y - 1 }), await tile());
  await press('Enter');
  await waitState('update.phase=downloading');
  await waitState('update.phase=installing');
  const installing = await ui();
  check(s, 'Enter by the box retries: the banner shows the install, and no longer takes a click', !installing.bannerHidden && installing.text === '正在安裝，辦公室會自動重新開啟' && installing.pointer === 'none', installing);
  const written = await until(s, async () => (existsSync(record) ? (JSON.parse(readFileSync(record, 'utf8')) as unknown) : null), (v) => v !== null);
  check(s, 'the install that would run: this version, silent, and the app restarted after', show(written) === show({ version, silent: true, runAfter: true }), written);
  await shot('installing');
  await quiet(s);
}

/**
 * The workflow board (M8): it stands on the wall, Enter below it opens it, a Gemini week run out grays Neon with its
 * return time, 只用 Claude goes in through the template row with an expiry at the Gemini reset, Enter writes the rules
 * file inside the data dir (never `~/.claude`), S saves a mix as 自訂 1, and a Gemini week that comes back brings Neon
 * over with the news. Quota goes in through `emit.ts quota --window week`, as agy's poll would write it.
 */
/** The desk labels (12/9 第 3 點) under the standard workflow, and under 只用 Claude. */
const STANDARD_LABELS = { opus: '主控：Google', neon: '分析、審查、高風險、讀檔', hydrogen: '', grok: 'X', sonnet: '' };
const CLAUDE_ONLY_LABELS = { opus: '主控：分析、Google', neon: '', hydrogen: '', grok: 'X', sonnet: '審查(Sonnet)、高風險(Fable)、讀檔(Haiku)' };

/**
 * The labels in the dump read `want`. With no window open, the screen reads the same, and each shown one sits on the
 * floor row under its desk, inside its three-tile column, at most two lines: clear of the desk, its monitor, the quota
 * bar and the next label. With a window open, none shows: they would show through it.
 */
async function checkDeskLabels(s: Session, why: string, want: Record<ModelId, string>): Promise<void> {
  const office = parseOffice(OFFICE_ROWS);
  const read = () =>
    s.page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('#desk-labels .desk-label')].map((el) => {
        const r = el.getBoundingClientRect();
        return { desk: el.dataset.desk as ModelId, text: el.hidden ? '' : (el.textContent ?? ''), box: { x: r.x, y: r.y, width: r.width, height: r.height } };
      }),
    );
  const state = await readState(s);
  const windowOpen = [state.modelMenu, state.logView, state.subagentList, state.cabinet, state.workflowBoard, state.setup].some((w) => w !== null);
  const dump = state.deskLabels;
  if (windowOpen) {
    const hidden = await until(s, read, (ls) => ls.every((l) => l.text === ''), 3_000);
    check(s, `${why} (in the dump; on screen none shows over the open window)`, show(dump) === show(want) && hidden.every((l) => l.text === ''), { dump, hidden });
    return;
  }
  const shown = await until(s, read, (ls) => ls.every((l) => l.text === want[l.desk]), 3_000);
  const placed = shown.filter((l) => l.text !== '').every(({ desk, box }) => {
    const seat = office.seats[desk];
    return box.y >= (seat.y + 2) * ROW && box.y + box.height <= (seat.y + 3) * ROW && box.x >= (seat.x - 1) * ROW && box.x + box.width <= (seat.x + 2) * ROW && box.height < 2 * 11 * 1.3 + 4;
  });
  check(s, why, show(dump) === show(want) && shown.every((l) => l.text === want[l.desk]) && placed, { dump, shown });
}

async function workflowBoard(s: Session): Promise<void> {
  const { press, waitState, shot, emit, walkTo, tile } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const [left] = office.board;
  const below = { x: left.x, y: left.y + 1 };
  const rules = join(s.scratch.dataDir, 'claude-rules', 'pixel-office-workflow.md');
  const workflowJson = () => JSON.parse(readFileSync(join(s.scratch.dataDir, 'workflow.json'), 'utf8')) as { active: { templateId: string; expiry: { kind: string } } | null; custom: { id: string; name: string }[]; lowQuotas: Record<string, unknown> };
  const lines = () => s.page.locator('#workflow-board div').allTextContents();
  const selected = () => s.page.locator('#workflow-board div.selected').evaluate((el) => ({ className: el.className, text: el.textContent ?? '' }));
  const boardClip = { x: (left.x - 1) * ROW, y: 0, width: 4 * ROW, height: 3 * ROW };

  // Gemini's week is out for three days: what agy's poll would write.
  const nextWeek = new Date(Date.now() + 3 * 24 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  await emit('quota', '--model', 'neon', '--remaining', '0', '--window', 'week', '--resets-at', nextWeek);
  await waitState('creature:neon.quotaColor=red');

  await checkDeskLabels(s, 'with nothing written, each desk is labelled with its roles in the standard workflow: Google on the controller, every other Gemini role on Prizu', STANDARD_LABELS);
  await walkTo('ArrowUp', 'y', below.y);
  const blocked = await press('ArrowUp');
  check(s, 'the board stands on the wall above the spawn: the player stops below it, facing it', sameTile(blocked.after.player.tile, below) && blocked.after.player.facing === 'up', blocked.after.player);
  await shot('board-closeup', boardClip);

  await press('Enter');
  await waitState('workflowBoard.row=analysis');
  const opened = await lines();
  check(s, 'Enter below it opens the board on the standard workflow, every default marked 「（推薦）」, nothing written yet', opened[0] === '分工板 · 目前：還沒寫入過（照 CLAUDE.md 的分工） · 草稿未寫入' && opened.filter((l) => l.includes('（推薦）')).length >= 7 && !existsSync(rules), { opened, rulesWritten: existsSync(rules) });
  const paused = await selected();
  check(s, 'Gemini out for the week: Neon High is grayed with its return time and a warning, and stays selectable', paused.className.includes('paused') && /Gemini 每週 0%（額度用完，\d\d\/\d\d \d\d:\d\d 恢復）$/.test(paused.text) && opened.some((l) => l.startsWith('這個選項的額度用完了')), paused);
  check(s, 'the player stays put while the board is open', sameTile(await tile(), below), await tile());
  await shot('board-open');

  for (const _ of ['analysis', 'review', 'risky_review', 'google', 'x', 'bulk_read']) await press('ArrowDown');
  await waitState('workflowBoard.row=template');
  await press('ArrowRight');
  await waitState('workflowBoard.template=claude-only');
  await press('Enter');
  await waitState('workflowBoard.row=expiry');
  await waitState('workflowBoard.draftTemplate=claude-only');
  await press('ArrowRight');
  await waitState('workflowBoard.expiry=gemini');
  await shot('template-in-draft');
  check(s, 'a template only fills the draft: still nothing written', !existsSync(rules), { rulesWritten: existsSync(rules) });

  await press('Enter');
  await waitState('workflowBoard.dirty=false');
  await waitState('workflow.templateName=只用 Claude');
  const text = existsSync(rules) ? readFileSync(rules, 'utf8') : '';
  check(
    s,
    'Enter writes the rules file inside the data dir: 只用 Claude until the Gemini reset, each role with how to call it, and the pstack seats',
    inside(s.scratch.dataDir, rules) &&
      text.includes('- 模板：只用 Claude') &&
      /期限：到 \d{4}-\d\d-\d\d \d\d:\d\d [+-]\d\d:\d\d（Gemini 每週額度重置）/.test(text) &&
      text.includes('| 階段 3 程式碼審查（一般） | Sonnet 子代理 high |') &&
      text.includes('| 階段 3 程式碼審查（高風險） | Fable 子代理 medium |') &&
      text.includes('| pstack arena 評審席的 inherit-parent 席 | 空著 |') &&
      !text.includes('\r'),
    text,
  );
  const saved = workflowJson();
  check(s, 'workflow.json in the data dir holds the written workflow and its expiry', saved.active?.templateId === 'claude-only' && saved.active.expiry.kind === 'until-reset', saved.active);
  await checkDeskLabels(s, 'the desk labels follow the write: the controller takes analysis and Google, Melo the subagent roles with their models, Prizu none', CLAUDE_ONLY_LABELS);
  const notice = (await lines()).find((l) => l.startsWith('已寫入。'));
  check(s, 'the board says a new session follows it, and how to make this one reread it', notice?.includes('新的 session 才會照新分工；目前的 session 請它重讀') === true, notice);
  await shot('written');

  await press('ArrowUp');
  await press('ArrowUp');
  await waitState('workflowBoard.row=bulk_read');
  await press('ArrowRight');
  await press('s');
  await waitState('workflowBoard.template=custom-1');
  const custom = workflowJson().custom.map((t) => [t.id, t.name]);
  check(s, 'S saves a mix of options as the template 自訂 1', show(custom) === show([['custom-1', '自訂 1']]), custom);
  await shot('template-saved');

  // The last row turns the rules file off: new sessions follow CLAUDE.md again.
  await press('ArrowDown');
  await press('ArrowDown');
  await waitState('workflowBoard.row=off');
  await press('Enter');
  await waitState('workflowBoard.notice=已停用：規則檔刪掉了，新的 session 會照 CLAUDE.md 的分工');
  const offTitle = (await lines())[0];
  check(s, 'Enter on 停用 deletes the rules file, records nothing written, and the title says CLAUDE.md is in effect', !existsSync(rules) && workflowJson().active === null && offTitle === '分工板 · 目前：還沒寫入過（照 CLAUDE.md 的分工） · 草稿未寫入', { rulesWritten: existsSync(rules), active: workflowJson().active, offTitle });
  await checkDeskLabels(s, 'turned off, the desk labels go back to the standard workflow: Google on the controller, every other Gemini role on Prizu', STANDARD_LABELS);
  await shot('disabled');
  await press('Escape');
  await waitState('workflowBoard=null');
  await checkDeskLabels(s, 'the board closed, the standard labels show under their desks again', STANDARD_LABELS);
  await shot('labels-after-board');

  // The Gemini week comes back: its reset time passes.
  const soon = Date.now() + 2_000;
  await emit('quota', '--model', 'neon', '--remaining', '4', '--window', 'week', '--resets-at', new Date(soon).toISOString());
  await until(s, async () => (workflowJson().lowQuotas.gemini as { resetsAtMs?: number } | undefined)?.resetsAtMs ?? 0, (at) => Math.abs(at - soon) < 1000);
  await s.page.waitForTimeout(Math.max(0, soon - Date.now()) + 300);
  await emit('quota', '--model', 'neon', '--remaining', '100', '--window', 'week', '--resets-at', nextWeek);
  await waitState('banner.summary=Gemini 每週額度恢復了');
  await waitState('creature:neon.visit=talking', VISIT_MS);
  check(s, 'the reset is announced once, by Neon, as a Tier 1 call', (await readState(s)).notifications.tier1 === 1, (await readState(s)).notifications);
  await shot('quota-reset');
  await quiet(s);
}

/**
/**
 * 12/9 第 4 點: the control panel opens 模型帳號; Codex logs in through a confirmed terminal and the window follows the
 * fake's answer; 新增模型 in the menu opens it too; Codex then takes over from the menu at High, wearing its look.
 */
async function accountsJourney(s: Session): Promise<void> {
  const { click, press, waitState, shot } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const app = await s.app.evaluate(() => ({ path: process.env.PIXEL_OFFICE_PATH, status: process.env.PIXEL_OFFICE_STATUS_CMD, argv: process.argv }));
  if (app.path === undefined || !inside(s.scratch.tmp, app.path) || app.status === undefined || !inside(s.scratch.tmp, app.status)) throw new Error(`the app has no fake CLIs: ${show(app)}`);
  if (!existsSync(join(s.scratch.dataDir, 'bin', 'codex.cmd'))) throw new Error(`accounts needs its fakes: ${SKILL} app --journey accounts ${ACCOUNTS_ARGS}`);
  const at = app.argv.indexOf('--project');
  if (at < 0) throw new Error(`accounts needs a bound project: ${SKILL} app --journey accounts ${ACCOUNTS_ARGS}`);
  const project = resolve(app.argv[at + 1]);
  const launches = (): Launch[] => (existsSync(s.scratch.terminalLaunches) ? (completeJsonLines(readFileSync(s.scratch.terminalLaunches, 'utf8')) as Launch[]) : []);
  const launched = async (n: number) => {
    for (let i = 0; launches().length < n && i < 50; i++) await s.page.waitForTimeout(100);
    return launches();
  };
  const windowText = () => s.page.evaluate(() => document.getElementById('accounts-window')!.textContent ?? '');
  const labelsShown = () => s.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#desk-labels .desk-label')].some((l) => l.offsetParent !== null));

  const start = await readState(s);
  check(s, 'Claude Code logged in: the first start keeps it as the controller and opens no terminal', start.controller === 'claude' && launches().length === 0, start.controller);
  const opened = await click(office.console);
  await waitState('accounts.step=list');
  const listed = await readState(s);
  check(
    s,
    'a click on the control panel walks beside it and opens 模型帳號: Claude Code logged in, agy and Grok not installed, Codex installed and logged out',
    nextTo(opened.after.player.tile, office.console) && show(listed.accounts?.accounts) === show([
      { id: 'claude', installed: true, login: 'logged_in' },
      { id: 'agy', installed: false, login: 'unknown' },
      { id: 'codex', installed: true, login: 'logged_out' },
      { id: 'grok', installed: false, login: 'unknown' },
    ]),
    { player: opened.after.player, accounts: listed.accounts },
  );
  check(s, 'the desk labels hide while the window is open', !(await labelsShown()), null);
  await shot('accounts-window');

  await press('ArrowDown');
  await press('ArrowDown');
  await press('Enter');
  await waitState('accounts.step=confirm');
  const asking = await windowText();
  check(s, 'Enter on ChatGPT asks before anything opens, naming the official command', asking.includes('要開新的終端機執行 codex login 嗎？') && launches().length === 0, asking);
  await shot('accounts-confirm');
  await press('Enter');
  const login = (await launched(1))[0];
  // The CLI by its full path, the .cmd shim npm installs (never the .ps1); isolated mode's home folder is the data dir.
  const codexCli = `& '${join(app.path, 'codex.cmd')}'`;
  check(s, 'the second Enter opens one new terminal running codex login by its full path, in the data dir', login !== undefined && login.plan.args.at(-1) === `${codexCli} login` && fold(login.cwd) === fold(s.scratch.dataDir), login);
  check(s, 'that terminal starts cmd and PowerShell by their full paths, never a bare name', login !== undefined && [login.plan.file, ...login.plan.args].every((arg) => !/^(cmd|powershell)(\.exe)?$/i.test(arg)), login?.plan);

  writeFileSync(join(s.scratch.dataDir, 'fake-logins.json'), '{"claude":"in","codex":"in"}');
  await waitState('accounts.accounts.2.login=logged_in', 20_000);
  const after = await readState(s);
  check(s, 'the next check (every 5 s while open) shows Codex logged in and says where to use it', after.accounts?.notice === 'ChatGPT（Codex） 已登入，可以在 M 選單選它當主控', after.accounts);
  await shot('accounts-codex-logged-in');
  await press('Escape');
  await waitState('accounts=null');
  check(s, 'Esc closes it and the desk labels come back', await labelsShown(), null);

  await press('m');
  await waitState('modelMenu.step=home');
  await press('ArrowDown');
  await waitState('modelMenu.homeItem=accounts');
  await shot('menu-accounts-row');
  await press('Enter');
  await waitState('accounts.step=list');
  check(s, '新增模型 closes the menu and opens 模型帳號', (await readState(s)).modelMenu?.open === false, (await readState(s)).modelMenu);
  await press('Escape');
  await waitState('accounts=null');

  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState('modelMenu.selectedController=claude');
  const rows = (await readState(s)).modelMenu!.models.map((m) => m.key);
  check(s, 'the menu lists ChatGPT · Codex right after Claude Code\'s four, now that it is installed', rows[4] === 'codex', rows.slice(0, 6));
  for (let i = 0; i < 4; i++) await press('ArrowDown');
  await waitState('modelMenu.selectedModel=codex');
  await press('ArrowRight');
  await waitState('modelMenu.selectedEffort=high');
  await shot('menu-codex-high');
  await press('Enter');
  await waitState('modelMenu.selectedRow=new');
  await press('Enter');
  await waitState('controller=codex');
  const codex = (await launched(2))[1];
  const switched = await readState(s);
  check(
    s,
    'Codex takes over in a new terminal in the project at High, with the hand-off prompt, and the controller desk wears Codex\'s cat with the GPT badge',
    codex !== undefined && codex.plan.args.at(-1)?.replaceAll('\\;', ';') === `${codexCli} -c model_reasoning_effort=high '${HANDOFF_PROMPT}'` && fold(codex.cwd) === fold(project) && creatureOf(switched, 'opus').look === 'codex',
    { launch: codex, opus: creatureOf(switched, 'opus') },
  );
  await shot('codex-controller');
}

/**
 * The one-click setup (12/9 第 1 點): it opens by itself, a first Enter only lists the files, the second writes the
 * office's hooks, wraps the user's status line, adds agy's block and Codex's hooks with the shim, with backups; M opens
 * it again, and 全部拿掉 puts the settings back byte for byte. Everything lands in the isolated home, `<data dir>/home`.
 */
async function setupJourney(s: Session): Promise<void> {
  const { press, waitState, shot, tile } = stepsFor(s);
  const home = join(s.scratch.dataDir, 'home');
  const settingsFile = join(home, '.claude', 'settings.json');
  const agyFile = join(home, '.gemini', 'config', 'hooks.json');
  const codexFile = join(home, '.codex', 'hooks.json');
  const shimFile = join(s.scratch.dataDir, CODEX_SHIM_NAME);
  if (!existsSync(settingsFile) || !existsSync(agyFile) || !existsSync(codexFile)) throw new Error(`setup needs an isolated home: ${SKILL} app --journey setup ${SETUP_ARGS}`);
  const exe = s.scratch.env.PIXEL_OFFICE_FAKE_EXE;
  const original = readFileSync(settingsFile, 'utf8');
  const codexOriginal = readFileSync(codexFile, 'utf8');
  const lines = () => s.page.locator('#setup-window > div').allTextContents();
  const setupOf = async () => (await readState(s)).setup;
  const backups = (dir: string) => readdirSync(dir).filter((f) => f.includes('.pixel-office-backup-'));

  const opened = await waitState('setup.step=items');
  const items = opened.after.setup!.items;
  check(s, 'a first start opens the setup by itself, every item to do checked', show(items.map((i) => [i.id, i.status, i.checked])) === show([['hooks', 'missing', true], ['statusline', 'other', true], ['agy', 'missing', true], ['codex', 'missing', true]]), items);
  const text = await lines();
  check(s, 'it says what it is for and what each item does, in plain words', text[1] === '讓辦公室看得到 Claude Code、agy 和 Codex 在做什麼。寫入前會先備份，只加辦公室自己的設定。' && text[3] === '  [x] Claude Code 狀態列：你的狀態列沒有記錄額度 → 包起來：照樣顯示原本的內容，並記錄額度', text);
  const before = await tile();
  await press('ArrowDown');
  check(s, 'the player stands still while it is open', sameTile(await tile(), before), await tile());
  await press('ArrowUp');
  await shot('opens-by-itself');

  await press('Enter');
  await waitState('setup.step=confirm');
  check(s, 'the first Enter lists the files and writes nothing', show((await setupOf())!.files) === show(['~/.claude/settings.json（Claude Code hook、Claude Code 狀態列）', '~/.gemini/config/hooks.json（agy hook）', '~/.codex/hooks.json（Codex hook）']) && readFileSync(settingsFile, 'utf8') === original && readFileSync(agyFile, 'utf8') === '{}' && readFileSync(codexFile, 'utf8') === codexOriginal && !existsSync(shimFile), await setupOf());
  const shell = findGitBash(process.env, existsSync) === null ? 'PowerShell' : 'Git Bash';
  const confirmLines = await lines();
  check(s, 'the confirm step names the shell Claude Code will run the status line in', confirmLines.at(-2) === `狀態列會用 ${shell} 執行（Claude Code 會用的 shell）`, confirmLines.slice(-2));
  await shot('confirm');

  await press('Enter');
  await waitState('setup.items.2.status=installed');
  await waitState('setup.items.3.status=installed');
  const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
  const officeHook = { hooks: [{ type: 'command', command: exe, args: ['--hook'], async: true, timeout: 5 }] };
  check(s, 'the second Enter writes the office hook on all nine events, keeping the user own keys', show(Object.keys(settings)) === show(['model', 'statusLine', 'hooks']) && HOOK_EVENTS.every((e) => show(settings.hooks[e]) === show([officeHook])), settings);
  const line = parseStatuslineCommand(settings.statusLine.command);
  check(s, "the user's status line is wrapped, not replaced", line?.wrapped === 'echo mine' && line.exe === exe.replaceAll('\\', '/'), { command: settings.statusLine.command, parsed: line });
  check(s, "agy's hooks.json gets the pixel-office block", show(JSON.parse(readFileSync(agyFile, 'utf8'))) === show(packagedAgyHookSnippet(exe)), readFileSync(agyFile, 'utf8'));
  const codexHooks = JSON.parse(readFileSync(codexFile, 'utf8')).hooks;
  check(s, 'Codex gets the shim, which runs this exe with --hook --codex', existsSync(shimFile) && readFileSync(shimFile, 'utf8') === codexShimText(exe), existsSync(shimFile) ? readFileSync(shimFile, 'utf8') : null);
  check(
    s,
    "Codex's hooks.json runs the shim on all nine events, the user's PreToolUse hook kept first",
    CODEX_HOOK_EVENTS.every((e) => show(codexHooks[e]?.at(-1)) === show(codexHookGroup(e, shimFile))) && show(codexHooks.PreToolUse[0]) === show(JSON.parse(codexOriginal).hooks.PreToolUse[0]),
    codexHooks,
  );
  const claudeBackups = backups(join(home, '.claude'));
  check(s, 'each file was backed up first, as it was', claudeBackups.length === 1 && readFileSync(join(home, '.claude', claudeBackups[0]), 'utf8') === original && backups(join(home, '.gemini', 'config')).length === 1 && backups(join(home, '.codex')).length === 1, claudeBackups);
  check(s, 'the window says what it wrote and where the backups are', (await lines()).includes('已寫入：Claude Code hook、Claude Code 狀態列、agy hook、Codex hook') && (await lines()).includes(`備份：~/.claude/${claudeBackups[0]}`), await lines());
  check(s, 'it says to trust the hook in Codex with /hooks', (await lines()).includes('到 Codex 裡輸入 /hooks，把 Pixel Office 的 hook 設成信任（Codex 規定新的 hook 要先信任才會執行）'), await lines());
  await shot('written');

  await press('Escape');
  await waitState('setup=null');
  check(s, 'closing remembers the state, so it will not open by itself again', readFileSync(join(s.scratch.dataDir, 'setup.json'), 'utf8').includes('hooks:installed,statusline:wrapped,agy:installed,codex:installed'), readFileSync(join(s.scratch.dataDir, 'setup.json'), 'utf8'));

  await press('m');
  await waitState('modelMenu.step=home');
  await press('ArrowUp');
  await press('ArrowUp');
  await waitState('modelMenu.homeItem=setup');
  await shot('menu-row');
  await press('Enter');
  await waitState('setup.step=items');
  check(s, 'M then 模型 hook 設定 opens it again, the menu closed', (await readState(s)).modelMenu?.open === false, (await readState(s)).modelMenu);
  for (let i = 0; i < 8 && (await setupOf())?.row !== 'remove'; i++) await press('ArrowDown');
  await press('Enter');
  await waitState('setup.op=remove');
  await shot('remove-confirm');
  await press('Enter');
  await waitState('setup.items.0.status=missing');
  await waitState('setup.items.3.status=missing');
  check(s, '全部拿掉 puts the settings back byte for byte, and empties agy of the office block', readFileSync(settingsFile, 'utf8') === original && readFileSync(agyFile, 'utf8').trim() === '{}', { settings: readFileSync(settingsFile, 'utf8'), agy: readFileSync(agyFile, 'utf8') });
  check(s, "全部拿掉 gives Codex's hooks.json back byte for byte and deletes the shim", readFileSync(codexFile, 'utf8') === codexOriginal && !existsSync(shimFile), readFileSync(codexFile, 'utf8'));
  await shot('removed');
  await press('Escape');
}

/**
 * The tutorial (12/10 第 7 點) on a first start: it opens by itself once and remembers it in the data dir; ←→ turn
 * every page with its picture loaded, stopping at both ends, and the player never walks; Enter on the last page opens
 * the cabinet's manual; the menu's 「使用說明」 opens it again, and a click outside closes it without a walk.
 */
async function tutorialJourney(s: Session): Promise<void> {
  const { press, shot, waitState, tile } = stepsFor(s);
  const settings = join(s.scratch.dataDir, 'settings.json');
  const seen = () => (existsSync(settings) ? readFileSync(settings, 'utf8') : '');
  const picture = () =>
    s.page.locator('#tutorial img').evaluate((img: HTMLImageElement) => ({ src: img.getAttribute('src'), alt: img.alt, width: img.naturalWidth, height: img.naturalHeight }));
  const lines = () => s.page.locator('#tutorial > div').allTextContents();

  // The demo data has seen it already: only a first start opens it by itself.
  const opened = await until(s, async () => (await readState(s)).tutorial, (t) => t !== null);
  if (opened === null) throw new Error(`the tutorial did not open by itself, so this is no first start: ${SKILL} app --journey tutorial ${TUTORIAL_ARGS}`);
  await waitState('tutorial.page=1');
  await until(s, async () => seen(), (text) => text.includes('"tutorialSeen": true'));
  check(s, 'a first start opens the tutorial by itself on its first page, and settings.json in the data dir says it was seen', JSON.parse(seen()).tutorialSeen === true, seen());
  const start = await tile();
  await press('ArrowLeft');
  check(s, '← on the first page stays there', (await readState(s)).tutorial?.page === 1, (await readState(s)).tutorial);

  for (const [i, page] of TUTORIAL_PAGES.entries()) {
    if (i > 0) await press('ArrowRight');
    await waitState(`tutorial.page=${i + 1}`);
    const loaded = await until(s, picture, (p) => p.width > 0);
    const text = await lines();
    check(
      s,
      `page ${i + 1} (${page.id}): its own picture loaded at ${TUTORIAL_IMAGE.width}×${TUTORIAL_IMAGE.height} with its words, the title, at most two lines and where it is`,
      show(loaded) === show({ src: `./${tutorialImage(page.id)}`, alt: page.alt, width: TUTORIAL_IMAGE.width, height: TUTORIAL_IMAGE.height }) && text[0] === `新手教學 · ${page.title}` && show(text.slice(1, -1)) === show(page.lines) && text.at(-1)!.startsWith(`${i + 1} / ${TUTORIAL_PAGES.length}`),
      { picture: loaded, text },
    );
    await shot(`page-${String(i + 1).padStart(2, '0')}-${page.id}`);
  }
  await press('ArrowRight');
  const last = await readState(s);
  check(s, '→ on the last page stays there, and no arrow walked the player', last.tutorial?.page === TUTORIAL_PAGES.length && sameTile(last.player.tile, start), { tutorial: last.tutorial, player: last.player });

  await press('Enter');
  await waitState('cabinet.tab=manual');
  check(s, "Enter on the last page closes the tutorial and opens the cabinet's manual", (await readState(s)).tutorial === null && (await readState(s)).cabinet?.selectedId === 'walking', (await readState(s)).cabinet);
  await press('Escape');
  await waitState('cabinet=null');

  await press('m');
  await waitState('modelMenu.step=home');
  await press('ArrowUp');
  await waitState('modelMenu.homeItem=help');
  await press('Enter');
  await waitState('tutorial.page=1');
  const standing = await tile();
  const outside = await perform(s, { kind: 'click', tile: { x: 2, y: 12 } });
  check(s, "a click outside the tutorial closes it, and the player does not walk there", outside.after.tutorial === null && sameTile(outside.after.player.tile, standing) && outside.after.player.route === null && outside.record.walking.movingSamples === 0, { tutorial: outside.after.tutorial, player: outside.after.player });
  await shot('closed-by-click');
}

const JOURNEYS: Record<string, (s: Session) => Promise<void>> = {
  'player-move': playerMove,
  'click-walk': clickWalk,
  'quota-red': quotaRed,
  'live-activity': liveActivity,
  'inspect-card': inspectCard,
  'model-switch': modelSwitch,
  'find-me': findMe,
  'file-cabinet': fileCabinet,
  'desk-monitor': deskMonitor,
  idle,
  subagents,
  'multi-project': multiProject,
  'auto-update': autoUpdate,
  'workflow-board': workflowBoard,
  setup: setupJourney,
  accounts: accountsJourney,
  tutorial: tutorialJourney,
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
          'idle-ms': { type: 'string' },
          'idle-seed': { type: 'string' },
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
  const idleVars = idleEnv(opts['idle-ms'], opts['idle-seed']);
  checkBuild();

  // Milliseconds and the driver's PID keep two runs started in the same second from sharing one evidence dir.
  const stamp = new Date().toISOString().replace(/[-:]/g, '');
  const evidence = join(EVIDENCE_ROOT, `${stamp}-${process.pid}-${opts.name ?? opts.journey ?? mode}`);
  mkdirSync(evidence, { recursive: true });
  const scratch = makeScratch(opts['missing-data-dir'] ?? false, idleVars);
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
      // Every window run proves it idles only when asked to: other journeys must see creatures stay on their seats.
      const threshold = (await readState(session)).idleThresholdMs;
      const asked = idleVars.PIXEL_OFFICE_IDLE_MS === undefined ? null : Number(idleVars.PIXEL_OFFICE_IDLE_MS);
      check(session, asked === null ? 'no --idle-ms: idleThresholdMs is null, so no creature leaves its seat to idle' : `--idle-ms ${asked}: idleThresholdMs is ${asked}`, threshold === asked, threshold);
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

