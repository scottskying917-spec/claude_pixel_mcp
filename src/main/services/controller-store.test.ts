import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadController, saveController } from './controller-store.ts';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-controller-'));
  file = join(dir, 'user-data', 'controller.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const CLAUDE = { controller: 'claude', claude: null } as const;

it('a missing file means Claude Code with no launch saved', () => {
  expect(loadController(file)).toEqual(CLAUDE);
});

it('round-trips the controller as {"controller": id}, creating the folder, and leaves no temp file', () => {
  saveController(file, { controller: 'agy:claude-opus-5-5-high', claude: null });
  expect(loadController(file)).toEqual({ controller: 'agy:claude-opus-5-5-high', claude: null });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ controller: 'agy:claude-opus-5-5-high' });
  saveController(file, CLAUDE);
  expect(loadController(file)).toEqual(CLAUDE);
  expect(readdirSync(join(dir, 'user-data'))).toEqual(['controller.json']);
});

it('round-trips Claude Code\'s model and effort beside an agy controller (12/9 D5)', () => {
  const saved = { controller: 'agy:gemini-4-neon-high', claude: { model: 'sonnet', effort: 'xhigh' } } as const;
  saveController(file, saved);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(saved);
  expect(loadController(file)).toEqual(saved);
});

it.each(['{"controller": "agy:claude-op', 'null', '[]', '"agy:claude-opus-5-5-high"', '{"controller": 7}', '{"controller": "agy:claude-opus;calc"}', '{"controller": "agy:gpt-5-high"}'])(
  'a corrupt or invalid file %j means Claude Code',
  (text) => {
    mkdirSync(join(dir, 'user-data'));
    writeFileSync(file, text);
    expect(loadController(file)).toEqual(CLAUDE);
  },
);

it.each(['{"model": "opus"}', '{"model": "gpt", "effort": "high"}', '"opus"', '{"model": "opus", "effort": "turbo"}'])('an invalid claude %s is dropped and the controller kept', (claude) => {
  mkdirSync(join(dir, 'user-data'));
  writeFileSync(file, `{"controller": "agy:gemini-4-neon-high", "claude": ${claude}}`);
  expect(loadController(file)).toEqual({ controller: 'agy:gemini-4-neon-high', claude: null });
});

it('a failed write throws, keeps the old file and removes its temp file', () => {
  saveController(file, { controller: 'agy:claude-opus-5-5-high', claude: null });
  // A folder in place of the target makes the rename fail.
  const target = join(dir, 'user-data', 'taken.json');
  mkdirSync(target);
  expect(() => saveController(target, CLAUDE)).toThrow();
  expect(readdirSync(join(dir, 'user-data')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  expect(loadController(file).controller).toBe('agy:claude-opus-5-5-high');
});
