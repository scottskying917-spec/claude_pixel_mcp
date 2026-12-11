import { describe, expect, it } from 'vitest';
import { agyPostInvocation, agyPostToolUse, agyPreInvocation, agyPreToolUse, agySessionStart, agyStop, readFile, runCommand } from '../../fixtures/agy-hook-payloads.ts';
import { codexBash, codexPermission, codexPostToolUse, codexPreToolUse, codexPrompt, codexSessionEnd, codexSessionStart, codexStop, codexSubagentStart, codexSubagentStop } from '../../fixtures/codex-hook-payloads.ts';
import { bashOutput, DEMO_CWD, DEMO_HOME, FAKE_KEY, notification, permissionRequest, postToolUse, preToolUse, sessionEnd, sessionStart, stop, subagentStart, subagentStop } from '../../fixtures/hook-payloads.ts';
import { agyPayloadToPixelEvent } from './agy-hook.ts';
import { DRIFT_MAX_KEYS, DRIFT_REPEAT_MS, DRIFT_WINDOW_MS, describeDrift, driftKey, driftLine, hookDrift, oldDriftPath, openStdinDrift, parseDriftLog, recentDriftKeys, statuslineDrift, stdinDrift, summarizeDrift, type DriftFinding, type DriftRecord } from './drift.ts';
import { AGY_HOOK_EVENTS, CODEX_HOOK_EVENTS, HOOK_EVENTS } from './hook-snippet.ts';
import { statuslineState } from './statusline.ts';

const NOW = new Date('2026-12-11T06:00:00Z');
type Payload = Record<string, unknown>;
const without = (payload: Payload, ...keys: string[]): Payload => Object.fromEntries(Object.entries(payload).filter(([key]) => !keys.includes(key)));
/** No value of a demo payload: its home, its project, its key. */
const holdsNoValue = (findings: unknown) => {
  const text = JSON.stringify(findings);
  for (const value of [FAKE_KEY, DEMO_HOME, DEMO_CWD, 'demo-session', 'toolu_', 'npm test']) expect(text).not.toContain(value);
  expect(text).not.toContain(JSON.stringify(DEMO_HOME).slice(1, -1));
};

describe('hookDrift: payloads as measured are read whole', () => {
  it('every Claude Code event the office registers', () => {
    const payloads = [
      sessionStart(),
      preToolUse('Bash', { command: 'npm test' }, 'toolu_1'),
      postToolUse('Bash', { command: 'npm test' }, 'toolu_1', bashOutput()),
      permissionRequest('Bash', { command: 'npm test' }),
      notification('permission_prompt'),
      subagentStart('agent-1', 'Explore'),
      subagentStop('agent-1', 'Explore'),
      stop(),
      sessionEnd(),
    ];
    expect(payloads.map((p) => p.hook_event_name)).toEqual([...HOOK_EVENTS]);
    for (const payload of payloads) expect(hookDrift(payload, false), String(payload.hook_event_name)).toEqual([]);
  });

  it('every Codex event the office registers, under --codex', () => {
    const payloads = [codexSessionStart(), codexPrompt(), codexPreToolUse('Bash', codexBash(), 'call_1'), codexPostToolUse('Bash', codexBash(), 'call_1'), codexPermission('Bash', codexBash()), codexStop(), codexSubagentStart(), codexSubagentStop(), codexSessionEnd()];
    expect(payloads.map((p) => p.hook_event_name)).toEqual([...CODEX_HOOK_EVENTS]);
    for (const payload of payloads) expect(hookDrift(payload, true), String(payload.hook_event_name)).toEqual([]);
  });

  it("every agy event, the two the office does not register included", () => {
    const payloads = [agyPreInvocation(0), agyPreToolUse(readFile('call-1')), agyPostToolUse(runCommand('call-2')), agyStop(), agySessionStart(), agyPostInvocation(0)];
    expect(payloads.slice(0, 4).map((p) => p.hookEventName)).toEqual([...AGY_HOOK_EVENTS]);
    for (const payload of payloads) expect(hookDrift(payload, false), String(payload.hookEventName)).toEqual([]);
  });
});

describe('hookDrift: what the office looks for and does not find', () => {
  it('a renamed field is a missing one, and the new name shows among the fields: names only, never a value', () => {
    const renamed = { ...without(preToolUse('Bash', { command: `npm test ${FAKE_KEY}` }, 'toolu_1'), 'session_id'), sessionId: 'demo-session-0001' };
    const findings = hookDrift(renamed, false);
    expect(findings).toEqual([{ source: 'claude', kind: 'missing-field', event: 'PreToolUse', field: 'session_id', keys: ['cwd', 'effort', 'hook_event_name', 'permission_mode', 'prompt_id', 'sessionId', 'tool_input', 'tool_name', 'tool_use_id', 'transcript_path'], version: null }]);
    holdsNoValue(findings);
  });

  it('one finding per missing field: the session, the folder, the tool of a tool event, the agent of a subagent event', () => {
    const fields = (payload: Payload, codex = false) => hookDrift(payload, codex).map((f) => `${f.source} ${f.kind} ${f.event} ${f.field}`);
    expect(fields(without(stop(), 'session_id', 'cwd'))).toEqual(['claude missing-field Stop session_id', 'claude missing-field Stop cwd']);
    expect(fields(without(permissionRequest('Bash', {}), 'tool_name'))).toEqual(['claude missing-field PermissionRequest tool_name']);
    expect(fields(without(subagentStop('agent-1', 'Explore'), 'agent_id'))).toEqual(['claude missing-field SubagentStop agent_id']);
    // An empty or non-string value is no value, as the decoder reads it.
    expect(fields({ ...stop(), session_id: '' })).toEqual(['claude missing-field Stop session_id']);
    expect(fields({ ...stop(), cwd: 7 })).toEqual(['claude missing-field Stop cwd']);
    expect(fields(without(codexPreToolUse('Bash', codexBash(), 'call_1'), 'tool_name'), true)).toEqual(['codex missing-field PreToolUse tool_name']);
    // A tool event's tool is not asked of the others.
    expect(fields(without(stop(), 'tool_name'))).toEqual([]);
  });

  it('an event the office does not read, by its name when it is a plain one', () => {
    expect(hookDrift({ ...stop(), hook_event_name: 'PreCompact' }, false)).toMatchObject([{ source: 'claude', kind: 'unknown-event', event: 'PreCompact', field: null }]);
    // Codex has no Notification; Claude Code's hook is not sent UserPromptSubmit.
    expect(hookDrift({ ...codexStop(), hook_event_name: 'Notification' }, true)).toMatchObject([{ source: 'codex', kind: 'unknown-event', event: 'Notification' }]);
    expect(hookDrift(codexPrompt(), false)).toMatchObject([{ source: 'claude', kind: 'unknown-event', event: 'UserPromptSubmit' }]);
    const odd = hookDrift({ ...stop(), hook_event_name: `Stop ${FAKE_KEY}` }, false);
    expect(odd).toMatchObject([{ kind: 'unknown-event', event: '?' }]);
    holdsNoValue(odd);
  });

  it("agy's payload: the fields whose absence makes the decoder drop the event without a word", () => {
    const fields = (payload: Payload) => hookDrift(payload, false).map((f) => `${f.source} ${f.kind} ${f.event} ${f.field}`);
    const noModel = without(agyPreToolUse(readFile('call-1')), 'modelName');
    expect(agyPayloadToPixelEvent(noModel, NOW, DEMO_HOME, { fromClaude: false, controller: false })).toBeNull();
    expect(fields(noModel)).toEqual(['agy missing-field PreToolUse modelName']);
    expect(fields(without(agyStop(), 'conversationId', 'cwd'))).toEqual(['agy missing-field Stop conversationId', 'agy missing-field Stop cwd']);
    expect(fields({ ...agyPreToolUse(readFile('call-1')), toolCall: { id: 'call-1', toolName: 'read_file' } })).toEqual(['agy missing-field PreToolUse toolCall.name']);
    expect(fields(without(agyPostToolUse(readFile('call-1')), 'toolCall'))).toEqual(['agy missing-field PostToolUse toolCall.name']);
    expect(fields(without(agyStop(), 'fullyIdle'))).toEqual(['agy missing-field Stop fullyIdle']);
    expect(fields({ ...agyPreInvocation(0), invocationNum: '0' })).toEqual(['agy missing-field PreInvocation invocationNum']);
    expect(fields({ ...agyStop(), hookEventName: 'PreCompaction' })).toEqual(['agy unknown-event PreCompaction null']);
    // The two agy events the office leaves out are asked for nothing.
    expect(fields(without(agySessionStart(), 'modelName', 'conversationId'))).toEqual([]);
    holdsNoValue(hookDrift(noModel, false));
  });

  it('a payload that names no event, and input that is no object', () => {
    expect(hookDrift({ tool_name: 'Bash', cwd: DEMO_CWD }, false)).toEqual([{ source: 'hook', kind: 'no-event-name', event: null, field: null, keys: ['cwd', 'tool_name'], version: null }]);
    // Under --codex only Codex's own name counts: agy's is not looked for.
    expect(hookDrift(agyStop(), true)).toMatchObject([{ source: 'codex', kind: 'no-event-name' }]);
    for (const raw of [[], null, 'text', 7]) {
      expect(hookDrift(raw, false)).toEqual([{ source: 'hook', kind: 'unreadable', event: null, field: null, keys: [], version: null }]);
      expect(hookDrift(raw, true)).toMatchObject([{ source: 'codex', kind: 'unreadable' }]);
    }
    expect(stdinDrift(false, false)).toMatchObject({ source: 'hook', kind: 'unreadable' });
    expect(stdinDrift(true, true)).toMatchObject({ source: 'codex', kind: 'stdin-timeout' });
  });

  it('keeps only identifier-like field names, sorted and capped, and a plain version', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`field_${String(i).padStart(2, '0')}`, i]));
    const [finding] = hookDrift({ ...many, [`${DEMO_HOME}\\notes.md`]: 1, 'has space': 2, [FAKE_KEY]: 3, '9lives': 4, version: '2.1.336' }, false);
    expect(finding.keys).toHaveLength(DRIFT_MAX_KEYS);
    expect(finding.keys[0]).toBe('field_00');
    expect(finding.keys.every((key) => /^[A-Za-z][A-Za-z0-9_]*$/.test(key))).toBe(true);
    expect(finding.version).toBe('2.1.336');
    holdsNoValue(finding);
    expect(hookDrift({ version: `1.0 ${FAKE_KEY}` }, false)[0].version).toBeNull();
    expect(hookDrift({ version: 2 }, false)[0].version).toBeNull();
  });
});

describe('openStdinDrift: a whole payload from a stdin its caller never closed', () => {
  it('says whose it is and which event, by the names alone', () => {
    const say = (raw: unknown, codex = false) => {
      const finding = openStdinDrift(raw, codex);
      expect(finding).toMatchObject({ kind: 'stdin-open', field: null });
      holdsNoValue(finding);
      return `${finding.source} ${finding.event}`;
    };
    expect(say(preToolUse('Bash', { command: `npm test ${FAKE_KEY}` }, 'toolu_1'))).toBe('claude PreToolUse');
    expect(say(agyStop())).toBe('agy Stop');
    expect(say(codexStop(), true)).toBe('codex Stop');
    // Under --codex a payload is Codex's whatever it holds, as the hook reads it.
    expect(say(agyStop(), true)).toBe('codex null');
    expect(say({ tool_name: 'Bash' })).toBe('hook null');
    expect(say({ hook_event_name: `Stop ${FAKE_KEY}` })).toBe('claude ?');
    expect(say([])).toBe('hook null');
    expect(openStdinDrift(stop(), false).keys).toContain('hook_event_name');
  });

  it('is not what a half payload leaves: that one is lost, and says so under another kind', () => {
    expect(stdinDrift(false, true)).toMatchObject({ source: 'hook', kind: 'stdin-timeout', event: null });
    expect(stdinDrift(true, false)).toMatchObject({ source: 'codex', kind: 'unreadable' });
  });
});

describe('statuslineDrift', () => {
  const whole = { version: '2.1.336', model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, rate_limits: { five_hour: { used_percentage: 24, resets_at: 1796321400 }, seven_day: { used_percentage: 41, resets_at: 1796472000 } } };
  const fields = (input: unknown) => statuslineDrift(input).map((f) => `${f.kind} ${f.field}`);

  it('reads Claude Code\'s input whole; no quota at all is an API-key account, not a change', () => {
    expect(statuslineDrift(whole)).toEqual([]);
    expect(statuslineState(whole, NOW)).not.toBeNull();
    for (const input of [{ model: whole.model }, { model: whole.model, rate_limits: {} }, { model: whole.model, rate_limits: null }, { rate_limits: { five_hour: whole.rate_limits.five_hour, seven_day: null } }, {}]) expect(statuslineDrift(input)).toEqual([]);
  });

  it('a window that is there and cannot be read, exactly when the office loses that window', () => {
    const renamed = { ...whole, rate_limits: { five_hour: { utilization: 24, resets_at: 1796321400 }, seven_day: whole.rate_limits.seven_day } };
    expect(statuslineDrift(renamed)).toEqual([{ source: 'statusline', kind: 'missing-field', event: null, field: 'rate_limits.five_hour', keys: ['model', 'rate_limits', 'version'], version: '2.1.336' }]);
    expect(statuslineState(renamed, NOW)?.rate_limits).toEqual({ seven_day: whole.rate_limits.seven_day });
    expect(fields({ rate_limits: { five_hour: { used_percentage: 24 }, seven_day: { used_percentage: '41', resets_at: 1 } } })).toEqual(['missing-field rate_limits.five_hour', 'missing-field rate_limits.seven_day']);
    expect(fields({ rate_limits: 'soon' })).toEqual(['missing-field rate_limits']);
    expect(fields({ model: { id: 'claude-opus-5-5' } })).toEqual(['missing-field model.display_name']);
    expect(fields({ model: 'Opus 5.5' })).toEqual(['missing-field model.display_name']);
  });

  it('input that is no JSON object', () => {
    for (const input of [null, [], 'text']) expect(statuslineDrift(input)).toEqual([{ source: 'statusline', kind: 'unreadable', event: null, field: null, keys: [], version: null }]);
  });
});

describe('the drift file', () => {
  const finding: DriftFinding = { source: 'claude', kind: 'missing-field', event: 'Stop', field: 'session_id', keys: ['cwd', 'hook_event_name'], version: null };
  const record = (over: Partial<DriftRecord> = {}): DriftRecord => ({ v: 1, ts: NOW.toISOString(), ...finding, ...over });
  const at = (iso: string, over: Partial<DriftRecord> = {}) => record({ ts: iso, ...over });

  it('one JSON line per finding, read back as written', () => {
    const line = driftLine(finding, NOW);
    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual(record());
    expect(parseDriftLog(line + driftLine(stdinDrift(true, true), NOW))).toEqual([record(), { v: 1, ts: NOW.toISOString(), source: 'codex', kind: 'stdin-timeout', event: null, field: null, keys: [], version: null }]);
    expect(parseDriftLog(driftLine({ ...finding, event: '?', kind: 'unknown-event', field: null }, NOW))).toHaveLength(1);
  });

  it('skips a torn line, another version, and a line whose names are not names', () => {
    const lines = [
      '{"v":1,"ts":"2026-12-11T06:00',
      '',
      'not json',
      JSON.stringify(record({ v: 2 as 1 })),
      JSON.stringify(record({ ts: 'yesterday' })),
      // Only a time as the hook writes it: the doctor prints it as it is, and Date.parse reads far looser text.
      JSON.stringify(record({ ts: `${DEMO_HOME} 1` })),
      JSON.stringify(record({ ts: '2026-12-11T06:00:00Z' })),
      JSON.stringify(record({ ts: '2026-12-11 06:00:00.000Z' })),
      JSON.stringify(record({ ts: '2026-13-41T06:00:00.000Z' })),
      JSON.stringify(record({ source: 'grok' as 'claude' })),
      JSON.stringify(record({ kind: 'renamed' as 'unreadable' })),
      JSON.stringify(record({ event: `Stop ${FAKE_KEY}` })),
      JSON.stringify(record({ field: `${DEMO_HOME}\\x` })),
      JSON.stringify(record({ keys: ['ok', 'has space'] })),
      JSON.stringify(record({ version: 'a b' })),
      JSON.stringify(record()),
    ];
    expect(parseDriftLog(lines.join('\n'))).toEqual([record()]);
  });

  it('is set aside under one fixed name', () => {
    expect(oldDriftPath('C:\\data\\drift.jsonl')).toBe('C:\\data\\drift.old.jsonl');
  });

  it('summarizes the last 7 days: one group per source, kind, event and field, the latest first and as it last looked', () => {
    const groups = summarizeDrift(
      [
        at('2026-12-10T01:00:00Z'),
        at('2026-12-11T05:00:00Z', { keys: ['cwd', 'hook_event_name', 'sessionId'], version: '2.2.0' }),
        at('2026-12-09T01:00:00Z'),
        at('2026-12-11T05:30:00Z', { event: 'PreToolUse' }),
        at('2026-12-10T02:00:00Z', { source: 'agy', event: 'Stop', field: 'fullyIdle' }),
        at(new Date(NOW.getTime() - DRIFT_WINDOW_MS - 1).toISOString(), { source: 'statusline', kind: 'unreadable', event: null, field: null }),
      ],
      NOW,
    );
    expect(groups.map((g) => [g.source, g.event, g.field, g.count, g.first, g.last])).toEqual([
      ['claude', 'PreToolUse', 'session_id', 1, '2026-12-11T05:30:00Z', '2026-12-11T05:30:00Z'],
      ['claude', 'Stop', 'session_id', 3, '2026-12-09T01:00:00Z', '2026-12-11T05:00:00Z'],
      ['agy', 'Stop', 'fullyIdle', 1, '2026-12-10T02:00:00Z', '2026-12-10T02:00:00Z'],
    ]);
    expect(groups[1]).toMatchObject({ keys: ['cwd', 'hook_event_name', 'sessionId'], version: '2.2.0' });
    expect(summarizeDrift([], NOW)).toEqual([]);
  });

  it('tells a repeat: the same source, kind, event and field, written within the last hour', () => {
    expect(driftKey(finding)).toBe(driftKey(record({ keys: ['other'], version: '9.9.9' })));
    for (const over of [{ source: 'codex' }, { kind: 'unknown-event' }, { event: 'PreToolUse' }, { field: 'cwd' }] as Partial<DriftRecord>[]) expect(driftKey(record(over))).not.toBe(driftKey(finding));
    const ago = (ms: number, over: Partial<DriftRecord> = {}) => record({ ts: new Date(NOW.getTime() - ms).toISOString(), ...over });
    const recent = recentDriftKeys([ago(DRIFT_REPEAT_MS, { field: 'cwd' }), ago(DRIFT_REPEAT_MS - 1), ago(-5_000, { event: 'PreToolUse' })], NOW);
    // An hour old to the millisecond is no longer a repeat; a line dated ahead (the clock was set back) still is.
    expect([...recent]).toEqual([driftKey(finding), driftKey(record({ event: 'PreToolUse' }))]);
    expect(recentDriftKeys([], NOW).size).toBe(0);
  });

  it('describes a group in one line', () => {
    const [many, once] = summarizeDrift([at('2026-12-10T01:00:00Z'), at('2026-12-11T05:00:00Z', { version: '2.2.0' }), at('2026-12-11T05:30:00Z', { source: 'codex', kind: 'stdin-timeout', event: null, field: null, keys: [] })], NOW).reverse();
    expect(describeDrift(many)).toBe('Claude Code hook: Stop without session_id (noted 2 times, 2026-12-10T01:00:00Z to 2026-12-11T05:00:00Z; version 2.2.0; fields: cwd, hook_event_name)');
    expect(describeDrift(once)).toBe('Codex hook: input that never finished arriving, and was given up (noted once, 2026-12-11T05:30:00Z)');
    const say = (over: Partial<DriftRecord>) => describeDrift(summarizeDrift([record({ keys: [], ...over })], NOW)[0]).replace(/ \(noted once.*$/, '');
    expect(say({ source: 'agy', kind: 'stdin-open', field: null })).toBe('agy hook: Stop kept, on a stdin its caller never closed: the hook waited its whole time');
    expect(say({ source: 'hook', kind: 'stdin-open', event: null, field: null })).toBe('hook: a payload kept, on a stdin its caller never closed: the hook waited its whole time');
    expect(say({ source: 'agy', kind: 'unknown-event', event: 'PreCompaction', field: null })).toBe('agy hook: an event the office does not read: PreCompaction');
    expect(say({ source: 'hook', kind: 'no-event-name', event: null, field: null })).toBe('hook: a payload with no event name');
    expect(say({ source: 'hook', kind: 'unreadable', event: null, field: null })).toBe('hook: input that is not a JSON object');
    expect(say({ source: 'statusline', kind: 'missing-field', event: null, field: 'rate_limits.five_hour' })).toBe('Claude Code status line: input without rate_limits.five_hour');
  });
});
