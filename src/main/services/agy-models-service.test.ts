import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgyModelsService, runAgyModels, type AgyModelsRunner } from './agy-models-service.ts';

const execFile = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFile }));

const FIXTURE = readFileSync(resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'demo-data', 'agy-models.txt'), 'utf8');
/** Every model in the fixture, in agy's order: since 12/9 the menu offers them all. */
const FIXTURE_IDS = FIXTURE.split('\n').filter((line) => line.includes('\t')).map((line) => line.split('\t')[0]);
const MINUTE = 60_000;

let dir: string;
let cachePath: string;
let calls: number;
let clock: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-agy-models-'));
  cachePath = join(dir, 'user-data', 'agy-models.txt');
  calls = 0;
  clock = 1_000_000;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A runner that counts its calls and answers with `answer()`. */
const runner =
  (answer: () => Promise<string>): AgyModelsRunner =>
  () => {
    calls++;
    return answer();
  };
const service = (mode: 'isolated' | 'default', run: AgyModelsRunner) => createAgyModelsService({ mode, cachePath, run, now: () => clock });

describe('isolated mode', () => {
  it('reads only the data dir file and never runs agy, even with a runner passed', async () => {
    writeFileSync(join(dir, 'agy-models.txt'), FIXTURE);
    cachePath = join(dir, 'agy-models.txt');
    const models = service('isolated', runner(async () => FIXTURE));
    const list = await models.load();
    expect(list.all.map((m) => m.id)).toEqual(FIXTURE_IDS);
    expect(list).toMatchObject({ source: 'fixture', warning: null });
    expect([...models.allowedIds()]).toEqual(FIXTURE_IDS);
    expect(calls).toBe(0);
  });

  it('reads the file again only on a rescan: a list changed since shows then (12/10 第 9 點)', async () => {
    cachePath = join(dir, 'agy-models.txt');
    writeFileSync(cachePath, FIXTURE);
    const models = service('isolated', runner(async () => FIXTURE));
    await models.load();
    writeFileSync(cachePath, `${FIXTURE.trimEnd()}\ngemini-9-new\tGemini 9 New\n`);
    expect((await models.load()).all.map((m) => m.id)).toEqual(FIXTURE_IDS);
    expect((await models.load({ refresh: true })).all.map((m) => m.id)).toEqual([...FIXTURE_IDS, 'gemini-9-new']);
    expect(await models.load()).toMatchObject({ source: 'fixture', warning: null });
    expect([...models.allowedIds()]).toContain('gemini-9-new');
    expect(calls).toBe(0);
  });

  it('a missing file means no agy model and a short warning, still without running agy', async () => {
    const models = service('isolated', runner(async () => FIXTURE));
    const list = await models.load();
    expect(list).toMatchObject({ all: [], source: 'unavailable' });
    expect(list.warning).toEqual(expect.any(String));
    expect(models.allowedIds().size).toBe(0);
    expect(calls).toBe(0);
  });
});

describe('default mode', () => {
  it('runs agy, keeps the list for five minutes, then asks again', async () => {
    const models = service('default', runner(async () => FIXTURE));
    expect(await models.load()).toMatchObject({ source: 'live', warning: null });
    clock += 5 * MINUTE - 1;
    await models.load();
    expect(calls).toBe(1);
    clock += 1;
    await models.load();
    expect(calls).toBe(2);
    expect([...models.allowedIds()]).toEqual(FIXTURE_IDS);
  });

  it('a refresh runs agy again inside the five minutes, and later loads use its answer (D7)', async () => {
    let text = FIXTURE;
    const models = service('default', runner(async () => text));
    await models.load();
    text = `${FIXTURE}\ngemini-5-iron-high\tGemini 5 Iron (High)\n`;
    clock += MINUTE;
    expect((await models.load()).all).toHaveLength(20);
    expect(calls).toBe(1);
    expect((await models.load({ refresh: true })).all.map((m) => m.id)).toContain('gemini-5-iron-high');
    expect(calls).toBe(2);
    expect(models.allowedIds().has('gemini-5-iron-high')).toBe(true);
    expect((await models.load()).all).toHaveLength(21);
    expect(calls).toBe(2);
  });

  it('a cached load answers at once with the last answer, never waiting for a run or starting one (審查 F1)', async () => {
    let answer: () => Promise<string> = async () => FIXTURE;
    const models = service('default', runner(() => answer()));
    await models.load();
    // Past the five minutes a plain load would run agy; the cached one answers with what it has.
    clock += 10 * MINUTE;
    let finish!: (text: string) => void;
    answer = () => new Promise((done) => (finish = done));
    const refresh = models.load({ refresh: true });
    expect((await models.load({ cached: true })).all.map((m) => m.id)).toEqual(FIXTURE_IDS);
    expect(calls).toBe(2);
    finish(`${FIXTURE}\ngemini-9-new\tGemini 9 New`);
    expect((await refresh).all.map((m) => m.id)).toContain('gemini-9-new');
    expect((await models.load({ cached: true })).all.map((m) => m.id)).toContain('gemini-9-new');
    expect(calls).toBe(2);
  });

  it('a cached load before any answer reads the disk cache and leaves the next plain load to run agy', async () => {
    const first = service('default', runner(async () => FIXTURE));
    await first.load();
    calls = 0;
    const models = service('default', runner(async () => FIXTURE));
    expect(await models.load({ cached: true })).toMatchObject({ source: 'cache', warning: null });
    expect(models.allowedIds().size).toBe(FIXTURE_IDS.length);
    expect(calls).toBe(0);
    expect(await models.load()).toMatchObject({ source: 'live' });
    expect(calls).toBe(1);
  });

  it('a refresh during a run shares that run', async () => {
    let finish!: (text: string) => void;
    const models = service('default', runner(() => new Promise((done) => (finish = done))));
    const both = Promise.all([models.load(), models.load({ refresh: true })]);
    finish(FIXTURE);
    await both;
    expect(calls).toBe(1);
  });

  it('a failed refresh falls back to the disk cache with a warning', async () => {
    let answer: () => Promise<string> = async () => FIXTURE;
    const models = service('default', runner(() => answer()));
    await models.load();
    answer = () => Promise.reject(new Error('timed out'));
    const list = await models.load({ refresh: true });
    expect(list).toMatchObject({ source: 'cache', warning: expect.any(String) });
    expect(list.all).toHaveLength(20);
  });

  it('asks again 30 s after a failure, not five minutes later, so one bad start does not hide agy', async () => {
    let answer: () => Promise<string> = () => Promise.reject(new Error('timed out'));
    const models = service('default', runner(() => answer()));
    expect((await models.load()).source).toBe('unavailable');
    answer = async () => FIXTURE;
    clock += 30_000 - 1;
    expect((await models.load()).source).toBe('unavailable');
    expect(calls).toBe(1);
    clock += 1;
    expect(await models.load()).toMatchObject({ source: 'live', warning: null });
    expect(calls).toBe(2);
  });

  it('never runs two at once: loads during a run share it', async () => {
    let finish!: (text: string) => void;
    const models = service('default', runner(() => new Promise((done) => (finish = done))));
    const both = Promise.all([models.load(), models.load()]);
    finish(FIXTURE);
    const [a, b] = await both;
    expect(calls).toBe(1);
    expect(a).toEqual(b);
  });

  it('caches a good answer on disk and falls back to it when agy fails', async () => {
    await service('default', runner(async () => FIXTURE)).load();
    const models = service('default', runner(() => Promise.reject(new Error('spawn agy ENOENT'))));
    const list = await models.load();
    expect(list.all.map((m) => m.id)).toEqual(FIXTURE_IDS);
    expect(list.source).toBe('cache');
    expect(list.warning).toEqual(expect.any(String));
    expect([...models.allowedIds()]).toEqual(FIXTURE_IDS);
  });

  it('an answer with no claude or gemini model counts as a failure and never overwrites the disk cache', async () => {
    await service('default', runner(async () => FIXTURE)).load();
    const cached = readFileSync(cachePath, 'utf8');
    const list = await service('default', runner(async () => 'Fetching available models...\ngpt-5-high\tGPT 5 (High)\nerror: not signed in\n')).load();
    expect(list.source).toBe('cache');
    expect(readFileSync(cachePath, 'utf8')).toBe(cached);
  });

  it('with agy failing and no disk cache, gives no agy model and a short warning', async () => {
    const models = service('default', runner(() => Promise.reject(new Error('timed out'))));
    const list = await models.load();
    expect(list).toMatchObject({ all: [], source: 'unavailable' });
    expect(list.warning).toEqual(expect.any(String));
    expect(models.allowedIds().size).toBe(0);
  });
});

it('runAgyModels runs `agy models` by its full path on PATH, with no shell, a 10 s timeout and no window', async () => {
  execFile.mockImplementation((_file, _args, _options, callback: (error: Error | null, stdout: string) => void) => callback(null, FIXTURE));
  const env = { PATH: '.;C:\\tools' };
  expect(await runAgyModels(env, (p) => p === 'C:\\tools\\agy.exe' || p === 'agy.exe')).toBe(FIXTURE);
  expect(execFile).toHaveBeenCalledWith('C:\\tools\\agy.exe', ['models'], { timeout: 10_000, windowsHide: true }, expect.any(Function));
});

it('runAgyModels runs nothing when PATH has no agy (審查第 1 點: never a bare name)', async () => {
  execFile.mockClear();
  await expect(runAgyModels({ PATH: 'C:\\tools' }, () => false)).rejects.toThrow(/not on PATH/);
  expect(execFile).not.toHaveBeenCalled();
});

it('runAgyModels finds an agy that is an app execution alias, a link existsSync calls missing (第 2 輪第 2 點)', async () => {
  execFile.mockClear();
  execFile.mockImplementation((_file, _args, _options, callback: (error: Error | null, stdout: string) => void) => callback(null, FIXTURE));
  const bin = mkdtempSync(join(tmpdir(), 'pixel-office-alias-'));
  try {
    // A junction to nowhere stands in for the alias: lstat sees it, existsSync follows it and finds nothing.
    const alias = join(bin, 'agy.exe');
    symlinkSync(join(bin, 'nowhere'), alias, 'junction');
    expect(existsSync(alias)).toBe(false);
    expect(await runAgyModels({ PATH: bin })).toBe(FIXTURE);
    expect(execFile).toHaveBeenCalledWith(alias, ['models'], expect.anything(), expect.any(Function));
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

describe('every model, for the menu and the workflow board (M8)', () => {
  it('keeps every claude and gemini model agy lists, Hydrogen and XHigh included, and caches them all', async () => {
    const live = await service('default', runner(async () => FIXTURE)).load();
    expect(live.all.map((m) => m.id)).toContain('gemini-4-hydrogen-high');
    expect(live.all.map((m) => m.id)).toContain('gemini-4-neon-xhigh');
    expect(live.all).toHaveLength(20);
    const cached = await service('default', runner(() => Promise.reject(new Error('timed out')))).load();
    expect(cached).toMatchObject({ source: 'cache', all: live.all });
  });
});
