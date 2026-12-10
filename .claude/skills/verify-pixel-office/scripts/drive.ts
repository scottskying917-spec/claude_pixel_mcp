/// <reference path="../../../../src/renderer/global.d.ts" />
/**
 * Drives the real Pixel Office in a throwaway data dir and keeps the evidence under test-results/verify/.
 * Every run gets a fresh copy of fixtures/demo-data, a fake terminal, and its own Electron profile;
 * it never reads ~/.claude, never runs `claude`, and never opens a terminal. Usage: see USAGE or SKILL.md.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { _electron, type ElectronApplication } from 'playwright';
import { HOOK_PAYLOADS, SAFE_NAME, UsageError, idleEnv, parseActions, usage } from './actions.ts';
import { JOURNEY_ARGS, type JourneyName, shellLine } from './journey-args.ts';
import { fileCabinet, findMe } from './journeys/find-me.ts';
import { modelSwitch } from './journeys/model-switch.ts';
import { deskMonitor, idle, multiProject, subagents } from './journeys/office-life.ts';
import { clickWalk, inspectCard, liveActivity, playerMove, quotaRed } from './journeys/walk-and-look.ts';
import { accountsJourney, autoUpdate, setupJourney, tutorialJourney, workflowBoard } from './journeys/windows.ts';
import { EVIDENCE_ROOT, ROOT, type RunRecord, SKILL, type Session, applySetup, check, checkBuild, cleanupStale, controllerFile, guardSounds, guardToasts, inside, makeScratch, perform, readRun, readState, runOnce, show, teardown, writeRun } from './session.ts';

const USAGE = `usage:
  ${SKILL} app (--journey <name> | --do "<action> ...") [setup] [-- <app args>]
  ${SKILL} cli [setup] [--expect-code N] -- <app args>
  ${SKILL} cleanup
setup:   --name <label>  --mkdir <name>  --set <file>=<text>  --emit "<emit.ts args>"  --missing-data-dir
         --idle-ms <ms> [--idle-seed <n>]   (the app idles after <ms> with nothing to do; without it, never)
actions: press:<Key>  hold:<Key>:<ms>  click:<x>,<y>  wait:<ms>  state[:label]  shot[:label]  focus:other  focus:office
         emit:"<emit.ts args>"  emit-hook:<${Object.keys(HOOK_PAYLOADS).join('|')}>
         wait-state:<path>=<value>   (a dotted path from the state root, or creature:<id>.<field>)
journeys: ${Object.keys(JOURNEY_ARGS).join('  ')}
          ${SKILL.replace('drive.ts', 'all.ts')} [<journey> ...] runs them all (or the ones named) with what each needs:
${Object.entries(JOURNEY_ARGS)
  .filter(([, args]) => args.length > 0)
  .map(([name, args]) => `          ${name.padEnd(14)} ${shellLine(args)}`)
  .join('\n')}
--do and --emit split their text like a shell: quotes group words, e.g. --do 'emit:"quota --model neon --remaining 5"'.
App args may use {tmp} (this run's scratch dir) and {evidence} (its evidence dir).`;

const JOURNEYS: Record<JourneyName, (s: Session) => Promise<void>> = {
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
  const journey = opts.journey === undefined ? undefined : (JOURNEYS[opts.journey as JourneyName] ?? usage(`unknown journey: ${opts.journey} (have: ${Object.keys(JOURNEYS).join(', ')})`));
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
