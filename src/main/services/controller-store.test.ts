import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CurrentModel } from '../../shared/model-switch.ts';
import { controllerFor, loadControllers, ownController, saveControllers, withController, type SavedControllers } from './controller-store.ts';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-controller-'));
  file = join(dir, 'user-data', 'controller.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const CLAUDE = { controller: 'claude', claude: null, codex: null } as const;
const NONE: SavedControllers = { found: false, fallback: CLAUDE, projects: {} };

/** The top-level choice, as a file from before 12/10 holds only it. */
const loadController = (path: string) => {
  const saved = loadControllers(path);
  return { ...saved.fallback, found: saved.found };
};
/** The room with no project, and project `name`'s room in its own folder (優化第 4 點: a room goes by its folder). */
const NO_PROJECT = { key: null, name: null };
const room = (name: string, key = `c:\\work\\${name}`) => ({ key, name });
const saveController = (path: string, model: CurrentModel) => saveControllers(path, withController(NONE, NO_PROJECT, model));

it('a missing file means Claude Code with no launch saved, and says no file was there (L4: a first start)', () => {
  expect(loadController(file)).toEqual({ ...CLAUDE, found: false });
});

it('round-trips the controller as {"controller": id}, creating the folder, and leaves no temp file', () => {
  saveController(file, { controller: 'agy:claude-opus-5-5-high', claude: null, codex: null });
  expect(loadController(file)).toEqual({ controller: 'agy:claude-opus-5-5-high', claude: null, codex: null, found: true });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ controller: 'agy:claude-opus-5-5-high' });
  saveController(file, CLAUDE);
  expect(loadController(file)).toEqual({ ...CLAUDE, found: true });
  expect(readdirSync(join(dir, 'user-data'))).toEqual(['controller.json']);
});

it('round-trips Claude Code\'s model and effort beside an agy controller (12/9 D5)', () => {
  const saved = { controller: 'agy:gemini-4-neon-high', claude: { model: 'sonnet', effort: 'xhigh' }, codex: null } as const;
  saveController(file, saved);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ controller: saved.controller, claude: saved.claude });
  expect(loadController(file)).toEqual({ ...saved, found: true });
});

it('round-trips Codex as the controller with its effort, and keeps both launches (第 4 點)', () => {
  const saved = { controller: 'codex', claude: { model: 'opus', effort: 'high' }, codex: { effort: 'xhigh' } } as const;
  saveController(file, saved);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(saved);
  expect(loadController(file)).toEqual({ ...saved, found: true });
});

it.each(['{"controller": "agy:claude-op', 'null', '[]', '"agy:claude-opus-5-5-high"', '{"controller": 7}', '{"controller": "agy:claude-opus;calc"}', '{"controller": "agy:gpt-5-high"}', '{"controller": "codex;calc"}'])(
  'a corrupt or invalid file %j means Claude Code, and still counts as a file',
  (text) => {
    mkdirSync(join(dir, 'user-data'));
    writeFileSync(file, text);
    expect(loadController(file)).toEqual({ ...CLAUDE, found: true });
  },
);

it.each(['{"model": "opus"}', '{"model": "gpt", "effort": "high"}', '"opus"', '{"model": "opus", "effort": "turbo"}'])('an invalid claude %s is dropped and the controller kept', (claude) => {
  mkdirSync(join(dir, 'user-data'));
  writeFileSync(file, `{"controller": "agy:gemini-4-neon-high", "claude": ${claude}}`);
  expect(loadController(file)).toEqual({ controller: 'agy:gemini-4-neon-high', claude: null, codex: null, found: true });
});

it.each(['{"effort": "max"}', '{"effort": "turbo"}', '"high"', 'null'])('an invalid codex %s is dropped and Codex kept as the controller', (codex) => {
  mkdirSync(join(dir, 'user-data'));
  writeFileSync(file, `{"controller": "codex", "codex": ${codex}}`);
  expect(loadController(file)).toEqual({ controller: 'codex', claude: null, codex: null, found: true });
});

it('a failed write throws, keeps the old file and removes its temp file', () => {
  saveController(file, { controller: 'agy:claude-opus-5-5-high', claude: null, codex: null });
  // A folder in place of the target makes the rename fail.
  const target = join(dir, 'user-data', 'taken.json');
  mkdirSync(target);
  expect(() => saveController(target, CLAUDE)).toThrow();
  expect(readdirSync(join(dir, 'user-data')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  expect(loadController(file).controller).toBe('agy:claude-opus-5-5-high');
});

it('keeps each project\'s room its own choice under projects, the top-level one every other room\'s (12/10 第 11 點)', () => {
  const codex = { controller: 'codex', claude: null, codex: { effort: 'high' } } as const;
  const agy = { controller: 'agy:gemini-4-neon-high', claude: { model: 'sonnet', effort: 'low' }, codex: null } as const;
  let saved = withController(NONE, room('beta'), codex);
  saved = withController(saved, NO_PROJECT, agy);
  saveControllers(file, saved);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ controller: agy.controller, claude: agy.claude, projects: { 'c:\\work\\beta': { controller: 'codex', codex: { effort: 'high' } } } });
  const loaded = loadControllers(file);
  expect(loaded).toEqual({ found: true, fallback: agy, projects: { 'c:\\work\\beta': codex } });
  expect(controllerFor(loaded, room('beta'))).toEqual(codex);
  expect(controllerFor(loaded, room('alpha'))).toEqual(agy);
  expect(controllerFor(loaded, NO_PROJECT)).toEqual(agy);
  // 優化第 4 點: another folder named beta is another room, with none of its own.
  expect(controllerFor(loaded, room('beta', 'd:\\other\\beta'))).toEqual(agy);
  // A project named like an Object property is still only a name.
  expect(controllerFor(loaded, room('constructor', 'constructor'))).toEqual(agy);
  expect(controllerFor(withController(loaded, room('__proto__', '__proto__'), CLAUDE), room('__proto__', '__proto__'))).toEqual(CLAUDE);
  // Only beta has one of its own: what a room's 「＋」 may start (審查第 3 點).
  expect(ownController(loaded, room('beta'))).toEqual(codex);
  expect(ownController(loaded, room('alpha'))).toBeNull();
  expect(ownController(loaded, room('constructor', 'constructor'))).toBeNull();
});

it('reads a choice saved by folder name before 優化第 4 點 for a folder of that name with none of its own', () => {
  const codex = { controller: 'codex', claude: null, codex: null } as const;
  const saved = { found: true, fallback: CLAUDE, projects: { beta: codex } };
  expect(controllerFor(saved, room('beta'))).toEqual(codex);
  expect(ownController(saved, room('beta', 'd:\\other\\beta'))).toEqual(codex);
  // A choice of its own, by its folder, wins; the old one by name stays for the other folders of that name.
  const own = withController(saved, room('beta'), CLAUDE);
  expect(controllerFor(own, room('beta'))).toEqual(CLAUDE);
  expect(controllerFor(own, room('beta', 'd:\\other\\beta'))).toEqual(codex);
});

it('reads a 0.4.0 file as every room\'s choice, and an odd projects entry as Claude Code', () => {
  mkdirSync(join(dir, 'user-data'));
  writeFileSync(file, '{"controller": "codex", "codex": {"effort": "low"}}');
  expect(controllerFor(loadControllers(file), room('any'))).toEqual({ controller: 'codex', claude: null, codex: { effort: 'low' } });
  writeFileSync(file, '{"controller": "codex", "projects": {"beta": {"controller": "agy:gpt;calc"}, "gamma": 7}}');
  expect(loadControllers(file).projects).toEqual({ beta: CLAUDE, gamma: CLAUDE });
  writeFileSync(file, '{"controller": "codex", "projects": ["beta"]}');
  expect(loadControllers(file).projects).toEqual({});
});
