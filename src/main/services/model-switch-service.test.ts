import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { menuModels, parseAgyModels } from '../../shared/model-switch.ts';
import type { ControllerId, QuotaStatus } from '../../shared/types.ts';
import type { AgyModelsList } from './agy-models-service.ts';
import { createModelSwitch, type ModelSwitchDeps } from './model-switch-service.ts';

const FIXTURE_MODELS = menuModels(parseAgyModels(readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'demo-data', 'agy-models.txt'), 'utf8')));
const PROJECT = 'C:\\Users\\demo\\work\\demo project';
const AGY_OPUS = 'agy:claude-opus-5-5-high';

/** What the switch did to the outside world, in order. */
let effects: string[];
let controller: ControllerId;
let opusStatus: QuotaStatus;
let deps: ModelSwitchDeps;

beforeEach(() => {
  effects = [];
  controller = 'claude';
  opusStatus = 'ok';
  const list: AgyModelsList = { models: FIXTURE_MODELS, source: 'fixture', warning: null };
  let loaded = false;
  deps = {
    agyModels: {
      load: async () => ((loaded = true), list),
      allowedIds: () => new Set(loaded ? list.models.map((m) => m.id) : []),
    },
    knownProject: () => PROJECT,
    openTerminal: async (next, dir) => (effects.push(`open ${next} in ${dir}`), true),
    persist: (next) => void effects.push(`persist ${next}`),
    store: { snapshot: () => ({ controller, creatures: [{ instanceId: 'model:opus', quota: { status: opusStatus } }] }), setController: (next) => void effects.push(`set ${(controller = next)}`) },
  };
});

const select = (raw: unknown) => createModelSwitch(deps).select(raw);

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
