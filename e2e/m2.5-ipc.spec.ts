import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findWindowsTerminal, switchTerminalCommand } from '../src/shared/launcher.ts';
import { linkExists, terminalPrograms } from '../src/shared/system-exe.ts';
import { DEMO_AGY, DEMO_CLAUDE, DEMO_ROWS, seedDemoConversations } from '../fixtures/conversation-fixtures.ts';
import { firstRoomTab } from '../fixtures/terminal-tab.ts';
import type { ClaudeLaunch, ControllerId, CreatureDump, ModelId, SwitchLaunchChoice } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const AGY_OPUS = 'agy:claude-opus-5-5-high';
const AGY_CARBON = 'agy:gemini-4-carbon-high';
/** Every model in the fixture: since 12/9 the menu offers them all. */
const FIXTURE_AGY_IDS = readFileSync(join(ROOT, 'fixtures', 'demo-data', 'agy-models.txt'), 'utf8').split('\n').filter((line) => line.includes('\t')).map((line) => line.split('\t')[0]);
/** The menu's rows from the fixture (12/9 D2). */
const FIXTURE_ROWS = ['claude:opus', 'claude:sonnet', 'claude:haiku', 'claude:fable', 'agy:claude-opus-5-5', 'agy:claude-sonnet-5-5', 'agy:gemini-4-neon', 'agy:gemini-4-carbon', 'agy:gemini-4-hydrogen', 'agy:gemini-pro-orchestrator-neon', 'agy:gemini-pro-orchestrator', 'agy:gemini-pro-orchestrator-argon'];

let dir: string;
let dataDir: string;
let project: string;
let record: string;
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let page: Page;

function emit(args: string[]): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

/** An isolated office bound to `project`; every terminal it opens is the fake one. */
async function open(): Promise<void> {
  app = await electron.launch({ args: ['.', '--project', project], cwd: ROOT, env });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
}

const state = () => page.evaluate(() => window.__pixelOffice.state());
const creature = async (id: ModelId): Promise<CreatureDump> => (await state()).creatures.find((c) => c.id === id)!;
const expectCreature = (id: ModelId, fields: Partial<CreatureDump>) => expect.poll(() => creature(id), { timeout: 10_000 }).toMatchObject(fields);
const switchTo = (controller: string) => page.evaluate((c) => window.pixelApi.switchController(c as ControllerId), controller);
/** A switch as the menu sends it for a Claude Code row: no conversation picked, and Claude Code's model and effort. */
const switchClaude = (claude: unknown) => page.evaluate((k) => window.pixelApi.switchController('claude', undefined, k as ClaudeLaunch), claude);
const controllerFile = () => join(dataDir, 'electron-user-data', 'controller.json');
/** The project's own entry in controller.json: each room keeps its own controller (12/10 第 11 點). */
/** The project's own choice, kept by its folder: resolved, and in lower case on Windows (優化第 4 點). */
const savedController = () => (JSON.parse(readFileSync(controllerFile(), 'utf8')) as { projects: Record<string, unknown> }).projects[resolve(project).toLowerCase()];
/** What the fake terminal was asked to start, and the folder it ran in. */
const terminal = () => JSON.parse(readFileSync(record, 'utf8')) as { plan: { file: string; args: string[]; cwd: string }; cwd: string };
/** What the real terminal would run, in `at`: the project, or where a resumed Claude Code conversation started. */
const realPlan = (controller: ControllerId, launch?: SwitchLaunchChoice, at = project, claude: ClaudeLaunch | null = null) => ({
  // The tab is the project's, even when a resumed conversation runs where it started (12/10 分頁).
  ...switchTerminalCommand({ system: terminalPrograms(), projectDir: at, wtPath: findWindowsTerminal(process.env, linkExists), controller, launch, claude, tab: firstRoomTab(project) }),
  cwd: at,
});

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  project = join(dir, 'demo project');
  mkdirSync(project);
  const fake = join(dir, 'fake-terminal.cjs');
  record = join(dir, 'terminal.json');
  writeFileSync(fake, `require('fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ plan: JSON.parse(process.argv[2]), cwd: process.cwd() }));\n`);
  env = { ...(process.env as Record<string, string>), PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake };
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('M2.5-U2 the model switch IPC opens a new terminal, then moves the controller and Opus quota for good', async () => {
  emit(['quota', '--model', 'opus', '--used', '10']); // statusline: Opus reads 45% (the fixture's 7d window is tighter)
  await open();
  await expectCreature('opus', { quotaColor: 'normal', remainingPct: 45 });

  await test.step('the menu lists Claude Code four ways, then every fixture model by row, with the folder name only', async () => {
    const menu = await page.evaluate(() => window.pixelApi.listModelOptions());
    expect(menu.rows.map((r) => r.key)).toEqual(FIXTURE_ROWS);
    expect(menu.rows.flatMap((r) => r.efforts.map((e) => e.controller)).filter((c) => c !== 'claude').sort()).toEqual(FIXTURE_AGY_IDS.map((id) => `agy:${id}`).sort());
    expect(menu.rows.filter((r) => r.current).map((r) => r.key)).toEqual(['claude:opus']);
    expect(menu).toMatchObject({ projectName: 'demo project', modelsSource: 'fixture', warning: null, rescanned: false });
    expect(await page.evaluate(() => window.pixelApi.listModelOptions({ refresh: true }))).toMatchObject({ rescanned: true, rows: menu.rows });
  });

  await test.step('an invalid id, or a Claude Code launch that is not whitelisted or not for Claude Code, is refused: no terminal, no file, nothing changes', async () => {
    for (const bad of ['agy:claude-opus;calc', 'agy:gemini-4-neon-max', 'agy:gemini-9-iron-high']) expect(await switchTo(bad)).toEqual({ ok: false, error: expect.any(String) });
    for (const bad of [{ model: 'opus', effort: 'turbo' }, { model: 'opus --dangerously-skip-permissions', effort: 'high' }, 'opus']) expect(await switchClaude(bad)).toEqual({ ok: false, error: 'not a model in the menu' });
    expect(await page.evaluate(() => window.pixelApi.switchController('agy:claude-opus-5-5-high', undefined, { model: 'opus', effort: 'high' }))).toEqual({ ok: false, error: 'not a model in the menu' });
    expect(existsSync(record)).toBe(false);
    expect(existsSync(controllerFile())).toBe(false);
    expect((await state()).controller).toBe('claude');
    expect(await creature('opus')).toMatchObject({ quotaColor: 'normal', remainingPct: 45 });
  });

  await test.step('switching to agy opens its terminal in the project, saves the choice in the isolated userData and moves Opus', async () => {
    expect(await switchTo(AGY_OPUS)).toEqual({ ok: true, controller: AGY_OPUS });
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan(AGY_OPUS), cwd: project });
    expect(savedController()).toEqual({ controller: AGY_OPUS });
    await expect.poll(async () => (await state()).controller).toBe(AGY_OPUS);
    // The fixture's Claude group has only 1970 resets: no reading, so gray.
    await expectCreature('opus', { quotaColor: 'gray', remainingPct: null });
    expect(await creature('sonnet')).toMatchObject({ quotaColor: 'normal', remainingPct: 45 });
    emit(['quota', '--model', 'agy-claude', '--remaining', '5']);
    await expectCreature('opus', { quotaColor: 'yellow', remainingPct: 5 });
  });

  await test.step('after a restart on the same data dir, agy is still the controller and Opus still reads it', async () => {
    await app!.close();
    await open();
    expect((await state()).controller).toBe(AGY_OPUS);
    await expectCreature('opus', { quotaColor: 'yellow', remainingPct: 5 });
  });

  await test.step("switching to agy Carbon opens agy with that model, and Opus's seat reads the Gemini group like Neon (12/8)", async () => {
    rmSync(record);
    expect(await switchTo(AGY_CARBON)).toEqual({ ok: true, controller: AGY_CARBON });
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan(AGY_CARBON), cwd: project });
    expect(savedController()).toEqual({ controller: AGY_CARBON });
    const neon = await creature('neon');
    // Not the agy Claude group's 5% from the step above.
    expect(neon.remainingPct).not.toBe(5);
    await expectCreature('opus', { quotaColor: neon.quotaColor, remainingPct: neon.remainingPct });
  });

  await test.step('switching back to Claude Code opens claude with the chosen model and effort, saves them, and puts the statusline back', async () => {
    rmSync(record);
    const sonnet = { model: 'sonnet', effort: 'xhigh' } as const;
    expect(await switchClaude(sonnet)).toEqual({ ok: true, controller: 'claude' });
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan('claude', undefined, project, sonnet), cwd: project });
    expect(terminal().plan.args.at(-1)).toBe('claude --model sonnet --effort xhigh');
    expect(savedController()).toEqual({ controller: 'claude', claude: sonnet });
    await expectCreature('opus', { quotaColor: 'normal', remainingPct: 45 });
    expect((await state()).controller).toBe('claude');
  });

  await test.step('a switch to agy keeps Claude Code\'s launch, and after a restart the menu starts Claude Code there', async () => {
    rmSync(record);
    expect(await switchTo(AGY_OPUS)).toEqual({ ok: true, controller: AGY_OPUS });
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(savedController()).toEqual({ controller: AGY_OPUS, claude: { model: 'sonnet', effort: 'xhigh' } });
    rmSync(record);
    expect(await switchTo('claude')).toEqual({ ok: true, controller: 'claude' });
    // Claude Code started with no model chosen keeps none.
    expect(savedController()).toEqual({ controller: 'claude' });
    expect(await switchClaude({ model: 'haiku', effort: 'low' })).toEqual({ ok: true, controller: 'claude' });
    await app!.close();
    await open();
    const haiku = (await page.evaluate(() => window.pixelApi.listModelOptions())).rows.find((r) => r.current)!;
    expect(haiku.key).toBe('claude:haiku');
    expect(haiku.efforts[haiku.start].effort).toBe('low');
  });
});

test('M2.5 (12/8 v2) the conversation IPC: this project own conversations by what the user last said, resumed only by a shown id, where it started', async () => {
  const start = join(dir, 'launched here; 起點');
  seedDemoConversations({ dataDir, projectDir: project, startDir: start, otherDir: join(dir, 'other project') });
  await open();
  const listConversations = (controller: string) => page.evaluate((c) => window.pixelApi.listConversations(c as ControllerId), controller);
  const switchWith = (controller: string, choice: unknown) =>
    page.evaluate(([c, k]) => window.pixelApi.switchController(c as ControllerId, k as SwitchLaunchChoice), [controller, choice] as const);
  const rows = async (controller: string) => (await listConversations(controller)).rows;
  const keys = async (controller: string) => (await rows(controller)).map((r) => r.key);
  const resume = (id: string) => ({ kind: 'resume', id }) as const;

  await test.step('newest first, each row what the user last said; never a /plan run, another project or one without its file', async () => {
    const claude = await rows('claude');
    expect(claude.map((r) => r.key)).toEqual([`resume:${DEMO_CLAUDE.current}`, 'new', `resume:${DEMO_CLAUDE.older}`, 'resume-picker']);
    expect(claude[0].label).toMatch(new RegExp(`^${DEMO_ROWS[DEMO_CLAUDE.current]}（\\d\\d/\\d\\d \\d\\d:\\d\\d · 進行中）$`));
    expect(claude[2].label).toMatch(new RegExp(`^${DEMO_ROWS[DEMO_CLAUDE.older]}（\\d\\d/\\d\\d \\d\\d:\\d\\d）$`));
    const agy = await rows(AGY_OPUS);
    expect(agy.map((r) => r.key)).toEqual([`resume:${DEMO_AGY.recent}`, 'new', `resume:${DEMO_AGY.handoff}`, `resume:${DEMO_AGY.subfolder}`]);
    expect(agy.map((r) => r.label.replace(/（[^（]*）$/, ''))).toEqual([DEMO_ROWS[DEMO_AGY.recent], '開新對話', '接手未完成的工作', DEMO_ROWS[DEMO_AGY.subfolder]]);
    expect(agy[0].label).toContain(' · 進行中）');
    await expect(listConversations('agy:claude-opus;calc')).rejects.toThrow(/not a model in the menu/);
  });

  await test.step('an id it never showed, or showed for the other controller, is refused: no terminal', async () => {
    for (const bad of [DEMO_AGY.plan, DEMO_AGY.otherProject, DEMO_AGY.orphan, DEMO_CLAUDE.current, `${DEMO_AGY.recent}; calc`]) {
      expect(await switchWith(AGY_OPUS, resume(bad)), bad).toEqual({ ok: false, error: expect.any(String) });
    }
    expect(await switchWith('claude', resume(DEMO_CLAUDE.current))).toEqual({ ok: false, error: expect.any(String) });
    expect(await switchWith(AGY_OPUS, { kind: 'continue' })).toEqual({ ok: false, error: expect.any(String) });
    expect(existsSync(record)).toBe(false);
  });

  await test.step('resuming an agy conversation runs agy with --conversation and no prompt, in the project', async () => {
    expect(await switchWith(AGY_OPUS, resume(DEMO_AGY.recent))).toEqual({ ok: true, controller: AGY_OPUS });
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan(AGY_OPUS, resume(DEMO_AGY.recent)), cwd: project });
    // Marked as the controller for agy's hook; wt reads `\;` as a plain `;`.
    expect(terminal().plan.args.at(-1)!.replaceAll('\\;', ';')).toBe(`$env:PIXEL_OFFICE_AGY_ROLE='controller'; try { agy --model claude-opus-5-5-high --conversation ${DEMO_AGY.recent} } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`);
  });

  await test.step('resuming the Claude Code conversation in use runs claude --resume in the folder it started in', async () => {
    rmSync(record);
    await listConversations('claude');
    expect(await switchWith('claude', { ...resume(DEMO_CLAUDE.current), cwd: project })).toEqual({ ok: true, controller: 'claude' });
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan('claude', resume(DEMO_CLAUDE.current), start), cwd: start });
    expect(terminal().plan.args.at(-1)).toBe(`claude --resume ${DEMO_CLAUDE.current}`);
  });

  await test.step('Claude Code own picker opens in the project', async () => {
    rmSync(record);
    await listConversations('claude');
    expect(await switchWith('claude', { kind: 'resume-picker' })).toEqual({ ok: true, controller: 'claude' });
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(terminal()).toEqual({ plan: realPlan('claude', { kind: 'resume-picker' }), cwd: project });
  });

  await test.step('with neither agy nor Claude Code data: only a new one (and the picker), and no warning', async () => {
    rmSync(join(dataDir, 'agy'), { recursive: true });
    rmSync(join(dataDir, 'claude-projects'), { recursive: true });
    expect(await listConversations(AGY_OPUS)).toEqual({ controller: AGY_OPUS, rows: [{ key: 'new', choice: { kind: 'new' }, label: '開新對話（讀 STATE.md）' }], warning: null });
    expect(await keys('claude')).toEqual(['new', 'resume-picker']);
  });
});
