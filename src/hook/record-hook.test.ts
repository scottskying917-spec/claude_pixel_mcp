import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agyPostInvocation, agyPostToolUse, agyPreInvocation, agyPreToolUse, agySessionStart, agyStop, runCommand } from '../../fixtures/agy-hook-payloads.ts';
import { bashOutput, DEMO_HOME, FAKE_KEY, postToolUse, preToolUse, stop } from '../../fixtures/hook-payloads.ts';
import { APP_NAME } from '../shared/data-paths.ts';
import { parsePixelEvent } from '../shared/formats.ts';
import { recordHook, type HookContext } from './record-hook.ts';

const ENTRY = resolve(import.meta.dirname, 'pixel-hook.ts');
const NOW = new Date('2026-12-04T09:00:00Z');

let dir: string;
let data: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-hook-'));
  data = join(dir, 'data');
  mkdirSync(data);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const isolated = (): HookContext => ({ env: { PIXEL_OFFICE_DATA_DIR: data }, platform: 'win32', homeDir: DEMO_HOME, now: NOW });
const lines = (path: string) => readFileSync(path, 'utf8').split('\n').filter(Boolean);

describe('recordHook', () => {
  it('appends one redacted line per payload to the data dir events.jsonl', () => {
    const command = `agy -p "read ${DEMO_HOME}\\notes.md with ${FAKE_KEY}" --model gemini-4-neon-high`;
    recordHook(JSON.stringify(preToolUse('Bash', { command }, 'toolu_1')), isolated());
    recordHook(JSON.stringify(postToolUse('Bash', { command }, 'toolu_1', bashOutput(`echo ${FAKE_KEY}`))), isolated());
    const written = lines(join(data, 'events.jsonl'));
    expect(written).toHaveLength(2);
    const text = written.join('\n');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toContain('notes.md with');
    const first = parsePixelEvent(written[0]);
    expect(first).toMatchObject({ source: 'hook', event: 'PreToolUse', ts: NOW.toISOString(), detected_model: 'neon', tool_use_id: 'toolu_1' });
    expect(first).toMatchObject({ v: 2, summary: '執行指令', delegate_model: 'gemini-4-neon-high' });
    // Of the command, only the model id it names stays: the look of the work (12/9 第 3 點).
    expect(text.replaceAll('"delegate_model":"gemini-4-neon-high"', '')).not.toMatch(/agy -p|gemini-4|command_preview/);
  });

  it('without PIXEL_OFFICE_DATA_DIR, writes under the default userData, creating the folder', () => {
    const appData = join(dir, 'Roaming');
    const ctx: HookContext = { env: { APPDATA: appData }, platform: 'win32', homeDir: DEMO_HOME, now: NOW };
    recordHook(JSON.stringify(stop()), ctx);
    expect(lines(join(appData, APP_NAME, 'events.jsonl')).map((l) => parsePixelEvent(l).event)).toEqual(['Stop']);
  });

  it('ignores stdin that is not JSON or not a hook payload, writing nothing', () => {
    for (const stdin of ['', 'not json', '[]', '{"tool_name":"Bash"}']) expect(recordHook(stdin, isolated())).toBeNull();
    expect(existsSync(join(data, 'events.jsonl'))).toBe(false);
  });

  it("records agy's payloads through the same entry, redacted, and only the events the office keeps", () => {
    const write = (payload: object, env: NodeJS.ProcessEnv = {}) => recordHook(JSON.stringify(payload), { ...isolated(), env: { ...isolated().env, ...env } });
    expect(write(agySessionStart())).toBeNull();
    expect(write(agyPostInvocation(0))).toBeNull();
    write(agyPreToolUse(runCommand('call-run-1')));
    write(agyPostToolUse(runCommand('call-run-1')), { CLAUDECODE: '1' });
    write(agyPreInvocation(0), { PIXEL_OFFICE_AGY_ROLE: 'controller', CLAUDECODE: '1' });
    write(agyPreInvocation(0), { PIXEL_OFFICE_AGY_ROLE: 'Controller' });
    write(agyStop(), { CLAUDECODE: '0' });
    const written = lines(join(data, 'events.jsonl'));
    expect(written.map((l) => parsePixelEvent(l)).map((e) => [e.event, e.tool_use_id, e.antigravity!.from_claude, e.antigravity!.controller])).toEqual([
      ['PreToolUse', 'call-run-1', false, false],
      ['PostToolUse', 'call-run-1', true, false],
      ['PreInvocation', null, true, true],
      ['PreInvocation', null, false, false],
      ['Stop', null, false, false],
    ]);
    expect(written.join('\n')).not.toMatch(new RegExp(`${FAKE_KEY}|npm test|secret-plan|output with`));
  });

  it('never creates a missing isolated data dir; it throws for the entry to swallow', () => {
    const gone = join(dir, 'gone');
    expect(() => recordHook(JSON.stringify(stop()), { ...isolated(), env: { PIXEL_OFFICE_DATA_DIR: gone } })).toThrow();
    expect(existsSync(gone)).toBe(false);
  });
});

describe('pixel-hook entry', () => {
  const run = (stdin: string, dataDir: string) =>
    spawnSync(process.execPath, [ENTRY], { input: stdin, encoding: 'utf8', env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, timeout: 15_000 });

  it('records a payload silently with exit 0', () => {
    const r = run(JSON.stringify(stop()), data);
    expect(r).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(lines(join(data, 'events.jsonl'))).toHaveLength(1);
  });

  it('records an agy payload silently with exit 0, marking it started from Claude Code only under CLAUDECODE=1', () => {
    const r = spawnSync(process.execPath, [ENTRY], {
      input: JSON.stringify(agyStop()),
      encoding: 'utf8',
      env: { ...process.env, PIXEL_OFFICE_DATA_DIR: data, CLAUDECODE: '1' },
      timeout: 15_000,
    });
    expect(r).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(parsePixelEvent(lines(join(data, 'events.jsonl'))[0]).antigravity).toMatchObject({ from_claude: true, outcome: 'done' });
  });

  it('exits 0 with no output on garbage stdin and on a missing data dir', () => {
    expect(run('{oops', data)).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(run(JSON.stringify(stop()), join(dir, 'gone'))).toMatchObject({ status: 0, stdout: '', stderr: '' });
  });
});
