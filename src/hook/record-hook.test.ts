import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agyPostInvocation, agyPostToolUse, agyPreInvocation, agyPreToolUse, agySessionStart, agyStop, runCommand } from '../../fixtures/agy-hook-payloads.ts';
import { codexBash, codexPatch, codexPermission, codexPostToolUse, codexPreToolUse, codexPrompt, codexSessionEnd, codexSessionStart, codexStop, codexSubagentStart, codexSubagentStop, CODEX_MODEL, CODEX_SESSION } from '../../fixtures/codex-hook-payloads.ts';
import { bashOutput, DEMO_HOME, FAKE_KEY, postToolUse, preToolUse, stop } from '../../fixtures/hook-payloads.ts';
import { APP_NAME } from '../shared/data-paths.ts';
import { parseDriftLog } from '../shared/drift.ts';
import { parsePixelEvent } from '../shared/formats.ts';
import { HOOK_WAIT_MS, appendLine, recordHook, type AppendIo, type HookContext } from './record-hook.ts';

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
/** What the run could not read, as `source kind event field`; none when it left no drift.jsonl. */
const drift = (dataDir = data) => (existsSync(join(dataDir, 'drift.jsonl')) ? parseDriftLog(readFileSync(join(dataDir, 'drift.jsonl'), 'utf8')).map((r) => `${r.source} ${r.kind} ${r.event} ${r.field}`) : []);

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

  it('ignores stdin that is not JSON or not a hook payload: no event, and a line in drift.jsonl for each kind of it', () => {
    for (const stdin of ['', 'not json', '[]', '{"tool_name":"Bash"}']) expect(recordHook(stdin, isolated())).toBeNull();
    expect(existsSync(join(data, 'events.jsonl'))).toBe(false);
    // The three that are no JSON object are one finding, written once in the hour.
    expect(drift()).toEqual(['hook unreadable null null', 'hook no-event-name null null']);
    recordHook('not json', { ...isolated(), now: new Date(NOW.getTime() + 60 * 60 * 1000) });
    expect(drift()).toEqual(['hook unreadable null null', 'hook no-event-name null null', 'hook unreadable null null']);
  });

  it('a payload read whole leaves no drift.jsonl', () => {
    recordHook(JSON.stringify(stop()), isolated());
    recordHook(JSON.stringify(agyStop()), isolated());
    recordHook(JSON.stringify(agySessionStart()), isolated());
    recordHook(JSON.stringify(codexStop()), { ...isolated(), codex: true });
    expect(existsSync(join(data, 'drift.jsonl'))).toBe(false);
  });

  it('a payload without a field the office reads still records its event, and says which field in drift.jsonl: names only', () => {
    const renamed: Record<string, unknown> = { ...preToolUse('Bash', { command: `npm test ${FAKE_KEY}` }, 'toolu_1'), sessionId: 'demo-session-0001' };
    delete renamed.session_id;
    expect(parsePixelEvent(recordHook(JSON.stringify(renamed), isolated())!)).toMatchObject({ event: 'PreToolUse', session_id: null });
    expect(drift()).toEqual(['claude missing-field PreToolUse session_id']);
    const text = readFileSync(join(data, 'drift.jsonl'), 'utf8');
    expect(JSON.parse(text).keys).toContain('sessionId');
    for (const value of [FAKE_KEY, 'npm test', 'demo-session', DEMO_HOME, JSON.stringify(DEMO_HOME).slice(1, -1)]) expect(text).not.toContain(value);
  });

  it("an agy payload the decoder drops for a missing field, and Codex's under --codex, say so too", () => {
    const { modelName: _gone, ...noModel } = agyPreToolUse(runCommand('call-1'));
    expect(recordHook(JSON.stringify(noModel), isolated())).toBeNull();
    const { cwd: _folder, ...noFolder } = codexStop();
    expect(recordHook(JSON.stringify(noFolder), { ...isolated(), codex: true })).not.toBeNull();
    expect(drift()).toEqual(['agy missing-field PreToolUse modelName', 'codex missing-field Stop cwd']);
  });

  it('a stdin that never ended: a whole payload is kept and says whose wait ran out, half of one is lost and says that', () => {
    const whole = JSON.stringify(stop());
    expect(recordHook(whole, { ...isolated(), stdinTimedOut: true })).not.toBeNull();
    expect(recordHook(whole.slice(0, 40), { ...isolated(), stdinTimedOut: true })).toBeNull();
    expect(recordHook(whole.slice(0, 40), { ...isolated(), codex: true, stdinTimedOut: true })).toBeNull();
    expect(recordHook(JSON.stringify(agyStop()), { ...isolated(), stdinTimedOut: true })).not.toBeNull();
    // Kept, and what it lacks is told beside the wait.
    const { cwd: _folder, ...noFolder } = codexStop();
    expect(recordHook(JSON.stringify(noFolder), { ...isolated(), codex: true, stdinTimedOut: true })).not.toBeNull();
    expect(lines(join(data, 'events.jsonl'))).toHaveLength(3);
    expect(drift()).toEqual(['claude stdin-open Stop null', 'hook stdin-timeout null null', 'codex stdin-timeout null null', 'agy stdin-open Stop null', 'codex stdin-open Stop null', 'codex missing-field Stop cwd']);
  });

  it('when events.jsonl cannot be written, the drift line is still left and the error still thrown', () => {
    mkdirSync(join(data, 'events.jsonl'));
    const { cwd: _folder, ...noFolder } = stop();
    expect(() => recordHook(JSON.stringify(noFolder), isolated())).toThrow();
    expect(drift()).toEqual(['claude missing-field Stop cwd']);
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

describe('appendLine: a locked file (12/11)', () => {
  const locked = () => Object.assign(new Error('locked'), { code: 'EBUSY' });
  /** A file locked for its first `busy` writes, on a clock that only a sleep moves: the time of each try, and what it slept. */
  const world = (busy: number) => {
    let now = 1_000;
    const tries: number[] = [];
    const sleeps: number[] = [];
    const io: AppendIo = {
      write: () => {
        tries.push(now);
        if (tries.length <= busy) throw locked();
      },
      now: () => now,
      sleep: (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    };
    return { tries, sleeps, io };
  };

  it('tries again every 50 ms while the lock lasts', () => {
    const { tries, sleeps, io } = world(2);
    appendLine('events.jsonl', 'line\n', 1_000 + HOOK_WAIT_MS, io);
    expect(tries).toEqual([1_000, 1_050, 1_100]);
    expect(sleeps).toEqual([50, 50]);
  });

  it('gives up, throwing, once the next try would start past the time it has', () => {
    const { tries, io } = world(99);
    expect(() => appendLine('events.jsonl', 'line\n', 1_120, io)).toThrow('locked');
    // At 0, 50 and 100 ms; a try at 150 would be past 120.
    expect(tries).toEqual([1_000, 1_050, 1_100]);
    // A try that would start at the very moment it has until is still made.
    const exact = world(99);
    expect(() => appendLine('events.jsonl', 'line\n', 1_100, exact.io)).toThrow('locked');
    expect(exact.tries).toEqual([1_000, 1_050, 1_100]);
  });

  it('always tries once, even with no time left, and never retries another error', () => {
    const late = world(99);
    expect(() => appendLine('events.jsonl', 'line\n', 999, late.io)).toThrow('locked');
    expect(late.tries).toEqual([1_000]);
    expect(late.sleeps).toEqual([]);
    const gone = world(0);
    gone.io.write = () => {
      gone.tries.push(0);
      throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    };
    expect(() => appendLine('events.jsonl', 'line\n', 1_000 + HOOK_WAIT_MS, gone.io)).toThrow('gone');
    expect(gone.tries).toHaveLength(1);
  });

  it('on the real clock, waits out a lock and writes the line', () => {
    const file = join(data, 'events.jsonl');
    let calls = 0;
    const start = performance.now();
    appendLine(file, 'line\n', start + 10_000, {
      write: (path, line) => {
        if (++calls === 1) throw locked();
        appendFileSync(path, line);
      },
      now: () => performance.now(),
      sleep: (ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    });
    expect(calls).toBe(2);
    expect(performance.now() - start).toBeGreaterThanOrEqual(45);
    expect(lines(file)).toEqual(['line']);
  });
});

describe('pixel-hook entry', () => {
  const run = (stdin: string, dataDir: string) =>
    spawnSync(process.execPath, [ENTRY], { input: stdin, encoding: 'utf8', env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, timeout: 15_000 });

  /** A hook whose caller writes `stdin` and then never closes it: when it exited, and how long after it started. */
  const runOpen = (stdin: string, args: string[] = []) =>
    new Promise<{ code: number | null; ms: number; output: string }>((done, fail) => {
      const child = spawn(process.execPath, [ENTRY, ...args], { env: { ...process.env, PIXEL_OFFICE_DATA_DIR: data }, stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      let started = 0;
      child.stdout.on('data', (chunk) => (output += String(chunk)));
      child.stderr.on('data', (chunk) => (output += String(chunk)));
      child.stdin.on('error', () => undefined);
      child.once('spawn', () => {
        started = performance.now();
        child.stdin.write(stdin);
      });
      child.once('error', fail);
      child.once('exit', (code) => {
        child.stdin.destroy();
        done({ code, ms: performance.now() - started, output });
      });
    });

  it(`a caller that never closes stdin does not hold the hook: it waits ${HOOK_WAIT_MS} ms, keeps a whole payload, and exits 0`, async () => {
    // One start with the stdin closed at once, to know what this machine's start alone costs.
    const startOnly = performance.now();
    run(JSON.stringify(stop()), data);
    const startMs = performance.now() - startOnly;
    const kept = await runOpen(JSON.stringify(stop()));
    expect(kept).toMatchObject({ code: 0, output: '' });
    expect(kept.ms).toBeGreaterThanOrEqual(HOOK_WAIT_MS - 50);
    // The wait, the start, and as much again for a busy machine: far under the 5 s its caller would give it.
    expect(kept.ms).toBeLessThan(HOOK_WAIT_MS + 2 * startMs + 500);
    expect(lines(join(data, 'events.jsonl'))).toHaveLength(2);
    const half = await runOpen(JSON.stringify(stop()).slice(0, 40), ['--codex']);
    expect(half).toMatchObject({ code: 0, output: '' });
    expect(lines(join(data, 'events.jsonl'))).toHaveLength(2);
    // The one kept says whose it was; the one given up could not be read that far.
    expect(drift()).toEqual(['claude stdin-open Stop null', 'codex stdin-timeout null null']);
  });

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
    expect(drift()).toEqual(['hook unreadable null null']);
    expect(run(JSON.stringify(stop()), join(dir, 'gone'))).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(run('{oops', join(dir, 'gone'))).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(existsSync(join(dir, 'gone'))).toBe(false);
  });

  it('a payload many times the size of a pipe is read whole', () => {
    // 1 MB, sixteen pipes full; measured, 10 MB is read in about 6 ms, of the 200 the hook has.
    const big = postToolUse('Read', { file_path: 'a.txt' }, 'toolu_big', { file: { content: 'x'.repeat(1_000_000) } });
    expect(run(JSON.stringify(big), data)).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(parsePixelEvent(lines(join(data, 'events.jsonl'))[0])).toMatchObject({ event: 'PostToolUse', tool_use_id: 'toolu_big' });
    expect(drift()).toEqual([]);
  });
});
