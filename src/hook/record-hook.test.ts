import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agyPostInvocation, agyPostToolUse, agyPreInvocation, agyPreToolUse, agySessionStart, agyStop, runCommand } from '../../fixtures/agy-hook-payloads.ts';
import { codexBash, codexPatch, codexPermission, codexPostToolUse, codexPreToolUse, codexPrompt, codexSessionEnd, codexSessionStart, codexStop, codexSubagentStart, codexSubagentStop, CODEX_MODEL, CODEX_SESSION } from '../../fixtures/codex-hook-payloads.ts';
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

describe('recordHook --codex (12/10 第 6 點)', () => {
  const codex = (env: NodeJS.ProcessEnv = {}): HookContext => ({ ...isolated(), env: { ...isolated().env, ...env }, codex: true });

  it("picks Claude Code's fixed fields from each Codex event, marks it Codex's with its model, and keeps no free text", () => {
    for (const payload of [
      codexSessionStart(),
      codexPrompt(),
      codexPreToolUse('Bash', codexBash(), 'call-1'),
      codexPostToolUse('Bash', codexBash(), 'call-1'),
      codexPreToolUse('apply_patch', codexPatch(), 'call-2'),
      codexPermission('Bash', codexBash('rm -rf build')),
      codexSubagentStart(),
      codexSubagentStop(),
      codexStop(),
      codexSessionEnd(),
    ]) {
      expect(recordHook(JSON.stringify(payload), codex())).not.toBeNull();
    }
    const written = lines(join(data, 'events.jsonl'));
    const events = written.map((l) => parsePixelEvent(l));
    expect(events.map((e) => [e.event, e.session_id, e.detected_model, e.subagent?.agent_id ?? null, e.summary])).toEqual([
      ['SessionStart', CODEX_SESSION, 'opus', null, '開始工作階段'],
      ['UserPromptSubmit', CODEX_SESSION, 'opus', null, '思考中'],
      ['PreToolUse', CODEX_SESSION, 'opus', null, '執行指令'],
      ['PostToolUse', CODEX_SESSION, 'opus', null, '執行指令'],
      ['PreToolUse', CODEX_SESSION, 'opus', null, '修改檔案'],
      ['PermissionRequest', CODEX_SESSION, 'opus', null, '等你核准'],
      ['SubagentStart', CODEX_SESSION, 'sonnet', 'codex-agent-1', '子代理開始工作'],
      ['SubagentStop', CODEX_SESSION, 'sonnet', 'codex-agent-1', '子代理完成工作'],
      ['Stop', CODEX_SESSION, 'opus', null, '回合結束'],
      ['SessionEnd', CODEX_SESSION, 'opus', null, '結束工作階段'],
    ]);
    for (const e of events) expect(e.codex).toEqual({ model: CODEX_MODEL });
    expect(events.every((e) => e.antigravity === null && e.project === 'demo-office')).toBe(true);
    expect(events[2]).toMatchObject({ tool_name: 'Bash', tool_use_id: 'call-1', is_verify: true });
    // The prompt, the last message, the patch, tool output and the transcript never reach the line.
    const text = written.join('\n');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toMatch(/transcript|rollout-|Begin Patch|printed|fix the parser|rm -rf|npm test|last_assistant|prompt"/);
  });

  it("records nothing for a Codex that Claude Code's Bash tool started (CLAUDECODE=1), and a model id of another shape as null", () => {
    expect(recordHook(JSON.stringify(codexStop()), codex({ CLAUDECODE: '1' }))).toBeNull();
    expect(existsSync(join(data, 'events.jsonl'))).toBe(false);
    recordHook(JSON.stringify({ ...codexStop(), model: `gpt 5 ${FAKE_KEY}` }), codex({ CLAUDECODE: '0' }));
    expect(parsePixelEvent(lines(join(data, 'events.jsonl'))[0]).codex).toEqual({ model: null });
  });

  it('without --codex a Codex payload reads as Claude Code\'s, unmarked', () => {
    recordHook(JSON.stringify(codexStop()), isolated());
    expect(parsePixelEvent(lines(join(data, 'events.jsonl'))[0]).codex).toBeNull();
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

  it('with --codex, records a Codex payload silently with exit 0, and nothing under CLAUDECODE=1', () => {
    const codex = (env: NodeJS.ProcessEnv) => spawnSync(process.execPath, [ENTRY, '--codex'], { input: JSON.stringify(codexStop()), encoding: 'utf8', env: { ...process.env, PIXEL_OFFICE_DATA_DIR: data, ...env }, timeout: 15_000 });
    expect(codex({ CLAUDECODE: '1' })).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(existsSync(join(data, 'events.jsonl'))).toBe(false);
    expect(codex({ CLAUDECODE: '' })).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(parsePixelEvent(lines(join(data, 'events.jsonl'))[0])).toMatchObject({ event: 'Stop', codex: { model: CODEX_MODEL } });
  });

  it('exits 0 with no output on garbage stdin and on a missing data dir', () => {
    expect(run('{oops', data)).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(run(JSON.stringify(stop()), join(dir, 'gone'))).toMatchObject({ status: 0, stdout: '', stderr: '' });
  });
});
