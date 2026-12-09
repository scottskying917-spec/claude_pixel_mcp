import { readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { menuModels, parseAgyModels } from '../../shared/model-switch.ts';
import type { ControllerId, ConversationEntry, QuotaStatus, SwitchLaunchChoice } from '../../shared/types.ts';
import type { ConversationList } from './agy-conversations-service.ts';
import type { AgyModelsList } from './agy-models-service.ts';
import { createModelSwitch, type ModelSwitchDeps } from './model-switch-service.ts';

const FIXTURE_MODELS = menuModels(parseAgyModels(readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'demo-data', 'agy-models.txt'), 'utf8')));
/** This platform's root, so the folders below are absolute where the tests run: `C:\Users\…` on Windows, `/Users/…` elsewhere. */
const ROOT = sep === '\\' ? 'C:\\' : '/';
const PROJECT = join(ROOT, 'Users', 'demo', 'work', 'demo project');
/** Where the Claude Code conversation in use started, outside the project. */
const START = join(ROOT, 'Users', 'demo', 'launched here');
const AGY_OPUS = 'agy:claude-opus-5-5-high';
const AGY_SONNET = 'agy:claude-sonnet-5-5-high';
const id = (n: number) => `a0000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const entry = (n: number, launchCwd: string | null = null): ConversationEntry => ({ id: id(n), modifiedMs: 1_800_000_000_000 - n * 60_000, active: false, snippet: `訊息${n}`, launchCwd });

/** What the switch did to the outside world, in order. */
let effects: string[];
let controller: ControllerId;
let opusStatus: QuotaStatus;
let deps: ModelSwitchDeps;
let agyList: ConversationList;
let claudeList: ConversationList;
let folders: Set<string>;

beforeEach(() => {
  effects = [];
  controller = 'claude';
  opusStatus = 'ok';
  const list: AgyModelsList = { models: FIXTURE_MODELS, all: FIXTURE_MODELS, source: 'fixture', warning: null };
  let loaded = false;
  agyList = { conversations: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => entry(n)), warning: null };
  // Started outside the project, in it, in a relative folder, and in one since deleted.
  claudeList = { conversations: [entry(21, START), entry(22, PROJECT), entry(23, 'relative\\dir'), entry(24, join(ROOT, 'Users', 'demo', 'gone'))], warning: null };
  folders = new Set([START, PROJECT]);
  deps = {
    agyModels: {
      load: async () => ((loaded = true), list),
      allowedIds: () => new Set(loaded ? list.models.map((m) => m.id) : []),
    },
    agyConversations: { load: (dir) => (effects.push(`list agy in ${dir}`), agyList) },
    claudeConversations: { load: (dir) => (effects.push(`list claude in ${dir}`), claudeList) },
    isDirectory: (path) => folders.has(path),
    knownProject: () => PROJECT,
    openTerminal: async (next, dir, launch) => (effects.push(`open ${next} in ${dir}${launchText(launch)}`), true),
    persist: (next) => void effects.push(`persist ${next}`),
    store: { snapshot: () => ({ controller, creatures: [{ instanceId: 'model:opus', quota: { status: opusStatus } }] }), setController: (next) => void effects.push(`set ${(controller = next)}`) },
  };
});

const launchText = (launch: SwitchLaunchChoice) => (launch.kind === 'new' ? '' : ` (${launch.kind}${launch.kind === 'resume' ? ` ${launch.id}` : ''})`);
const select = (raw: unknown) => createModelSwitch(deps).select(raw);
const resume = (n: number) => ({ kind: 'resume', id: id(n) }) as const;
const opened = () => effects.filter((e) => e.startsWith('open'));

describe('list', () => {
  it('lists Claude Code, then the menu models (Opus, Sonnet, Neon, Carbon at Medium and High), with the current controller and the folder name only', async () => {
    controller = AGY_OPUS;
    const menu = await createModelSwitch(deps).list();
    expect(menu.options.map((o) => o.controller)).toEqual(['claude', ...FIXTURE_MODELS.map((m) => `agy:${m.id}`)]);
    expect(menu).toMatchObject({ controller: AGY_OPUS, projectName: 'demo project', modelsSource: 'fixture', warning: null });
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
    expect(await createModelSwitch(deps).list()).toMatchObject({ controller: 'claude', preferAgyOpus: true });
    controller = AGY_OPUS;
    expect(await createModelSwitch(deps).list()).toMatchObject({ controller: AGY_OPUS, preferAgyOpus: false });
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

  it.each([AGY_OPUS.replace('high', 'xhigh'), 'agy:claude-opus;calc', 'agy:gemini-4-neon-low', 'agy:claude-opus-5-5-low', 'gemini', '', null, 42, { controller: AGY_OPUS }, [AGY_OPUS]])(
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

  it('resumes a Claude Code conversation in the folder it started in, outside the project', async () => {
    const modelSwitch = createModelSwitch(deps);
    await modelSwitch.conversations('claude');
    expect(await modelSwitch.select('claude', resume(21))).toEqual({ ok: true, controller: 'claude' });
    expect(opened()).toEqual([`open claude in ${START} (resume ${id(21)})`]);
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
