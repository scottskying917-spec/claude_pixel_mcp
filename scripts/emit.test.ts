import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGY_SUMMARY, agySessionStart, agyPreToolUse, agyStop, runCommand } from '../fixtures/agy-hook-payloads.ts';
import { FAKE_KEY, agentInput, agentLaunched, postToolUse, preToolUse } from '../fixtures/hook-payloads.ts';
import { findAgyGroup, parseAgyUsage, parsePixelEvent, parseStateQuota, parseStatusline } from '../src/shared/formats.ts';

const ROOT = resolve(import.meta.dirname, '..');
const EMIT = join(ROOT, 'scripts', 'emit.ts');
const FIXTURES = join(ROOT, 'fixtures', 'demo-data');

let dir: string;

/** Runs emit with a scrubbed env: HOME points into the temp dir, so nothing real is reachable. */
function emit(args: string[], dataDir: string | null = join(dir, 'data'), input?: string) {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: dir, USERPROFILE: dir };
  if (dataDir !== null) env.PIXEL_OFFICE_DATA_DIR = dataDir;
  const r = spawnSync(process.execPath, [EMIT, ...args], { env, encoding: 'utf8', input: input ?? '' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const read = (name: string) => readFileSync(join(dir, 'data', name), 'utf8');
const events = () => read('events.jsonl').trimEnd().split('\n');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-emit-'));
  cpSync(FIXTURES, join(dir, 'data'), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('emit refuses to run outside an isolated data dir', () => {
  it('without PIXEL_OFFICE_DATA_DIR it exits 2 and writes nothing', () => {
    const r = emit(['notify', '--model', 'opus', '--summary', 'x'], null);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('PIXEL_OFFICE_DATA_DIR is not set');
    expect(r.stderr).toContain('usage:');
  });

  it('with a data dir that does not exist it exits 2', () => {
    expect(emit(['notify', '--model', 'opus', '--summary', 'x'], join(dir, 'missing')).code).toBe(2);
  });

  it('bad arguments exit 2 with usage and leave the files alone', () => {
    const before = read('agy-usage.json');
    for (const args of [
      [],
      ['dance'],
      ['quota', '--model', 'gpt', '--used', '5'],
      ['quota', '--model', 'neon', '--used', '5', '--remaining', '5'],
      ['quota', '--model', 'neon', '--remaining', '150'],
      ['quota', '--model', 'neon', '--remaining', '5', '--resets-at', 'tomorrow'],
      ['activity', '--model', 'opus', '--state', 'dancing', '--task', 'x'],
      ['subagent', '--start', '--stop', '--agent-id', 'a'],
      ['notify', '--model', 'opus'],
      ['notify', '--model', 'opus', '--summary', 'x', '--bogus'],
      // A flag that belongs to another command is an error, not silently ignored.
      ['notify', '--model', 'opus', '--summary', 'x', '--task', 'y'],
      ['quota', '--model', 'opus', '--used', '10', '--start'],
      // Date.parse alone would accept these.
      ['quota', '--model', 'neon', '--remaining', '5', '--resets-at', '1'],
      ['quota', '--model', 'neon', '--remaining', '5', '--resets-at', 'May 1 2026'],
      ['--model', 'opus', 'notify', '--summary', 'x'],
      ['quota', '--model', 'grok', '--remaining', '0', '--stale'],
      ['activity', '--model', 'opus', '--state', 'working', '--task', 'x', '--ts', 'yesterday'],
      ['activity', '--model', 'opus', '--state', 'working', '--task', 'x', '--stale'],
      ['hook'], // no payload on stdin
    ]) {
      const r = emit(args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.stderr, args.join(' ')).toContain('usage:');
    }
    expect(read('agy-usage.json')).toBe(before);
    expect(events()).toHaveLength(5);
  });
});

describe('emit quota', () => {
  it('opus writes Claude statusline format: used %, Unix-second reset, fresh updated_at', () => {
    const r = emit(['quota', '--model', 'opus', '--used', '97', '--resets-at', '2026-12-04T05:00:00Z']);
    expect(r).toMatchObject({ code: 0, stdout: 'wrote statusline-state.json\n' });
    const s = parseStatusline(read('statusline-state.json'));
    expect(s.rate_limits.five_hour).toEqual({ used_percentage: 97, resets_at: Date.parse('2026-12-04T05:00:00Z') / 1000 });
    expect(s.rate_limits.seven_day?.used_percentage).toBe(55);
    expect(Date.now() - Date.parse(s.updated_at)).toBeLessThan(60_000);
  });

  it('neon and hydrogen change the one shared agy group', () => {
    expect(emit(['quota', '--model', 'neon', '--remaining', '0', '--resets-at', '2026-12-04T05:00:00Z']).code).toBe(0);
    let group = findAgyGroup(parseAgyUsage(read('agy-usage.json')), 'Gemini 4 Hydrogen')!;
    expect(group.buckets.find((b) => b.window === '5h')).toMatchObject({ remaining_fraction: 0, reset_time: '2026-12-04T05:00:00Z' });

    expect(emit(['quota', '--model', 'hydrogen', '--used', '25']).code).toBe(0);
    group = findAgyGroup(parseAgyUsage(read('agy-usage.json')), 'Gemini 4 Neon')!;
    expect(group.buckets.find((b) => b.window === '5h')?.remaining_fraction).toBe(0.75);
    expect(group.buckets.find((b) => b.window === 'weekly')?.remaining_fraction).toBe(0.6);
  });

  it('agy-claude changes only the Claude group of agy, the one Opus reads while agy has taken over', () => {
    const gemini = findAgyGroup(parseAgyUsage(read('agy-usage.json')), 'Gemini 4 Neon');
    expect(emit(['quota', '--model', 'agy-claude', '--remaining', '25', '--resets-at', '2026-12-04T05:00:00Z']).code).toBe(0);
    const usage = parseAgyUsage(read('agy-usage.json'));
    const group = findAgyGroup(usage, 'Claude Opus')!;
    expect(group.name).toBe('Claude and GPT models');
    expect(group.buckets.find((b) => b.window === '5h')).toMatchObject({ remaining_fraction: 0.25, reset_time: '2026-12-04T05:00:00Z' });
    expect(group.buckets.find((b) => b.window === 'weekly')?.reset_time).toBe('1970-01-01T00:00:00Z');
    expect(findAgyGroup(usage, 'Gemini 4 Neon')).toEqual(gemini);
  });

  it('--window week sets the weekly window instead (M8): the Gemini group’s weekly bucket, Opus’s seven_day', () => {
    expect(emit(['quota', '--model', 'neon', '--remaining', '5', '--window', 'week', '--resets-at', '2026-12-12T22:23:00Z']).code).toBe(0);
    const group = findAgyGroup(parseAgyUsage(read('agy-usage.json')), 'Gemini 4 Neon')!;
    expect(group.buckets.find((b) => b.window === 'weekly')).toMatchObject({ remaining_fraction: 0.05, reset_time: '2026-12-12T22:23:00Z' });
    expect(group.buckets.find((b) => b.window === '5h')?.remaining_fraction).toBe(0.08);
    expect(emit(['quota', '--model', 'opus', '--used', '96', '--window', 'week']).code).toBe(0);
    expect(JSON.parse(read('statusline-state.json')).rate_limits.seven_day.used_percentage).toBe(96);
    expect(emit(['quota', '--model', 'neon', '--remaining', '5', '--window', 'month']).code).toBe(2);
    expect(emit(['quota', '--model', 'grok', '--remaining', '0', '--window', 'week']).code).toBe(2);
  });

  it('agy-claude with no agy file writes a Claude group alone', () => {
    rmSync(join(dir, 'data', 'agy-usage.json'));
    expect(emit(['quota', '--model', 'agy-claude', '--used', '95']).code).toBe(0);
    const usage = parseAgyUsage(read('agy-usage.json'));
    expect(findAgyGroup(usage, 'Claude Opus')!.buckets).toEqual([expect.objectContaining({ window: '5h', remaining_fraction: 0.05 })]);
    expect(findAgyGroup(usage, 'Gemini 4 Neon')).toBeUndefined();
  });

  it('grok replaces its STATE.md line when exhausted and removes it when not', () => {
    expect(emit(['quota', '--model', 'grok', '--remaining', '0', '--resets-at', '2026-12-05T00:00:00Z']).code).toBe(0);
    expect(parseStateQuota(read('STATE.md'))).toEqual([expect.objectContaining({ modelId: 'grok', resetsAt: '2026-12-05T00:00:00.000Z' })]);
    expect(read('STATE.md')).toContain('## 已完成');

    expect(emit(['quota', '--model', 'grok', '--remaining', '40']).code).toBe(0);
    expect(parseStateQuota(read('STATE.md'))).toEqual([]);
  });

  it('grok keeps a CRLF STATE.md intact', () => {
    writeFileSync(join(dir, 'data', 'STATE.md'), ['# STATE', '', '## 額度', '', '## Next', '- step', ''].join('\r\n'));
    expect(emit(['quota', '--model', 'grok', '--remaining', '0', '--resets-at', '2026-12-05T00:00:00Z']).code).toBe(0);
    const md = read('STATE.md');
    expect(parseStateQuota(md)).toHaveLength(1);
    expect(md.match(/^## /gm)).toEqual(['## ', '## ']);
    expect(md).toContain('## Next\n- step');
  });
});

describe('emit events', () => {
  it('activity, subagent and notify each append one parsable line', () => {
    expect(emit(['activity', '--model', 'grok', '--state', 'working', '--task', 'X 搜尋：demo']).code).toBe(0);
    expect(emit(['subagent', '--start', '--agent-id', 'agent-demo-9', '--agent-type', 'Explore', '--model', 'opus']).code).toBe(0);
    expect(emit(['subagent', '--stop', '--agent-id', 'agent-demo-9']).code).toBe(0);
    expect(emit(['notify', '--model', 'neon', '--summary', '需要你核准：Bash']).code).toBe(0);

    const lines = events();
    expect(lines).toHaveLength(9);
    const added = lines.slice(5).map(parsePixelEvent);
    expect(added.map((e) => [e.source, e.event, e.detected_model])).toEqual([
      ['emit', 'Activity', 'grok'],
      ['emit', 'SubagentStart', 'sonnet'],
      ['emit', 'SubagentStop', 'sonnet'],
      ['emit', 'Notification', 'neon'],
    ]);
    expect(added[0]).toMatchObject({ state: 'working', summary: 'X 搜尋：demo' });
    expect(added[1].subagent).toEqual({ agent_id: 'agent-demo-9', agent_type: 'Explore', model: 'opus' });
    expect([added[1].summary, added[2].summary]).toEqual(['子代理開始工作', '子代理完成工作']);
    expect(added[3].summary).toBe('需要你核准：Bash');
    for (const line of lines.slice(5)) {
      expect(JSON.parse(line)).toMatchObject({ v: 2 });
      expect(JSON.parse(line)).not.toHaveProperty('command_preview');
    }
  });

  it('sanitizes --task and --summary like the hook: key, home dir, one line, 40 characters', () => {
    expect(emit(['activity', '--model', 'neon', '--state', 'working', '--task', `<b>審查</b> 用 ${FAKE_KEY}\n讀 ${dir}\\notes`]).code).toBe(0);
    expect(emit(['notify', '--model', 'neon', '--summary', '長'.repeat(60)]).code).toBe(0);
    expect(emit(['activity', '--model', 'grok', '--state', 'working', '--task', '   ']).code).toBe(0);
    const [task, note, blank] = events().slice(-3).map(parsePixelEvent);
    expect(task.summary).toBe('<b>審查</b> 用 [REDACTED] 讀 ~\\notes');
    expect([...note.summary!]).toHaveLength(40);
    expect(blank.summary).toBeNull();
    expect(read('events.jsonl')).not.toContain(FAKE_KEY);
  });
});

describe('emit for M2 replay and staleness', () => {
  const HOUR = 3_600_000;

  it('quota --stale: opus updated_at and the agy file mtime are an hour old', () => {
    expect(emit(['quota', '--model', 'opus', '--used', '10', '--stale']).code).toBe(0);
    const age = Date.now() - Date.parse(parseStatusline(read('statusline-state.json')).updated_at);
    expect(age).toBeGreaterThan(HOUR - 60_000);
    expect(age).toBeLessThan(HOUR + 60_000);

    expect(emit(['quota', '--model', 'neon', '--remaining', '50', '--stale']).code).toBe(0);
    expect(Date.now() - statSync(join(dir, 'data', 'agy-usage.json')).mtimeMs).toBeGreaterThan(HOUR - 60_000);
  });

  it('activity --ts backdates the line', () => {
    expect(emit(['activity', '--model', 'neon', '--state', 'working', '--task', 'old', '--ts', '2026-12-01T00:00:00Z']).code).toBe(0);
    expect(parsePixelEvent(events().at(-1)!).ts).toBe('2026-12-01T00:00:00.000Z');
  });

  it('hook converts a raw payload from stdin like the real hook, redacted', () => {
    const command = { command: `agy -p "use ${FAKE_KEY}" --model gemini-4-neon-high`, run_in_background: false };
    expect(emit(['hook'], undefined, JSON.stringify(preToolUse('Bash', command, 'toolu_1'))).code).toBe(0);
    expect(emit(['hook', '--ts', '2026-12-01T00:00:00Z'], undefined, JSON.stringify(postToolUse('Agent', agentInput('Explore'), 'toolu_2', agentLaunched('agent-9', 'claude-sonnet-5')))).code).toBe(0);
    const [pre, post] = events().slice(-2).map(parsePixelEvent);
    // Of the command, only the model id it names stays: the look of the work (12/9 第 3 點).
    expect(pre).toMatchObject({ v: 2, source: 'hook', event: 'PreToolUse', tool_name: 'Bash', detected_model: 'neon', delegate_model: 'gemini-4-neon-high', summary: '執行指令' });
    expect(post.summary).toBe('審查解析器');
    expect(read('events.jsonl').replaceAll('"delegate_model":"gemini-4-neon-high"', '')).not.toMatch(/agy -p|"use |gemini-4-neon-high/);
    expect(post).toMatchObject({ ts: '2026-12-01T00:00:00.000Z', launched_agent_id: 'agent-9', resolved_model: 'claude-sonnet-5' });
    expect(read('events.jsonl')).not.toContain(FAKE_KEY);
  });

  it('hook converts an agy payload too, started by the user unless --from-claude or --as-controller says who started it', () => {
    expect(emit(['hook'], undefined, JSON.stringify(agyPreToolUse(runCommand('call-1')))).code).toBe(0);
    expect(emit(['hook', '--from-claude'], undefined, JSON.stringify(agyStop())).code).toBe(0);
    expect(emit(['hook', '--as-controller'], undefined, JSON.stringify(agyStop())).code).toBe(0);
    // Written nothing: the office does not keep SessionStart.
    expect(emit(['hook'], undefined, JSON.stringify(agySessionStart()))).toMatchObject({ code: 2 });
    const [pre, stopped, controlled] = events().slice(-3).map(parsePixelEvent);
    expect(pre).toMatchObject({ event: 'PreToolUse', tool_name: 'run_command', summary: AGY_SUMMARY, detected_model: 'neon', antigravity: { from_claude: false, controller: false } });
    expect(stopped).toMatchObject({ event: 'Stop', antigravity: { from_claude: true, controller: false, outcome: 'done' } });
    expect(controlled).toMatchObject({ event: 'Stop', antigravity: { from_claude: false, controller: true, outcome: 'done' } });
    expect(read('events.jsonl')).not.toContain(FAKE_KEY);
  });

  it('hook refuses stdin that is not a hook payload', () => {
    expect(emit(['hook'], undefined, '{"hello":1}')).toMatchObject({ code: 2 });
    expect(emit(['hook'], undefined, 'not json')).toMatchObject({ code: 2 });
    expect(events()).toHaveLength(5);
  });
});
