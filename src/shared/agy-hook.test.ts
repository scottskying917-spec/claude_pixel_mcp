import { describe, expect, it } from 'vitest';
import {
  AGY_CONVERSATION,
  AGY_MODEL,
  AGY_SUB_CONVERSATION,
  AGY_SUMMARY,
  agyPostInvocation,
  agyPostToolUse,
  agyPreInvocation,
  agyPreToolUse,
  agySessionStart,
  agyStop,
  editFile,
  invokeSubagent,
  readFile,
  runCommand,
  searchWeb,
  writeFile,
} from '../../fixtures/agy-hook-payloads.ts';
import { DEMO_CWD, DEMO_HOME, FAKE_KEY, preToolUse, stop } from '../../fixtures/hook-payloads.ts';
import { agyPayloadToPixelEvent } from './agy-hook.ts';
import { parsePixelEvent } from './formats.ts';

const NOW = new Date('2026-12-09T13:20:00Z');
const toEvent = (payload: unknown, fromClaude = false, controller = false) => agyPayloadToPixelEvent(payload, NOW, DEMO_HOME, { fromClaude, controller });

describe('agyPayloadToPixelEvent', () => {
  it('keeps PreToolUse and PostToolUse under their own names, keyed by the tool call id, for the root conversation', () => {
    for (const [payload, event] of [
      [agyPreToolUse(readFile('call-read-1')), 'PreToolUse'],
      [agyPostToolUse(readFile('call-read-1')), 'PostToolUse'],
    ] as const) {
      expect(toEvent(payload)).toEqual({
        v: 2,
        ts: NOW.toISOString(),
        source: 'hook',
        event,
        session_id: AGY_CONVERSATION,
        project: 'demo-office',
        cwd: DEMO_CWD,
        tool_name: 'read_file',
        tool_use_id: 'call-read-1',
        run_in_background: null,
        detected_model: 'neon',
        delegate_model: null,
        state: null,
        subagent: null,
        notification_type: null,
        summary: '讀檔案',
        background_task_id: null,
        background_output_path: null,
        launched_agent_id: null,
        resolved_model: null,
        background_task_ids: null,
        rate_limited: null,
        is_verify: null,
        antigravity: { model: AGY_MODEL, from_claude: false, controller: false, outcome: null },
        codex: null,
      });
    }
  });

  it('keeps only the first model call of a turn, as 思考中', () => {
    expect(toEvent(agyPreInvocation(0))).toMatchObject({ event: 'PreInvocation', summary: '思考中', tool_name: null, tool_use_id: null });
    expect(toEvent(agyPreInvocation(1, 3))).toBeNull();
  });

  it('writes nothing for SessionStart and PostInvocation', () => {
    expect(toEvent(agySessionStart())).toBeNull();
    expect(toEvent(agyPostInvocation(0))).toBeNull();
  });

  it('keeps a Stop only once agy is fully idle with no continuation', () => {
    expect(toEvent(agyStop())).toMatchObject({ event: 'Stop', summary: '回合結束', antigravity: { outcome: 'done' } });
    expect(toEvent(agyStop({ fullyIdle: false }))).toBeNull();
    expect(toEvent(agyStop({ continuationActive: true }))).toBeNull();
  });

  it('reads how the run ended from terminationReason and error, keeping neither', () => {
    const outcome = (fields: Parameters<typeof agyStop>[0]) => toEvent(agyStop(fields))!.antigravity!.outcome;
    expect(outcome({ terminationReason: 'USER_CANCELED' })).toBe('interrupted');
    expect(outcome({ terminationReason: 'ERROR', error: `failed reading ${DEMO_HOME}\\x with ${FAKE_KEY}` })).toBe('interrupted');
    expect(outcome({ terminationReason: 'ERROR', error: 'RESOURCE_EXHAUSTED: 429 Too Many Requests' })).toBe('rate_limited');
    const text = JSON.stringify(toEvent(agyStop({ terminationReason: 'ERROR', error: `boom ${FAKE_KEY}` })));
    expect(text).not.toMatch(/boom|ERROR|sk-test/);
  });

  it("shows run_command's own summary, sanitized, and decides is_verify from its command line without keeping it", () => {
    expect(toEvent(agyPreToolUse(runCommand('call-run-1')))).toMatchObject({ tool_name: 'run_command', summary: AGY_SUMMARY, is_verify: true });
    expect(toEvent(agyPreToolUse(runCommand('call-run-2', 'git status')))).toMatchObject({ is_verify: false });
    const keyed = toEvent(agyPreToolUse(runCommand('call-run-3', 'ls', `<b>讀</b> ${DEMO_HOME}\\notes 用 ${FAKE_KEY}`)))!;
    expect(keyed.summary).toBe('<b>讀</b> ~\\notes 用 [REDACTED]');
    expect(toEvent(agyPreToolUse(runCommand('call-run-4', 'ls', '')))).toMatchObject({ summary: '執行指令' });
  });

  it('never records the prompt, tool output, file contents, edits, subagent prompt, command line or transcript paths', () => {
    const payloads = [
      agyPreInvocation(0),
      ...[readFile('c1'), writeFile('c2'), editFile('c3'), runCommand('c4'), invokeSubagent('c5'), searchWeb('c6')].flatMap((call) => [
        agyPreToolUse(call),
        agyPostToolUse(call, `error with ${FAKE_KEY}`),
      ]),
      agyStop({ terminationReason: 'ERROR', error: FAKE_KEY }),
    ];
    for (const payload of payloads) expect(JSON.stringify(payload)).toContain(FAKE_KEY);
    const text = payloads.map((p) => JSON.stringify(toEvent(p))).join('\n');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toMatch(/secret-plan|antigravity-cli|brain|README|plan\.md|config\.ts|npm test|researcher|demo office hooks|output with/);
    // cwd stays a real local path (plan correction 5); nothing else may hold the home dir.
    for (const line of payloads.map((p) => toEvent(p)!)) expect(JSON.stringify({ ...line, cwd: null })).not.toContain(JSON.stringify(DEMO_HOME).slice(1, -1));
  });

  it('gives the tools their plain phrases', () => {
    const summary = (call: ReturnType<typeof readFile>) => toEvent(agyPreToolUse(call))!.summary;
    expect([writeFile('a'), editFile('b'), invokeSubagent('c'), searchWeb('d')].map(summary)).toEqual(['修改檔案', '修改檔案', '指派子代理', '查資料']);
    expect(summary({ id: 'e', name: 'mcp_demo_lookup', args: {} })).toBe('使用工具');
  });

  it("puts a subagent's tool events on its root conversation, and drops its own turn start and Stop", () => {
    const sub = { conversationId: AGY_SUB_CONVERSATION, rootConversationId: AGY_CONVERSATION };
    expect(toEvent(agyPreToolUse(readFile('s1'), 2, sub))).toMatchObject({ session_id: AGY_CONVERSATION, subagent: null });
    expect(toEvent(agyPostToolUse(readFile('s1'), '', 2, sub))).toMatchObject({ event: 'PostToolUse', session_id: AGY_CONVERSATION });
    expect(toEvent(agyStop({}, sub))).toBeNull();
    expect(toEvent(agyPreInvocation(0, 1, sub))).toBeNull();
    // The root's own keep counting, and so does a payload with no root.
    expect(toEvent(agyStop())).toMatchObject({ event: 'Stop' });
    const { rootConversationId: _gone, ...rootless } = agyStop();
    expect(toEvent(rootless)).toMatchObject({ event: 'Stop', session_id: AGY_CONVERSATION });
  });

  it('names the Gemini creature for its model: started by the user, any other model is Neon; started by Claude, it is none', () => {
    const creature = (model: string, fromClaude: boolean) => toEvent(agyPreToolUse(readFile('m'), 2, { model }), fromClaude)!.detected_model;
    expect(creature('gemini-4-hydrogen-high', false)).toBe('hydrogen');
    expect(creature('gemini-4-neon-low', false)).toBe('neon');
    expect(creature('claude-opus-5-5-high', false)).toBe('neon');
    expect(creature('gemini-4-hydrogen-high', true)).toBe('hydrogen');
    expect(creature('gemini-4-neon-low', true)).toBe('neon');
    expect(creature('claude-opus-5-5-high', true)).toBeNull();
  });

  it('records whether Claude Code started it, and whether the office started it as the controller', () => {
    expect(toEvent(agyPreInvocation(0), true)!.antigravity).toEqual({ model: AGY_MODEL, from_claude: true, controller: false, outcome: null });
    expect(toEvent(agyPreInvocation(0), false)!.antigravity!.from_claude).toBe(false);
    expect(toEvent(agyPreInvocation(0), true, true)!.antigravity).toMatchObject({ from_claude: true, controller: true });
  });

  it('keeps the model name only when it is a plain model id, and still names the creature from it', () => {
    const line = (model: string) => toEvent(agyPreToolUse(readFile('m'), 2, { model }))!;
    expect(line('claude-opus-5-5-high:thinking_v2').antigravity!.model).toBe('claude-opus-5-5-high:thinking_v2');
    for (const model of [`gemini-4-neon-${'x'.repeat(5000)}`, 'gemini-4-neon\u0007\nlow', 'gemini 4 neon', `${'a'.repeat(65)}`]) {
      expect(line(model).antigravity!.model, model.slice(0, 20)).toBeNull();
    }
    expect(line(`gemini-4-neon-${'x'.repeat(5000)}`).detected_model).toBe('neon');
    expect(JSON.stringify(line(`gemini-4-neon-${'x'.repeat(5000)}`)).length).toBeLessThan(1000);
    expect(line('a'.repeat(64)).antigravity!.model).toBe('a'.repeat(64));
  });

  it("is null for anything not agy's: Claude Code payloads, junk, or a payload missing one of the three agy keys", () => {
    for (const raw of [preToolUse('Bash', { command: 'ls' }, 't1'), stop(), null, [], 'x', {}]) expect(toEvent(raw)).toBeNull();
    for (const key of ['hookEventName', 'conversationId', 'modelName']) {
      const { [key]: _gone, ...rest } = agyPreToolUse(readFile('k'));
      expect(toEvent(rest), key).toBeNull();
    }
  });

  it('writes lines the office reads back unchanged', () => {
    for (const payload of [agyPreInvocation(0), agyPreToolUse(runCommand('r')), agyPostToolUse(readFile('p')), agyStop({ terminationReason: 'USER_CANCELED' })]) {
      const event = toEvent(payload, true)!;
      expect(parsePixelEvent(JSON.stringify(event))).toEqual(event);
    }
  });
});
