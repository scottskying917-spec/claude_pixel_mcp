import { describe, expect, it } from 'vitest';
import {
  DEMO_HOME,
  agentInput,
  agentLaunched,
  backgroundTask,
  bashBackgroundLaunched,
  bashOutput,
  notification,
  permissionRequest,
  postToolUse,
  preToolUse,
  sessionEnd,
  stop,
  subagentStart,
  subagentStop,
} from '../../fixtures/hook-payloads.ts';
import type { PixelEvent } from './formats.ts';
import { hookPayloadToPixelEvent } from './model-detector.ts';
import { normalizeAllQuotas } from './quota-normalizer.ts';
import { STOPPED_SUBAGENTS_REMEMBERED, TIMEOUT_MS, applyPixelEvent, buildOfficeSnapshot, completeBackgroundJob, createOfficeMachine, setController, setQuotas, tickTimeouts } from './state-machine.ts';
import type { CreatureSnapshot, ModelId } from './types.ts';

const T0 = Date.parse('2026-12-04T01:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;

const neonBg = { command: 'agy -p "review" --model gemini-4-neon-high', run_in_background: true };
const hydrogenBg = { command: 'agy -p "review" --model gemini-4-hydrogen-high', run_in_background: true };
const grokFg = { command: 'grok -p "what do people say"' };
const melo = (agent_id: string, agent_type = 'Explore') => ({ agent_id, agent_type });

/** A fresh office fed hook payloads at offsets from T0, read back through snapshots. */
function office() {
  const m = createOfficeMachine();
  const feed = (offsetMs: number, payload: Record<string, unknown>) => applyPixelEvent(m, hookPayloadToPixelEvent(payload, new Date(T0 + offsetMs), DEMO_HOME)!);
  const snapshot = (offsetMs: number) => {
    tickTimeouts(m, T0 + offsetMs);
    return buildOfficeSnapshot(m, T0 + offsetMs);
  };
  /** A fixed creature by model id, or any instance by its instance id; undefined when absent. */
  const creature = (offsetMs: number, key: ModelId | `subagent:${string}`): CreatureSnapshot | undefined =>
    snapshot(offsetMs).creatures.find((c) => c.instanceId === (key.startsWith('subagent:') ? key : `model:${key}`));
  const state = (offsetMs: number, key: ModelId | `subagent:${string}`) => creature(offsetMs, key)?.state;
  return { m, feed, snapshot, creature, state };
}

describe('the office at rest', () => {
  it('starts with the five fixed creatures, idle, quota unknown', () => {
    const { snapshot } = office();
    const s = snapshot(0);
    expect(s.creatures.map((c) => [c.instanceId, c.id, c.state, c.quota.status])).toEqual([
      ['model:opus', 'opus', 'idle', 'unknown'],
      ['model:neon', 'neon', 'idle', 'unknown'],
      ['model:hydrogen', 'hydrogen', 'idle', 'unknown'],
      ['model:grok', 'grok', 'idle', 'unknown'],
      ['model:sonnet', 'sonnet', 'idle', 'unknown'],
    ]);
  });
});

describe('working and verifying (Opus)', () => {
  it('works through a turn and goes idle at Stop, with the task in its history', () => {
    const o = office();
    o.feed(0, preToolUse('Edit', { file_path: `${DEMO_HOME}\\projects\\demo-office\\a.ts` }, 't1'));
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'working', toolName: 'Edit', commandPreview: '~\\projects\\demo-office\\a.ts', project: 'demo-office' });
    o.feed(2 * SEC, postToolUse('Edit', {}, 't1', {}));
    expect(o.state(3 * SEC, 'opus')).toBe('working');
    o.feed(4 * SEC, stop());
    const opus = o.creature(5 * SEC, 'opus')!;
    expect(opus.state).toBe('idle');
    expect(opus.history.at(-1)).toMatchObject({ outcome: 'done', ts: new Date(T0 + 4 * SEC).toISOString() });
  });

  it('verifies during a test, build or verify command, then works again', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', { command: 'npm test' }, 't1'));
    expect(o.state(SEC, 'opus')).toBe('verifying');
    o.feed(2 * SEC, postToolUse('Bash', { command: 'npm test' }, 't1', bashOutput()));
    expect(o.state(3 * SEC, 'opus')).toBe('working');
    o.feed(4 * SEC, preToolUse('Skill', { skill: 'verify-pixel-office' }, 't2'));
    expect(o.state(5 * SEC, 'opus')).toBe('verifying');
    o.feed(6 * SEC, preToolUse('Bash', { command: 'git status' }, 't3'));
    expect(o.state(7 * SEC, 'opus')).toBe('working');
  });
});

describe('delegating', () => {
  it('foreground grok -p: Opus delegates and Grok works until PostToolUse', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', grokFg, 't1'));
    expect([o.state(SEC, 'opus'), o.state(SEC, 'grok')]).toEqual(['delegating', 'working']);
    // Still delegating well past the 30 s background limit: a foreground call holds until it returns.
    expect(o.state(2 * MIN, 'opus')).toBe('delegating');
    o.feed(2 * MIN, postToolUse('Bash', grokFg, 't1', bashOutput('{"answer":"ok"}')));
    expect([o.state(2 * MIN + SEC, 'opus'), o.state(2 * MIN + SEC, 'grok')]).toEqual(['working', 'idle']);
    expect(o.creature(2 * MIN + SEC, 'grok')!.history.at(-1)!.outcome).toBe('done');
  });

  it('records a 429 from the delegate as rate_limited', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', grokFg, 't1'));
    o.feed(SEC, postToolUse('Bash', grokFg, 't1', bashOutput('', 'Error: 429 Too Many Requests')));
    expect(o.creature(2 * SEC, 'grok')!.history.at(-1)!.outcome).toBe('rate_limited');
  });

  it('background agy -p: the delegate keeps working after PostToolUse; Opus returns to work on its next tool', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', hydrogenBg, 't1'));
    o.feed(SEC, postToolUse('Bash', hydrogenBg, 't1', bashBackgroundLaunched('bg-1')));
    expect([o.state(2 * SEC, 'opus'), o.state(2 * SEC, 'hydrogen'), o.state(2 * SEC, 'neon')]).toEqual(['delegating', 'working', 'idle']);
    o.feed(5 * SEC, preToolUse('Read', { file_path: 'a.ts' }, 't2'));
    expect([o.state(6 * SEC, 'opus'), o.state(6 * SEC, 'hydrogen')]).toEqual(['working', 'working']);
    expect(o.m.backgroundJobs.get('bg-1')).toMatchObject({ model: 'hydrogen', outputPath: '~\\AppData\\Local\\Temp\\claude\\tasks\\bg-1.output' });
  });

  it('the Agent tool: Opus delegates until the async launch returns', () => {
    const o = office();
    o.feed(0, preToolUse('Agent', agentInput('Explore', 'haiku'), 't1'));
    expect(o.state(SEC, 'opus')).toBe('delegating');
    o.feed(2 * SEC, subagentStart('agent-a1', 'Explore'));
    o.feed(2 * SEC, postToolUse('Agent', agentInput('Explore', 'haiku'), 't1', agentLaunched('agent-a1', 'claude-haiku-5-5')));
    expect(o.state(3 * SEC, 'opus')).toBe('working');
  });
});

describe('background job completion', () => {
  it('ends a job once its id leaves background_tasks, not before', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', neonBg, 't1'));
    o.feed(SEC, postToolUse('Bash', neonBg, 't1', bashBackgroundLaunched('bg-1')));
    o.feed(10 * SEC, stop([backgroundTask('bg-1')]));
    expect(o.state(11 * SEC, 'neon')).toBe('working');
    o.feed(90 * SEC, stop([]));
    const neon = o.creature(91 * SEC, 'neon')!;
    expect(neon.state).toBe('idle');
    expect(neon.history.at(-1)).toMatchObject({ outcome: 'done', ts: new Date(T0 + 90 * SEC).toISOString() });
  });

  it('keeps a shared delegate busy until its last job ends', () => {
    const o = office();
    for (const [id, at] of [['bg-1', 0], ['bg-2', 5 * SEC]] as const) {
      o.feed(at, preToolUse('Bash', neonBg, id));
      o.feed(at + SEC, postToolUse('Bash', neonBg, id, bashBackgroundLaunched(id)));
    }
    o.feed(30 * SEC, stop([backgroundTask('bg-2')]));
    expect(o.state(31 * SEC, 'neon')).toBe('working');
    o.feed(40 * SEC, stop([]));
    expect(o.state(41 * SEC, 'neon')).toBe('idle');
  });

  it('ignores a Stop from another session and a Stop without the list', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', neonBg, 't1'));
    o.feed(SEC, postToolUse('Bash', neonBg, 't1', bashBackgroundLaunched('bg-1')));
    o.feed(10 * SEC, stop([], 'demo-session-other'));
    o.feed(20 * SEC, { ...stop(), background_tasks: undefined });
    expect(o.state(21 * SEC, 'neon')).toBe('working');
  });

  it('only the job owner lists it: a subagent stopping does not end Opus’s job', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', neonBg, 't1'));
    o.feed(SEC, postToolUse('Bash', neonBg, 't1', bashBackgroundLaunched('bg-1')));
    o.feed(2 * SEC, subagentStart('agent-a1', 'Explore'));
    o.feed(10 * SEC, subagentStop('agent-a1', 'Explore', []));
    expect(o.state(11 * SEC, 'neon')).toBe('working');
  });

  it('ends a job the main process saw finish (its output file)', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', neonBg, 't1'));
    o.feed(SEC, postToolUse('Bash', neonBg, 't1', bashBackgroundLaunched('bg-1')));
    expect(completeBackgroundJob(o.m, 'bg-1', 'done', T0 + 20 * SEC)).toBe(true);
    expect(completeBackgroundJob(o.m, 'bg-1', 'done', T0 + 21 * SEC)).toBe(false);
    expect(o.state(22 * SEC, 'neon')).toBe('idle');
  });
});

describe('waiting on the user', () => {
  it('PermissionRequest shows ! until the same session moves on', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', { command: 'rm -rf build' }, 't1'));
    o.feed(SEC, permissionRequest('Bash', { command: 'rm -rf build' }));
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', bubble: '!', commandPreview: 'rm -rf build' });
    o.feed(3 * SEC, { ...preToolUse('Read', { file_path: 'x' }, 't9'), session_id: 'demo-session-other' });
    expect(o.state(4 * SEC, 'opus')).toBe('waiting_user');
    o.feed(5 * SEC, postToolUse('Bash', { command: 'rm -rf build' }, 't1', bashOutput()));
    expect(o.creature(6 * SEC, 'opus')).toMatchObject({ state: 'working', bubble: null });
  });

  it('permission_prompt and idle_prompt notifications wait; other notifications do not', () => {
    const o = office();
    o.feed(0, notification('auth_success'));
    expect(o.state(SEC, 'opus')).toBe('idle');
    o.feed(2 * SEC, notification('idle_prompt'));
    expect(o.state(3 * SEC, 'opus')).toBe('waiting_user');
    o.feed(4 * SEC, stop());
    expect(o.state(5 * SEC, 'opus')).toBe('idle');
    o.feed(6 * SEC, notification('permission_prompt'));
    expect(o.state(7 * SEC, 'opus')).toBe('waiting_user');
  });
});

describe('exhausted', () => {
  const quotas = (neonLeft: number) =>
    normalizeAllQuotas(
      {
        statusline: null,
        agyUsage: {
          data: {
            status: 'SUCCESS',
            command: {
              name: 'usage',
              data: {
                groups: [
                  {
                    name: 'Gemini Models',
                    description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen',
                    buckets: [{ id: 'g-5h', window: '5h', remaining_fraction: neonLeft, reset_time: new Date(T0 + 90 * SEC).toISOString() }],
                  },
                ],
              },
            },
          },
          fetchedAtMs: T0,
        },
        stateQuota: [],
      },
      T0,
    );

  it('overrides the shown state of both Gemini creatures, with a countdown, and lifts when quota returns', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', neonBg, 't1'));
    setQuotas(o.m, quotas(0));
    const neon = o.creature(30 * SEC, 'neon')!;
    expect(neon).toMatchObject({ state: 'exhausted', activityState: 'working', countdownSec: 60 });
    expect(o.creature(30 * SEC, 'hydrogen')).toMatchObject({ state: 'exhausted', activityState: 'idle' });
    setQuotas(o.m, quotas(0.5));
    expect([o.state(31 * SEC, 'neon'), o.state(31 * SEC, 'hydrogen')]).toEqual(['working', 'idle']);
  });

  it('hides the ! bubble while the quota is out, and shows it again once the quota returns', () => {
    const o = office();
    o.feed(0, permissionRequest('Bash', { command: 'ls' }));
    const claude = (used: number) =>
      normalizeAllQuotas(
        {
          statusline: { updated_at: new Date(T0).toISOString(), rate_limits: { five_hour: { used_percentage: used, resets_at: (T0 + 90 * SEC) / 1000 } } },
          agyUsage: null,
          stateQuota: [],
        },
        T0,
      );
    setQuotas(o.m, claude(100));
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'exhausted', activityState: 'waiting_user', bubble: null });
    setQuotas(o.m, claude(50));
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', bubble: '!' });
  });
});

describe('anti-zombie timeouts', () => {
  const cases: [string, Record<string, unknown>, ModelId, number][] = [
    ['Opus, non-Bash tool', preToolUse('Read', { file_path: 'a' }, 't1'), 'opus', TIMEOUT_MS.work.opus],
    ['Opus, foreground Bash', preToolUse('Bash', { command: 'ls' }, 't1'), 'opus', TIMEOUT_MS.opusBash],
    ['Opus, verifying in Bash', preToolUse('Bash', { command: 'npm test' }, 't1'), 'opus', TIMEOUT_MS.opusBash],
    ['Opus, verifying in a skill', preToolUse('Skill', { skill: 'verify-pixel-office' }, 't1'), 'opus', TIMEOUT_MS.work.opus],
    ['Opus, waiting on the user', permissionRequest('Bash', { command: 'ls' }), 'opus', TIMEOUT_MS.waitingUser],
    ['Opus, after a background delegation', preToolUse('Bash', neonBg, 't1'), 'opus', TIMEOUT_MS.backgroundDelegating],
    ['Neon', preToolUse('Bash', neonBg, 't1'), 'neon', TIMEOUT_MS.work.neon],
    ['Hydrogen', preToolUse('Bash', hydrogenBg, 't1'), 'hydrogen', TIMEOUT_MS.work.hydrogen],
    ['Grok', preToolUse('Bash', grokFg, 't1'), 'grok', TIMEOUT_MS.work.grok],
  ];

  it('uses the plan 4.4 limits', () => {
    expect(TIMEOUT_MS).toEqual({
      work: { opus: 120 * SEC, neon: 10 * MIN, hydrogen: 10 * MIN, grok: 5 * MIN, sonnet: 10 * MIN },
      opusBash: 5 * MIN,
      backgroundDelegating: 30 * SEC,
      waitingUser: 30 * MIN,
    });
  });

  it.each(cases)('%s ends as timed_out at its limit, not before', (_name, payload, key, limitMs) => {
    const o = office();
    o.feed(0, payload);
    expect(o.state(limitMs - 1, key)).not.toBe('idle');
    const after = o.creature(limitMs, key)!;
    expect(after.state).toBe('idle');
    expect(after.history.at(-1)).toMatchObject({ outcome: 'timed_out', ts: new Date(T0 + limitMs).toISOString() });
  });

  it('a background job with no completion signal times out at the delegate limit', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', neonBg, 't1'));
    o.feed(MIN, postToolUse('Bash', neonBg, 't1', bashBackgroundLaunched('bg-1')));
    expect(o.state(MIN + TIMEOUT_MS.work.neon - 1, 'neon')).toBe('working');
    expect(o.creature(MIN + TIMEOUT_MS.work.neon, 'neon')!.history.at(-1)!.outcome).toBe('timed_out');
    expect(o.m.backgroundJobs.size).toBe(0);
  });

  it('a subagent silent for its limit leaves, and the Sonnet seat records it', () => {
    const o = office();
    o.feed(0, subagentStart('agent-a1', 'Explore'));
    expect(o.state(TIMEOUT_MS.work.sonnet - 1, 'subagent:agent-a1')).toBe('working');
    expect(o.creature(TIMEOUT_MS.work.sonnet, 'subagent:agent-a1')).toBeUndefined();
    expect(o.creature(TIMEOUT_MS.work.sonnet, 'sonnet')!.history.at(-1)).toMatchObject({ summary: 'Explore', outcome: 'timed_out' });
  });

  it('replaying an old events.jsonl brings back no busy state', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', neonBg, 't1'));
    o.feed(SEC, postToolUse('Bash', neonBg, 't1', bashBackgroundLaunched('bg-1')));
    o.feed(2 * SEC, subagentStart('agent-a1', 'Explore'));
    o.feed(3 * SEC, permissionRequest('Bash', { command: 'ls' }));
    const hoursLater = o.snapshot(3 * 60 * MIN);
    expect(hoursLater.creatures.map((c) => c.state)).toEqual(['idle', 'idle', 'idle', 'idle', 'idle']);
    expect(o.m.backgroundJobs.size).toBe(0);
  });
});

describe('subagents', () => {
  it('keys each subagent by agent_id and joins its model from resolvedModel', () => {
    const o = office();
    o.feed(0, preToolUse('Agent', agentInput('Explore', 'haiku'), 't1'));
    o.feed(SEC, subagentStart('agent-a1', 'Explore'));
    expect(o.creature(SEC, 'subagent:agent-a1')).toMatchObject({ id: 'sonnet', state: 'working', subagent: { agentId: 'agent-a1', agentType: 'Explore', actualModel: null } });
    o.feed(SEC, postToolUse('Agent', agentInput('Explore', 'haiku'), 't1', agentLaunched('agent-a1', 'claude-haiku-5-5')));
    o.feed(2 * SEC, preToolUse('Agent', agentInput('code-reviewer'), 't2'));
    o.feed(3 * SEC, subagentStart('agent-b2', 'code-reviewer'));
    o.feed(3 * SEC, postToolUse('Agent', agentInput('code-reviewer'), 't2', agentLaunched('agent-b2', 'claude-opus-5-5')));
    const s = o.snapshot(4 * SEC);
    expect(s.creatures.filter((c) => c.subagent).map((c) => [c.instanceId, c.state, c.subagent!.actualModel])).toEqual([
      ['subagent:agent-a1', 'working', 'claude-haiku-5-5'],
      ['subagent:agent-b2', 'verifying', 'claude-opus-5-5'],
    ]);
    expect(s.creatures.find((c) => c.instanceId === 'model:sonnet')!.state).toBe('idle');
  });

  it('gives a tool call with agent_id to that subagent and leaves Opus alone', () => {
    const o = office();
    o.feed(0, subagentStart('agent-a1', 'Explore'));
    o.feed(SEC, preToolUse('Bash', { command: 'npx vitest run' }, 't1', melo('agent-a1')));
    expect([o.state(2 * SEC, 'subagent:agent-a1'), o.state(2 * SEC, 'opus')]).toEqual(['verifying', 'idle']);
    o.feed(3 * SEC, preToolUse('Bash', neonBg, 't2', melo('agent-a1')));
    expect([o.state(4 * SEC, 'subagent:agent-a1'), o.state(4 * SEC, 'neon'), o.state(4 * SEC, 'opus')]).toEqual(['delegating', 'working', 'idle']);
  });

  it('creates the subagent from a tool call when its SubagentStart was missed', () => {
    const o = office();
    o.feed(0, preToolUse('Read', { file_path: 'a' }, 't1', melo('agent-z9', 'Plan')));
    expect(o.creature(SEC, 'subagent:agent-z9')).toMatchObject({ state: 'working', subagent: { agentType: 'Plan' } });
  });

  it('survives Stop arriving before SubagentStop, and a second Stop after', () => {
    const o = office();
    o.feed(0, preToolUse('Agent', agentInput('Explore'), 't1'));
    o.feed(SEC, subagentStart('agent-a1', 'Explore'));
    o.feed(SEC, postToolUse('Agent', agentInput('Explore'), 't1', agentLaunched('agent-a1', 'claude-haiku-5-5')));
    o.feed(5 * SEC, stop([backgroundTask('agent-a1', 'agent')]));
    expect([o.state(6 * SEC, 'opus'), o.state(6 * SEC, 'subagent:agent-a1')]).toEqual(['idle', 'working']);
    o.feed(20 * SEC, subagentStop('agent-a1', 'Explore'));
    expect(o.creature(21 * SEC, 'subagent:agent-a1')).toBeUndefined();
    expect(o.creature(21 * SEC, 'sonnet')!.history.at(-1)).toMatchObject({ summary: 'Explore (claude-haiku-5-5)', outcome: 'done' });
    o.feed(22 * SEC, preToolUse('Read', { file_path: 'a' }, 't2'));
    o.feed(25 * SEC, stop([]));
    expect(o.snapshot(26 * SEC).creatures.map((c) => c.state)).toEqual(['idle', 'idle', 'idle', 'idle', 'idle']);
  });
});

describe('emit activity', () => {
  const activity = (offsetMs: number, fields: Partial<PixelEvent>): PixelEvent => ({
    v: 1,
    ts: new Date(T0 + offsetMs).toISOString(),
    source: 'emit',
    event: 'Activity',
    session_id: null,
    project: null,
    cwd: null,
    tool_name: null,
    tool_use_id: null,
    run_in_background: null,
    command_preview: null,
    detected_model: null,
    state: null,
    subagent: null,
    notification_type: null,
    summary: 'demo task',
    background_task_id: null,
    background_output_path: null,
    launched_agent_id: null,
    resolved_model: null,
    background_task_ids: null,
    rate_limited: null,
    is_verify: null,
    ...fields,
  });

  it('sets the state by hand, times out at the creature limit, and never fakes exhausted', () => {
    const o = office();
    applyPixelEvent(o.m, activity(0, { detected_model: 'grok', state: 'working' }));
    expect(o.creature(SEC, 'grok')).toMatchObject({ state: 'working', task: 'demo task' });
    expect(o.state(TIMEOUT_MS.work.grok, 'grok')).toBe('idle');
    applyPixelEvent(o.m, activity(TIMEOUT_MS.work.grok, { detected_model: 'grok', state: 'exhausted' }));
    expect(o.state(TIMEOUT_MS.work.grok + SEC, 'grok')).toBe('idle');
  });

  it('leaves state alone for emit notify (ai_calls_you), which M3 turns into the AI-calls-you signal', () => {
    const o = office();
    applyPixelEvent(o.m, activity(0, { event: 'Notification', detected_model: 'grok', notification_type: 'ai_calls_you', summary: 'look here' }));
    expect(o.snapshot(SEC).creatures.map((c) => [c.state, c.bubble])).toEqual(Array(5).fill(['idle', null]));
  });
});

describe('seq', () => {
  it('grows with every event, quota change and timeout', () => {
    const o = office();
    const seqs = [o.m.seq];
    o.feed(0, preToolUse('Read', { file_path: 'a' }, 't1'));
    seqs.push(o.m.seq);
    setQuotas(o.m, o.m.quotas);
    seqs.push(o.m.seq);
    expect(tickTimeouts(o.m, T0 + SEC)).toBe(false);
    expect(tickTimeouts(o.m, T0 + TIMEOUT_MS.work.opus)).toBe(true);
    seqs.push(o.m.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });
});

describe('two sessions in one office', () => {
  const inSessionB = (payload: Record<string, unknown>) => ({ ...payload, session_id: 'demo-session-0002' });

  it("keeps Opus working through another session's Stop and SessionEnd", () => {
    const o = office();
    o.feed(0, preToolUse('Bash', grokFg, 't1'));
    expect(o.state(SEC, 'opus')).toBe('delegating');
    o.feed(2 * SEC, inSessionB(stop()));
    o.feed(3 * SEC, inSessionB(sessionEnd()));
    expect([o.state(4 * SEC, 'opus'), o.state(4 * SEC, 'grok')]).toEqual(['delegating', 'working']);
    o.feed(5 * SEC, stop());
    expect(o.state(6 * SEC, 'opus')).toBe('idle');
  });

  it("keeps waiting_user through another session's Stop and SessionEnd", () => {
    const o = office();
    o.feed(0, notification('permission_prompt'));
    o.feed(SEC, inSessionB(stop()));
    o.feed(2 * SEC, inSessionB(sessionEnd()));
    expect(o.creature(3 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', bubble: '!' });
    o.feed(4 * SEC, sessionEnd());
    expect(o.state(5 * SEC, 'opus')).toBe('idle');
  });
});

describe('late events for a stopped subagent', () => {
  it('never brings it back, but a late resolvedModel names it in the Sonnet history', () => {
    const o = office();
    o.feed(0, preToolUse('Agent', agentInput('Explore'), 't1'));
    o.feed(SEC, subagentStart('agent-a1', 'Explore'));
    o.feed(2 * SEC, subagentStop('agent-a1', 'Explore'));
    expect(o.creature(3 * SEC, 'sonnet')!.history.at(-1)!.summary).toBe('Explore');
    o.feed(3 * SEC, preToolUse('Grep', { pattern: 'x' }, 't2', melo('agent-a1')));
    o.feed(3 * SEC, postToolUse('Grep', { pattern: 'x' }, 't2', {}, melo('agent-a1')));
    o.feed(3 * SEC, postToolUse('Agent', agentInput('Explore'), 't1', agentLaunched('agent-a1', 'claude-haiku-5-5')));
    expect(o.creature(4 * SEC, 'subagent:agent-a1')).toBeUndefined();
    const sonnet = o.creature(4 * SEC, 'sonnet')!;
    expect(sonnet.history).toHaveLength(1);
    expect(sonnet.history[0]).toMatchObject({ summary: 'Explore (claude-haiku-5-5)', outcome: 'done' });
    expect(o.state(4 * SEC, 'opus')).toBe('working');
  });

  it('comes back when the same agent is continued with a new SubagentStart', () => {
    const o = office();
    o.feed(0, subagentStart('agent-a1', 'Explore'));
    o.feed(SEC, subagentStop('agent-a1', 'Explore'));
    o.feed(2 * SEC, subagentStart('agent-a1', 'Explore'));
    o.feed(3 * SEC, preToolUse('Grep', { pattern: 'x' }, 't2', melo('agent-a1')));
    expect(o.state(4 * SEC, 'subagent:agent-a1')).toBe('working');
  });

  it(`remembers only the last ${STOPPED_SUBAGENTS_REMEMBERED} stopped subagents`, () => {
    const o = office();
    for (let i = 0; i <= STOPPED_SUBAGENTS_REMEMBERED; i++) {
      o.feed(i, subagentStart(`agent-${i}`, 'Explore'));
      o.feed(i, subagentStop(`agent-${i}`, 'Explore'));
    }
    o.feed(SEC, preToolUse('Grep', { pattern: 'x' }, 't1', melo('agent-1')));
    o.feed(SEC, preToolUse('Grep', { pattern: 'x' }, 't2', melo('agent-0')));
    expect([o.state(2 * SEC, 'subagent:agent-1'), o.state(2 * SEC, 'subagent:agent-0')]).toEqual([undefined, 'working']);
  });
});

describe('verify detection on the full command', () => {
  const longVerify = `cd "${DEMO_HOME}\\projects\\${'nested-folder\\'.repeat(8)}app" && npm test`;

  it('verifies when the test step falls past the 120-character preview', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', { command: longVerify }, 't1'));
    expect(o.creature(SEC, 'opus')!.commandPreview).not.toContain('npm test');
    expect(o.state(SEC, 'opus')).toBe('verifying');
  });

  it('falls back to the preview for lines written before is_verify', () => {
    const o = office();
    const old = { ...hookPayloadToPixelEvent(preToolUse('Bash', { command: 'npm test' }, 't1'), new Date(T0), DEMO_HOME)!, is_verify: null };
    applyPixelEvent(o.m, old);
    expect(o.state(SEC, 'opus')).toBe('verifying');
  });
});

describe('setController', () => {
  const inputs = {
    statusline: { updated_at: new Date(T0).toISOString(), rate_limits: { five_hour: { used_percentage: 30, resets_at: (T0 + 90 * SEC) / 1000 } } },
    agyUsage: {
      data: {
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Claude and GPT models',
                description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5, GPT-6',
                buckets: [{ id: 'c-5h', window: '5h', remaining_fraction: 0, reset_time: new Date(T0 + 90 * SEC).toISOString() }],
              },
            ],
          },
        },
      },
      fetchedAtMs: T0,
    },
    stateQuota: [],
  };

  it('starts on Claude Code', () => {
    expect(office().snapshot(0).controller).toBe('claude');
  });

  it("records the controller in the snapshot, bumps seq, and moves Opus's quota with it", () => {
    const o = office();
    setQuotas(o.m, normalizeAllQuotas(inputs, T0));
    const before = o.snapshot(SEC);
    setController(o.m, 'agy:claude-opus-5-5-high', inputs, T0);
    const agy = o.snapshot(2 * SEC);
    expect(agy.seq).toBeGreaterThan(before.seq);
    expect(agy.controller).toBe('agy:claude-opus-5-5-high');
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'exhausted', quota: { remainingPct: 0 } });
    expect(o.creature(2 * SEC, 'sonnet')).toMatchObject({ state: 'idle', quota: { remainingPct: 70 } });

    setController(o.m, 'claude', inputs, T0);
    expect(o.snapshot(3 * SEC).controller).toBe('claude');
    expect(o.creature(3 * SEC, 'opus')).toMatchObject({ state: 'idle', quota: { remainingPct: 70 } });
  });
});
