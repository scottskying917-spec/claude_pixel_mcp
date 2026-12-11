import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CODEX_LOGIN_FIRST, parseAgyModels, type CodexAccount } from '../../shared/model-switch.ts';
import type { ClaudeLaunch, CodexLaunch, ControllerId, ConversationEntry, QuotaStatus, SwitchLaunchChoice } from '../../shared/types.ts';
import type { ConversationList } from './agy-conversations-service.ts';
import type { AgyModelsList } from './agy-models-service.ts';
import { createModelSwitch, type ModelSwitchDeps } from './model-switch-service.ts';

const FIXTURE_MODELS = (parseAgyModels(readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'demo-data', 'agy-models.txt'), 'utf8')));
const PROJECT = 'C:\\Users\\demo\\work\\demo project';
/** Where the Claude Code conversation in use started, outside the project. */
const START = 'C:\\Users\\demo\\launched here';
const AGY_OPUS = 'agy:claude-opus-5-5-high';
const AGY_SONNET = 'agy:claude-sonnet-5-5-high';
const id = (n: number) => `a0000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const entry = (n: number, launchCwd: string | null = null): ConversationEntry => ({ id: id(n), modifiedMs: 1_800_000_000_000 - n * 60_000, active: false, snippet: `訊息${n}`, title: null, launchCwd });

/** What the switch did to the outside world, in order. */
let effects: string[];
let controller: ControllerId;
let opusStatus: QuotaStatus;
let deps: ModelSwitchDeps;
let agyList: ConversationList;
let claudeList: ConversationList;
let folders: Set<string>;
/** The `refresh` of each `agyModels.load()`. */
/** How each `agyModels.load()` was asked: `refresh`, or `cached` for the quick answer. */
let refreshes: ('refresh' | 'cached' | 'plain')[];
/** What the office knows of Codex (第 4 點), and what a check run now would say (null: the same). */
let codexAccount: CodexAccount;
let codexNow: CodexAccount | null;
let codexChecks: number;
/** The current room's saved launches, as index.ts keeps them: what `persist` last wrote. */
let launches: { claude: ClaudeLaunch | null; codex: CodexLaunch | null };

beforeEach(() => {
  effects = [];
  controller = 'claude';
  opusStatus = 'ok';
  codexAccount = { installed: false, login: 'unknown' };
  codexNow = null;
  codexChecks = 0;
  launches = { claude: null, codex: null };
  const list: AgyModelsList = { all: FIXTURE_MODELS, source: 'fixture', warning: null };
  let loaded = false;
  refreshes = [];
  agyList = { conversations: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => entry(n)), warning: null };
  // Started outside the project, in it, in a relative folder, and in one since deleted.
  claudeList = { conversations: [entry(21, START), entry(22, PROJECT), entry(23, 'relative\\dir'), entry(24, 'C:\\Users\\demo\\gone')], warning: null };
  folders = new Set([START, PROJECT]);
  deps = {
    agyModels: {
      load: async ({ refresh = false, cached = false } = {}) => ((loaded = true), refreshes.push(refresh ? 'refresh' : cached ? 'cached' : 'plain'), list),
      allowedIds: () => new Set(loaded ? list.all.map((m) => m.id) : []),
    },
    agyConversations: { load: (dir) => (effects.push(`list agy in ${dir}`), agyList) },
    claudeConversations: { load: (dir) => (effects.push(`list claude in ${dir}`), claudeList) },
    isDirectory: (path) => folders.has(path),
    knownProject: () => PROJECT,
    projectLabel: () => null,
    openTerminal: async (next, dir, launch, claude, codex, projectDir) =>
      (effects.push(`open ${next}${claudeText(claude)}${codex === null ? '' : ` -c ${codex.effort}`} in ${dir}${projectDir === dir ? '' : ` for ${projectDir}`}${launchText(launch)}`), true),
    saved: () => launches,
    codexAccount: () => codexAccount,
    checkCodex: async () => (codexChecks++, (codexAccount = codexNow ?? codexAccount)),
    persist: (next) => {
      effects.push(`persist ${next.controller}${claudeText(next.claude)}${next.codex === null ? '' : ` -c ${next.codex.effort}`}`);
      launches = { claude: next.claude, codex: next.codex };
    },
    store: { snapshot: () => ({ controller, creatures: [{ instanceId: 'model:opus', quota: { status: opusStatus } }] }), setController: (next) => void effects.push(`set ${(controller = next)}`) },
  };
});

const launchText = (launch: SwitchLaunchChoice) => (launch.kind === 'new' ? '' : ` (${launch.kind}${launch.kind === 'resume' ? ` ${launch.id}` : ''})`);
const claudeText = (claude: ClaudeLaunch | null) => (claude === null ? '' : ` --model ${claude.model} --effort ${claude.effort}`);
const select = (raw: unknown) => createModelSwitch(deps).select(raw);
const resume = (n: number) => ({ kind: 'resume', id: id(n) }) as const;
const opened = () => effects.filter((e) => e.startsWith('open'));

describe('list', () => {
  it('lists Claude Code\'s four rows, then every agy model by row, the current one marked, and the folder name only', async () => {
    controller = AGY_OPUS;
    const menu = await createModelSwitch(deps).list();
    expect(menu.rows.map((r) => r.key)).toEqual(['claude:opus', 'claude:sonnet', 'claude:haiku', 'claude:fable', 'agy:claude-opus-5-5', 'agy:claude-sonnet-5-5', 'agy:gemini-4-neon', 'agy:gemini-4-carbon', 'agy:gemini-4-hydrogen', 'agy:gemini-pro-orchestrator-neon', 'agy:gemini-pro-orchestrator', 'agy:gemini-pro-orchestrator-argon']);
    expect(menu.rows.flatMap((r) => r.efforts.map((e) => e.controller)).filter((c) => c !== 'claude')).toHaveLength(FIXTURE_MODELS.length);
    expect(menu.rows.filter((r) => r.current).map((r) => r.key)).toEqual(['agy:claude-opus-5-5']);
    expect(menu).toMatchObject({ projectName: 'demo project', modelsSource: 'fixture', warning: null, rescanned: false });
  });

  it('asks agy for its models again only when told to refresh, and says so; the quick answer only reads what main has (D7, 12/10 第 9 點, 審查 F1)', async () => {
    const service = createModelSwitch(deps);
    expect((await service.list()).rescanned).toBe(false);
    expect((await service.list({ refresh: true })).rescanned).toBe(true);
    expect(refreshes).toEqual(['cached', 'refresh']);
  });

  it('starts the Claude Code rows on the saved launch while Claude Code is the controller, and keeps it through a switch to agy (D4, D5)', async () => {
    launches.claude = { model: 'sonnet', effort: 'high' };
    const service = createModelSwitch(deps);
    const sonnet = (await service.list()).rows.find((r) => r.key === 'claude:sonnet')!;
    expect(sonnet).toMatchObject({ current: true });
    expect(sonnet.efforts[sonnet.start].effort).toBe('high');
    await service.select(AGY_OPUS);
    expect(effects.at(-2)).toBe(`persist ${AGY_OPUS} --model sonnet --effort high`);
    await service.select('claude', undefined, { model: 'fable', effort: 'max' });
    expect(effects.at(-2)).toBe('persist claude --model fable --effort max');
    const fable = (await service.list()).rows.find((r) => r.current)!;
    expect(fable.key).toBe('claude:fable');
    expect(fable.efforts[fable.start].effort).toBe('max');
  });

  it("names the project as its room's tab does, so twin folders of one name are told apart (優化第 4 點)", async () => {
    deps.projectLabel = () => 'demo project（work）';
    expect((await createModelSwitch(deps).list()).projectName).toBe('demo project（work）');
  });

  it('has no project name when no project is known, and never asks for one', async () => {
    deps.knownProject = () => undefined;
    deps.pickProject = async () => (effects.push('dialog'), PROJECT);
    expect((await createModelSwitch(deps).list()).projectName).toBeNull();
    expect(effects).toEqual([]);
  });

  it('prefers agy Opus only while Opus has run out under Claude Code, read from the same snapshot as the controller (M5)', async () => {
    expect((await createModelSwitch(deps).list()).preferAgyOpus).toBe(false);
    opusStatus = 'exhausted';
    expect(await createModelSwitch(deps).list()).toMatchObject({ preferAgyOpus: true });
    controller = AGY_OPUS;
    expect(await createModelSwitch(deps).list()).toMatchObject({ preferAgyOpus: false });
  });
});

describe('select', () => {
  it('opens the terminal in the project first, and only then saves the controller and moves the quota source', async () => {
    expect(await select(AGY_OPUS)).toEqual({ ok: true, controller: AGY_OPUS });
    expect(effects).toEqual([`open ${AGY_OPUS} in ${PROJECT}`, `persist ${AGY_OPUS}`, `set ${AGY_OPUS}`]);
  });

  it('switches back to Claude Code the same way', async () => {
    controller = AGY_OPUS;
    expect(await select('claude')).toEqual({ ok: true, controller: 'claude' });
    expect(effects).toEqual([`open claude in ${PROJECT}`, 'persist claude', 'set claude']);
  });

  it('opens Claude Code with the model and effort the menu chose, and saves them (12/9 D1, D5)', async () => {
    expect(await createModelSwitch(deps).select('claude', undefined, { model: 'haiku', effort: 'low' })).toEqual({ ok: true, controller: 'claude' });
    expect(effects).toEqual([`open claude --model haiku --effort low in ${PROJECT}`, 'persist claude --model haiku --effort low', 'set claude']);
  });

  it('opens any model agy lists, Low, XHigh and the Orchestrators included', async () => {
    for (const raw of ['agy:gemini-4-neon-low', 'agy:gemini-4-hydrogen-xhigh', 'agy:gemini-pro-orchestrator']) expect(await select(raw)).toEqual({ ok: true, controller: raw });
  });

  it.each([
    ['with an agy controller', AGY_OPUS, { model: 'opus', effort: 'high' }],
    ['an unknown alias', 'claude', { model: 'gpt', effort: 'high' }],
    ['an unknown effort', 'claude', { model: 'opus', effort: 'turbo' }],
    ['a string', 'claude', 'opus'],
    ['null', 'claude', null],
  ])('refuses a Claude Code launch %s: no terminal, nothing saved', async (_name, raw, claude) => {
    expect(await createModelSwitch(deps).select(raw, undefined, claude)).toEqual({ ok: false, error: 'not a model in the menu' });
    expect(effects).toEqual([]);
  });

  it.each([AGY_OPUS.replace('high', 'max'), 'agy:claude-opus;calc', 'agy:gemini-9-iron-high', 'agy:claude-opus-5-5', 'gemini', '', null, 42, { controller: AGY_OPUS }, [AGY_OPUS]])(
    'refuses %j: no terminal, nothing saved, controller unchanged',
    async (raw) => {
      expect(await select(raw)).toEqual({ ok: false, error: expect.any(String) });
      expect(effects).toEqual([]);
    },
  );

  it.each([
    ['returns false', async () => false],
    ['throws', async () => Promise.reject(new Error('isolated mode launches agy only through PIXEL_OFFICE_TERMINAL'))],
    // index.ts builds the plan before it has a promise, so the launcher's refusal arrives as a plain throw.
    ['throws before it returns a promise', () => {
      throw new Error('isolated mode launches agy only through PIXEL_OFFICE_TERMINAL');
    }],
  ])('a terminal that %s fails the switch and saves nothing', async (_name, openTerminal) => {
    deps.openTerminal = openTerminal;
    expect(await select(AGY_OPUS)).toEqual({ ok: false, error: expect.any(String) });
    expect(effects).toEqual([]);
  });

  it('a failed save fails the switch and leaves the quota source alone', async () => {
    deps.persist = () => {
      throw new Error('EPERM');
    };
    expect(await select(AGY_OPUS)).toEqual({ ok: false, error: expect.any(String) });
    expect(effects).toEqual([`open ${AGY_OPUS} in ${PROJECT}`]);
    expect(controller).toBe('claude');
  });

  it('with no known project and no folder picker (isolated mode), fails before any terminal', async () => {
    deps.knownProject = () => undefined;
    expect(await select(AGY_OPUS)).toEqual({ ok: false, error: expect.any(String) });
    expect(effects).toEqual([]);
  });

  it('with no known project, uses the folder the picker returns; a cancelled picker fails', async () => {
    deps.knownProject = () => undefined;
    deps.pickProject = async () => undefined;
    expect(await select(AGY_OPUS)).toEqual({ ok: false, error: expect.any(String) });
    expect(effects).toEqual([]);
    deps.pickProject = async () => 'C:\\Users\\demo\\picked';
    expect(await select(AGY_OPUS)).toEqual({ ok: true, controller: AGY_OPUS });
    expect(effects[0]).toBe(`open ${AGY_OPUS} in C:\\Users\\demo\\picked`);
  });

  it('refuses a non-id and switches back to Claude Code without asking agy for its list', async () => {
    let loads = 0;
    const load = deps.agyModels.load;
    deps.agyModels.load = () => (loads++, load());
    for (const raw of ['agy:claude-opus;calc', null, 42]) expect(await select(raw)).toEqual({ ok: false, error: expect.any(String) });
    expect(await select('claude')).toEqual({ ok: true, controller: 'claude' });
    expect(loads).toBe(0);
    expect(await select(AGY_OPUS)).toEqual({ ok: true, controller: AGY_OPUS });
    expect(loads).toBe(1);
  });

  it('refuses a second switch while one is under way, then accepts the next', async () => {
    let release!: () => void;
    deps.openTerminal = (next, dir) => new Promise((done) => (release = () => (effects.push(`open ${next} in ${dir}`), done(true))));
    const modelSwitch = createModelSwitch(deps);
    const first = modelSwitch.select(AGY_OPUS);
    await expect.poll(() => release).toBeDefined();
    expect(await modelSwitch.select('claude')).toEqual({ ok: false, error: expect.any(String) });
    release();
    expect(await first).toEqual({ ok: true, controller: AGY_OPUS });
    deps.openTerminal = async () => true;
    expect(await modelSwitch.select('claude')).toEqual({ ok: true, controller: 'claude' });
  });
});


describe('conversations (12/8 v2)', () => {
  const keys = (raw: unknown, modelSwitch = createModelSwitch(deps)) => modelSwitch.conversations(raw).then((menu) => menu.rows.map((r) => r.key));

  it('for an agy model: this project newest first, a new one, five more', async () => {
    expect(await keys(AGY_OPUS)).toEqual([`resume:${id(1)}`, 'new', ...[2, 3, 4, 5, 6].map((n) => `resume:${id(n)}`)]);
    expect(effects).toEqual([`list agy in ${PROJECT}`]);
  });

  it('for Claude Code: newest first, a new one, four more and its own picker, without asking agy anything', async () => {
    let modelLoads = 0;
    const load = deps.agyModels.load;
    deps.agyModels.load = () => (modelLoads++, load());
    expect(await keys('claude')).toEqual([`resume:${id(21)}`, 'new', ...[22, 23, 24].map((n) => `resume:${id(n)}`), 'resume-picker']);
    expect(effects).toEqual([`list claude in ${PROJECT}`]);
    expect(modelLoads).toBe(0);
  });

  it('labels each row with what the user last said, and passes a warning on', async () => {
    agyList = { conversations: [{ ...entry(1), active: true }], warning: '讀不到 agy 的對話清單，只能開新對話' };
    const menu = await createModelSwitch(deps).conversations(AGY_OPUS);
    expect(menu.rows[0].label).toMatch(/^訊息1（\d\d\/\d\d \d\d:\d\d · 進行中）$/);
    expect(menu.warning).toBe('讀不到 agy 的對話清單，只能開新對話');
  });

  it('with no known project: only a new one (and the picker), reading nothing and asking for no folder', async () => {
    deps.knownProject = () => undefined;
    deps.pickProject = async () => (effects.push('pick'), PROJECT);
    expect(await keys(AGY_OPUS)).toEqual(['new']);
    expect(await keys('claude')).toEqual(['new', 'resume-picker']);
    expect(effects).toEqual([]);
  });

  it('refuses a controller that is not in the menu', async () => {
    await expect(createModelSwitch(deps).conversations('agy:claude-opus;calc')).rejects.toThrow();
    expect(effects).toEqual([]);
  });
});

describe('select with a launch choice (12/8 v2)', () => {
  it('resumes an agy conversation it showed, in the project', async () => {
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations(AGY_OPUS);
    effects = [];
    expect(await modelSwitch.select(AGY_OPUS, resume(3))).toEqual({ ok: true, controller: AGY_OPUS });
    expect(effects).toEqual([`open ${AGY_OPUS} in ${PROJECT} (resume ${id(3)})`, `persist ${AGY_OPUS}`, `set ${AGY_OPUS}`]);
  });

  it("resumes a Claude Code conversation in the folder it started in, outside the project, still as the project's (its tab)", async () => {
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations('claude');
    expect(await modelSwitch.select('claude', resume(21))).toEqual({ ok: true, controller: 'claude' });
    expect(opened()).toEqual([`open claude in ${START} for ${PROJECT} (resume ${id(21)})`]);
  });

  it.each([
    [22, 'started in the project'],
    [23, 'whose start folder is not absolute'],
    [24, 'whose start folder is gone'],
  ])('runs conversation %i, %s, in the project', async (n) => {
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations('claude');
    expect(await modelSwitch.select('claude', resume(n))).toEqual({ ok: true, controller: 'claude' });
    expect(opened()).toEqual([`open claude in ${PROJECT} (resume ${id(n)})`]);
  });

  it('never takes a folder from the renderer: an extra field is dropped', async () => {
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations('claude');
    folders.add('C:\\Windows');
    expect(await modelSwitch.select('claude', { ...resume(22), cwd: 'C:\\Windows', launchCwd: 'C:\\Windows' })).toEqual({ ok: true, controller: 'claude' });
    expect(opened()).toEqual([`open claude in ${PROJECT} (resume ${id(22)})`]);
  });

  it('starts a new conversation or opens Claude Code own picker in the project', async () => {
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations('claude');
    expect(await modelSwitch.select('claude', { kind: 'resume-picker' })).toEqual({ ok: true, controller: 'claude' });
    expect(await modelSwitch.select('claude', { kind: 'new' })).toEqual({ ok: true, controller: 'claude' });
    expect(opened()).toEqual([`open claude in ${PROJECT} (resume-picker)`, `open claude in ${PROJECT}`]);
  });

  it('refuses a resume before any list was shown, an id the rows did not offer, and continue', async () => {
    expect(await createModelSwitch(deps).select(AGY_OPUS, resume(1))).toEqual({ ok: false, error: expect.any(String) });
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations(AGY_OPUS);
    // The seventh and eighth are listed by the source but not offered by the rows.
    for (const n of [7, 8, 99]) expect(await modelSwitch.select(AGY_OPUS, resume(n))).toEqual({ ok: false, error: expect.any(String) });
    await modelSwitch.conversations('claude');
    expect(await modelSwitch.select('claude', { kind: 'continue' })).toEqual({ ok: false, error: expect.any(String) });
    expect(opened()).toEqual([]);
  });
});

describe('what a resume may use (Neon review 12/8)', () => {
  it('an id shown for one controller cannot be resumed under another', async () => {
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations(AGY_OPUS);
    expect(await modelSwitch.select(AGY_SONNET, resume(1))).toEqual({ ok: false, error: expect.any(String) });
    expect(await modelSwitch.select('claude', resume(1))).toEqual({ ok: false, error: expect.any(String) });
    await modelSwitch.conversations('claude');
    expect(await modelSwitch.select(AGY_OPUS, resume(1))).toEqual({ ok: false, error: expect.any(String) });
    expect(opened()).toEqual([]);
  });

  it('a switch uses up the list it showed: the same id is refused until a list is shown again', async () => {
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations(AGY_OPUS);
    expect(await modelSwitch.select(AGY_OPUS, resume(2))).toEqual({ ok: true, controller: AGY_OPUS });
    expect(await modelSwitch.select(AGY_OPUS, resume(2))).toEqual({ ok: false, error: expect.any(String) });
    await modelSwitch.conversations(AGY_OPUS);
    expect(await modelSwitch.select(AGY_OPUS, resume(2))).toEqual({ ok: true, controller: AGY_OPUS });
  });

  it('a terminal that did not start keeps the list, so the same row can be tried again', async () => {
    let starts = 0;
    deps.openTerminal = async (next, dir, launch) => (effects.push(`open ${next} in ${dir}${launchText(launch)}`), ++starts > 1);
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations('claude');
    expect(await modelSwitch.select('claude', resume(21))).toEqual({ ok: false, error: expect.any(String) });
    expect(await modelSwitch.select('claude', resume(21))).toEqual({ ok: true, controller: 'claude' });
    expect(opened()).toEqual([`open claude in ${START} (resume ${id(21)})`, `open claude in ${START} (resume ${id(21)})`]);
  });

  it('a late list for a model left behind does not replace the newer one', async () => {
    const replies: (() => void)[] = [];
    const load = deps.agyModels.load;
    deps.agyModels.load = () => new Promise((done) => replies.push(() => done(load())));
    const modelSwitch = createModelSwitch(deps);
    const first = modelSwitch.conversations(AGY_OPUS);
    await expect.poll(() => replies.length).toBe(1);
    const second = modelSwitch.conversations(AGY_SONNET);
    await expect.poll(() => replies.length).toBe(2);
    replies[1]();
    await second;
    replies[0]();
    await first;
    deps.agyModels.load = load;
    expect(await modelSwitch.select(AGY_OPUS, resume(1))).toEqual({ ok: false, error: expect.any(String) });
    expect(await modelSwitch.select(AGY_SONNET, resume(1))).toEqual({ ok: true, controller: AGY_SONNET });
  });
});

describe('Codex as the controller (12/9 第 4 點 L5)', () => {
  it('is listed after Claude Code only once it is installed, marked when the last check said logged out', async () => {
    expect((await createModelSwitch(deps).list()).rows.some((r) => r.key === 'codex')).toBe(false);
    codexAccount = { installed: true, login: 'logged_out' };
    const rows = (await createModelSwitch(deps).list()).rows;
    expect(rows.map((r) => r.key).slice(3, 6)).toEqual(['claude:fable', 'codex', 'agy:claude-opus-5-5']);
    expect(rows[4]).toMatchObject({ label: 'ChatGPT · Codex', note: '（預設模型）（未登入）', blocked: CODEX_LOGIN_FIRST });
  });

  it('opens Codex at the effort chosen, then saves it beside Claude Code\'s launch', async () => {
    codexAccount = { installed: true, login: 'logged_in' };
    expect(await createModelSwitch(deps).select('codex', { kind: 'resume-picker' }, undefined, { effort: 'xhigh' })).toEqual({ ok: true, controller: 'codex' });
    expect(effects).toEqual([`open codex -c xhigh in ${PROJECT} (resume-picker)`, 'persist codex -c xhigh', 'set codex']);
  });

  it('an unknown login still opens (Codex asks itself); not installed or logged out does not', async () => {
    codexAccount = { installed: true, login: 'unknown' };
    expect(await createModelSwitch(deps).select('codex', { kind: 'new' }, undefined, { effort: 'low' })).toMatchObject({ ok: true });
    effects = [];
    codexAccount = { installed: true, login: 'logged_out' };
    expect(await createModelSwitch(deps).select('codex', { kind: 'new' })).toEqual({ ok: false, error: CODEX_LOGIN_FIRST });
    codexAccount = { installed: false, login: 'unknown' };
    expect(await createModelSwitch(deps).select('codex', { kind: 'new' })).toMatchObject({ ok: false });
    expect(opened()).toEqual([]);
  });

  it('checks Codex again on a switch when the last check said logged out, so a login made since counts (審查第 8 點)', async () => {
    codexAccount = { installed: true, login: 'logged_out' };
    codexNow = { installed: true, login: 'logged_in' };
    const service = createModelSwitch(deps);
    expect(await service.select('codex', { kind: 'new' }, undefined, { effort: 'high' })).toEqual({ ok: true, controller: 'codex' });
    expect(codexChecks).toBe(1);
    // Logged in, or unread, is not checked again: Codex asks for itself.
    for (const login of ['logged_in', 'unknown'] as const) {
      codexAccount = { installed: true, login };
      await service.select('codex', { kind: 'new' });
    }
    expect(codexChecks).toBe(1);
  });

  it('answers at once from the last check, and checks Codex again only on a refresh (12/10 第 9 點)', async () => {
    codexAccount = { installed: true, login: 'logged_out' };
    codexNow = { installed: true, login: 'logged_in' };
    const service = createModelSwitch(deps);
    expect((await service.list()).rows.find((r) => r.key === 'codex')).toMatchObject({ blocked: CODEX_LOGIN_FIRST });
    expect(codexChecks).toBe(0);
    expect((await service.list({ refresh: true })).rows.find((r) => r.key === 'codex')).toMatchObject({ label: 'ChatGPT · Codex', note: '（預設模型）', blocked: null });
    expect(codexChecks).toBe(1);
    // A login that ended since shows too: a refresh checks whatever the last check said.
    codexNow = { installed: true, login: 'logged_out' };
    expect((await service.list({ refresh: true })).rows.find((r) => r.key === 'codex')).toMatchObject({ blocked: CODEX_LOGIN_FIRST });
    expect(codexChecks).toBe(2);
  });

  it('a refresh with Codex not installed runs no check, and a failed check keeps the last answer', async () => {
    const service = createModelSwitch(deps);
    expect((await service.list({ refresh: true })).rows.some((r) => r.key === 'codex')).toBe(false);
    expect(codexChecks).toBe(0);
    codexAccount = { installed: true, login: 'logged_in' };
    deps.checkCodex = () => (codexChecks++, Promise.reject(new Error('status failed')));
    expect((await createModelSwitch(deps).list({ refresh: true })).rows.find((r) => r.key === 'codex')).toMatchObject({ blocked: null });
    expect(codexChecks).toBe(1);
  });

  it('a refresh and a switch while a slow check runs share it: one run (第 2 輪第 3 點)', async () => {
    codexAccount = { installed: true, login: 'logged_out' };
    let finish!: () => void;
    deps.checkCodex = () => (codexChecks++, new Promise((done) => (finish = () => done((codexAccount = { installed: true, login: 'logged_in' })))));
    const service = createModelSwitch(deps);
    const refreshed = service.list({ refresh: true });
    const switched = service.select('codex', { kind: 'new' });
    // The last answers still come at once meanwhile.
    expect((await service.list()).rows.find((r) => r.key === 'codex')).toMatchObject({ blocked: CODEX_LOGIN_FIRST });
    expect(codexChecks).toBe(1);
    finish();
    expect((await refreshed).rows.find((r) => r.key === 'codex')).toMatchObject({ blocked: null });
    expect(await switched).toEqual({ ok: true, controller: 'codex' });
    expect(codexChecks).toBe(1);
  });

  it('refuses a Codex effort with another controller, a bad effort, and a resume by id', async () => {
    codexAccount = { installed: true, login: 'logged_in' };
    const service = createModelSwitch(deps);
    expect(await service.select('claude', { kind: 'new' }, undefined, { effort: 'high' })).toMatchObject({ ok: false });
    expect(await service.select('codex', { kind: 'new' }, undefined, { effort: 'max' })).toMatchObject({ ok: false });
    expect(await service.select('codex', resume(1), undefined, { effort: 'high' })).toMatchObject({ ok: false });
    expect(opened()).toEqual([]);
  });

  it('its second step is fixed: a new one or Codex\'s own list, reading no conversation files; none while it is not installed', async () => {
    await expect(createModelSwitch(deps).conversations('codex')).rejects.toThrow(/not a model/);
    codexAccount = { installed: true, login: 'logged_in' };
    const menu = await createModelSwitch(deps).conversations('codex');
    expect(menu.rows.map((r) => [r.key, r.label])).toEqual([
      ['new', '開新對話（讀 STATE.md）'],
      ['resume-picker', '從 Codex 的對話清單挑…'],
    ]);
    expect(effects).toEqual([]);
  });
});

describe("mayStart: a room's terminal with no menu (12/10 第 11 點 審查第 3 點)", () => {
  it('allows Claude Code, and an agy model only when agy lists it', async () => {
    const service = createModelSwitch(deps);
    expect(await service.mayStart('claude')).toBe(true);
    expect(await service.mayStart(AGY_OPUS)).toBe(true);
    expect(await service.mayStart('agy:claude-opus-9-9-high')).toBe(false);
  });

  it('allows Codex only when installed and not logged out by its last check, which it never runs again', async () => {
    const service = createModelSwitch(deps);
    expect(await service.mayStart('codex')).toBe(false);
    codexAccount = { installed: true, login: 'logged_out' };
    codexNow = { installed: true, login: 'logged_in' };
    expect(await service.mayStart('codex')).toBe(false);
    expect(codexChecks).toBe(0);
    codexAccount = { installed: true, login: 'logged_in' };
    expect(await service.mayStart('codex')).toBe(true);
    expect(effects).toEqual([]);
  });
});
