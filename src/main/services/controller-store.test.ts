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

it('a missing file means Claude Code', () => {
  expect(loadController(file)).toBe('claude');
});

it('round-trips the controller as {"controller": id}, creating the folder, and leaves no temp file', () => {
  saveController(file, 'agy:claude-opus-5-5-high');
  expect(loadController(file)).toBe('agy:claude-opus-5-5-high');
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ controller: 'agy:claude-opus-5-5-high' });
  saveController(file, 'claude');
  expect(loadController(file)).toBe('claude');
  expect(readdirSync(join(dir, 'user-data'))).toEqual(['controller.json']);
});

it.each(['{"controller": "agy:claude-op', 'null', '[]', '"agy:claude-opus-5-5-high"', '{"controller": 7}', '{"controller": "agy:claude-opus;calc"}', '{"controller": "agy:gemini-4-neon-high"}'])(
  'a corrupt or invalid file %j means Claude Code',
  (text) => {
    mkdirSync(join(dir, 'user-data'));
    writeFileSync(file, text);
    expect(loadController(file)).toBe('claude');
  },
);

it('a failed write throws, keeps the old file and removes its temp file', () => {
  saveController(file, 'agy:claude-opus-5-5-high');
  // A folder in place of the target makes the rename fail.
  const target = join(dir, 'user-data', 'taken.json');
  mkdirSync(target);
  expect(() => saveController(target, 'claude')).toThrow();
  expect(readdirSync(join(dir, 'user-data')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  expect(loadController(file)).toBe('agy:claude-opus-5-5-high');
});
