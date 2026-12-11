import { describe, expect, it } from 'vitest';
import {
  AGENT_DESCRIPTION,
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
  sessionStart,
  stop,
  subagentStart,
  subagentStop,
} from '../../fixtures/hook-payloads.ts';
import {
  AGY_CONVERSATION,
  AGY_SUB_CONVERSATION,
  AGY_SUMMARY,
  agyPostToolUse,
  agyPreInvocation,
  agyPreToolUse,
  agyStop,
  readFile,
  runCommand,
  type AgyOptions,
} from '../../fixtures/agy-hook-payloads.ts';
import { codexBash, codexPatch, codexPermission, codexPostToolUse, codexPreToolUse, codexPrompt, codexSessionEnd, codexStop, codexSubagentStart, codexSubagentStop } from '../../fixtures/codex-hook-payloads.ts';
import { hookEvent } from '../hook/record-hook.ts';
import { agyPayloadToPixelEvent, type AgyOrigin } from './agy-hook.ts';
import { parsePixelEvent, type PixelEvent } from './formats.ts';
import { hookPayloadToPixelEvent } from './model-detector.ts';
import { normalizeAllQuotas } from './quota-normalizer.ts';
import {
  SESSION_TIMEOUT_MS,
  STOPPED_SUBAGENTS_REMEMBERED,
  TIMEOUT_MS,
  applyPixelEvent,
  buildOfficeSnapshot,
  completeBackgroundJob,
  createOfficeMachine,
  drainCalls as drainCallsNow,
  dropHeldStops,
  NESTED_AGY_WINDOW_MS,
  releaseHeldStops,
  releaseStaleWait,
  STOP_GRACE_MS,
  setController,
  setQuotas,
  tickTimeouts,
} from './state-machine.ts';
import type { ControllerId, CreatureSnapshot, FindMeCall, ModelId } from './types.ts';
import type { OfficeMachine } from './state-machine.ts';

const T0 = Date.parse('2026-12-04T01:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;

const neonBg = { command: 'agy -p "review" --model gemini-4-neon-high', run_in_background: true };
const hydrogenBg = { command: 'agy -p "review" --model gemini-4-hydrogen-high', run_in_background: true };
const grokFg = { command: 'grok -p "what do people say"' };
const melo = (agent_id: string, agent_type = 'Explore') => ({ agent_id, agent_type });

/**
 * The calls raised once every held Stop is due: most tests here are about who comes and with what, not when. The wait
 * itself has its own tests (「Stop 之後等一下」), which take the calls as they stand with `drainCallsNow`.
 */
function drainCalls(m: OfficeMachine): FindMeCall[] {
  releaseHeldStops(m, Number.POSITIVE_INFINITY);
  return drainCallsNow(m);
}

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

/** The sessions still active at `offsetMs`, first seen first. */
function sessionsOf(o: ReturnType<typeof office>, offsetMs: number): string[] {
  tickTimeouts(o.m, T0 + offsetMs);
  return [...o.m.sessions.keys()];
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
  it('works through a turn, records the task at Stop and waits for the reply until SessionEnd', () => {
    const o = office();
    o.feed(0, preToolUse('Edit', { file_path: `${DEMO_HOME}\\projects\\demo-office\\a.ts` }, 't1'));
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'working', task: '修改檔案', project: 'demo-office' });
    expect(JSON.stringify(o.creature(SEC, 'opus'))).not.toContain('a.ts');
    o.feed(2 * SEC, postToolUse('Edit', {}, 't1', {}));
    expect(o.state(3 * SEC, 'opus')).toBe('working');
    o.feed(4 * SEC, stop());
    const opus = o.creature(5 * SEC, 'opus')!;
    expect(opus).toMatchObject({ state: 'waiting_user', task: '等你回覆' });
    expect(opus.history.at(-1)).toMatchObject({ summary: '修改檔案', outcome: 'done', ts: new Date(T0 + 4 * SEC).toISOString() });
    o.feed(5 * SEC, sessionEnd());
    expect(o.state(6 * SEC, 'opus')).toBe('idle');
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
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', bubble: '!', task: '等你核准' });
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
    o.feed(4 * SEC, sessionEnd());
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
        codexUsage: null,
      },
      T0,
    );

  it('overrides the shown state of both Gemini creatures, with a countdown, and lifts when quota returns', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', neonBg, 't1'));
    setQuotas(o.m, quotas(0), T0);
    const neon = o.creature(30 * SEC, 'neon')!;
    expect(neon).toMatchObject({ state: 'exhausted', activityState: 'working', countdownSec: 60 });
    expect(o.creature(30 * SEC, 'hydrogen')).toMatchObject({ state: 'exhausted', activityState: 'idle' });
    setQuotas(o.m, quotas(0.5), T0);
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
          codexUsage: null,
        },
        T0,
      );
    setQuotas(o.m, claude(100), T0);
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'exhausted', activityState: 'waiting_user', bubble: null });
    setQuotas(o.m, claude(50), T0);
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
      awaitingReply: 12 * 60 * MIN,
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
    expect(o.creature(TIMEOUT_MS.work.sonnet, 'sonnet')!.history.at(-1)).toMatchObject({ summary: '子代理完成工作', outcome: 'timed_out' });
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
    expect(o.creature(21 * SEC, 'sonnet')!.history.at(-1)).toMatchObject({ summary: AGENT_DESCRIPTION, outcome: 'done' });
    o.feed(22 * SEC, preToolUse('Read', { file_path: 'a' }, 't2'));
    o.feed(25 * SEC, stop([]));
    expect(o.snapshot(26 * SEC).creatures.map((c) => c.state)).toEqual(['waiting_user', 'idle', 'idle', 'idle', 'idle']);
  });
});

describe('emit activity', () => {
  const activity = (offsetMs: number, fields: Partial<PixelEvent>): PixelEvent => ({
    v: 2,
    ts: new Date(T0 + offsetMs).toISOString(),
    source: 'emit',
    event: 'Activity',
    session_id: null,
    project: null,
    cwd: null,
    tool_name: null,
    tool_use_id: null,
    run_in_background: null,
    detected_model: null,
    delegate_model: null,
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
    antigravity: null,
    codex: null,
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

  it('shows a phrase for its state when it has no task', () => {
    const o = office();
    applyPixelEvent(o.m, activity(0, { detected_model: 'neon', state: 'verifying', summary: null }));
    expect(o.creature(SEC, 'neon')!.task).toBe('驗證中');
    applyPixelEvent(o.m, activity(2 * SEC, { detected_model: 'neon', state: 'idle', summary: null }));
    expect(o.creature(3 * SEC, 'neon')!.history.at(-1)!.summary).toBe('驗證中');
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
    setQuotas(o.m, o.m.quotas, T0);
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

  it("keeps Opus working through another session's paused Stop and SessionEnd", () => {
    const o = office();
    o.feed(0, preToolUse('Bash', grokFg, 't1'));
    expect(o.state(SEC, 'opus')).toBe('delegating');
    o.feed(2 * SEC, inSessionB(stop([backgroundTask('bg-b')])));
    o.feed(3 * SEC, inSessionB(sessionEnd()));
    expect([o.state(4 * SEC, 'opus'), o.state(4 * SEC, 'grok')]).toEqual(['delegating', 'working']);
    o.feed(5 * SEC, stop());
    expect(o.state(6 * SEC, 'opus')).toBe('waiting_user');
    o.feed(6 * SEC, sessionEnd());
    expect(o.state(7 * SEC, 'opus')).toBe('idle');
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
  it('never brings it back, but a late Agent description names it in the Sonnet history', () => {
    const o = office();
    o.feed(0, preToolUse('Agent', agentInput('Explore'), 't1'));
    o.feed(SEC, subagentStart('agent-a1', 'Explore'));
    o.feed(2 * SEC, subagentStop('agent-a1', 'Explore'));
    expect(o.creature(3 * SEC, 'sonnet')!.history.at(-1)!.summary).toBe('子代理完成工作');
    o.feed(3 * SEC, preToolUse('Grep', { pattern: 'x' }, 't2', melo('agent-a1')));
    o.feed(3 * SEC, postToolUse('Grep', { pattern: 'x' }, 't2', {}, melo('agent-a1')));
    o.feed(3 * SEC, postToolUse('Agent', agentInput('Explore'), 't1', agentLaunched('agent-a1', 'claude-haiku-5-5')));
    expect(o.creature(4 * SEC, 'subagent:agent-a1')).toBeUndefined();
    const sonnet = o.creature(4 * SEC, 'sonnet')!;
    expect(sonnet.history).toHaveLength(1);
    expect(sonnet.history[0]).toMatchObject({ summary: AGENT_DESCRIPTION, outcome: 'done' });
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

  it('verifies on the hook\'s is_verify, however long the command', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', { command: longVerify }, 't1'));
    expect(o.state(SEC, 'opus')).toBe('verifying');
    expect(o.creature(SEC, 'opus')!.task).toBe('執行指令');
  });

  it('no longer guesses for lines written before is_verify', () => {
    const o = office();
    const old = { ...hookPayloadToPixelEvent(preToolUse('Bash', { command: 'npm test' }, 't1'), new Date(T0), DEMO_HOME)!, is_verify: null };
    applyPixelEvent(o.m, old);
    expect(o.state(SEC, 'opus')).toBe('working');
  });

  it('verifies during Skill(verify-pixel-office) from is_verify alone', () => {
    const o = office();
    o.feed(0, preToolUse('Skill', { skill: 'verify-pixel-office' }, 't1'));
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'verifying', task: '執行驗證' });
    o.feed(2 * SEC, preToolUse('Skill', { skill: 'poteto-mode' }, 't2'));
    expect(o.creature(3 * SEC, 'opus')).toMatchObject({ state: 'working', task: '執行技能' });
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
    codexUsage: null,
  };

  it('starts on Claude Code', () => {
    expect(office().snapshot(0).controller).toBe('claude');
  });

  it("records the controller in the snapshot, bumps seq, and moves Opus's quota with it", () => {
    const o = office();
    setQuotas(o.m, normalizeAllQuotas(inputs, T0), T0);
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

describe('plain text on the card (M2.6)', () => {
  /** A line as M2.5's hook wrote it: v1, a command preview, and a raw English summary. */
  const v1Line = (offsetMs: number, fields: Record<string, unknown>) =>
    parsePixelEvent(
      JSON.stringify({
        v: 1,
        ts: new Date(T0 + offsetMs).toISOString(),
        source: 'hook',
        session_id: 'demo-session-0001',
        project: 'demo-office',
        detected_model: 'opus',
        ...fields,
      }),
    );

  it('never shows the summary of an old v1 line, on the card or in 上次', () => {
    const o = office();
    const old = 'Bash: sleep 12; f="$APPDATA/claude-pixel-office/events.jsonl"';
    applyPixelEvent(o.m, v1Line(0, { event: 'PreToolUse', tool_name: 'Bash', command_preview: 'sleep 12; f="$APPDATA/x"', summary: old, is_verify: false }));
    expect(o.creature(SEC, 'opus')!.task).toBe('執行指令');
    applyPixelEvent(o.m, v1Line(2 * SEC, { event: 'Notification', notification_type: 'idle_prompt', summary: 'Notification: idle_prompt' }));
    expect(o.creature(3 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', task: '等你回覆' });
    applyPixelEvent(o.m, v1Line(4 * SEC, { event: 'Stop', summary: 'Turn finished' }));
    const text = JSON.stringify(o.snapshot(5 * SEC));
    expect(text).not.toMatch(/sleep|APPDATA|Notification|idle_prompt|Turn finished|\$ /);
    expect(o.creature(5 * SEC, 'opus')!.history.at(-1)!.summary).toBe('等你回覆');
  });

  it('never lets a v1 Agent launch name a subagent, live or after it stopped', () => {
    const o = office();
    const launch = (offsetMs: number, id: string) =>
      v1Line(offsetMs, { event: 'PostToolUse', tool_name: 'Agent', summary: 'Agent: Explore', launched_agent_id: id, resolved_model: 'claude-haiku-5-5' });
    o.feed(0, subagentStart('agent-live', 'Explore'));
    applyPixelEvent(o.m, launch(SEC, 'agent-live'));
    expect(o.creature(2 * SEC, 'subagent:agent-live')!.task).toBe('子代理開始工作');
    o.feed(3 * SEC, subagentStart('agent-done', 'Explore'));
    o.feed(4 * SEC, subagentStop('agent-done', 'Explore'));
    applyPixelEvent(o.m, launch(5 * SEC, 'agent-done'));
    expect(o.creature(6 * SEC, 'sonnet')!.history.at(-1)!.summary).toBe('子代理完成工作');
    expect(JSON.stringify(o.snapshot(6 * SEC))).not.toContain('Agent: Explore');
  });

  it('a late description never renames a stopped subagent that already has one', () => {
    const o = office();
    o.feed(0, subagentStart('agent-a1', 'Explore'));
    o.feed(SEC, subagentStop('agent-a1', 'Explore'));
    o.feed(2 * SEC, postToolUse('Agent', agentInput('Explore', undefined, '第一次的任務'), 't1', agentLaunched('agent-a1', 'claude-haiku-5-5', '第一次的任務')));
    o.feed(3 * SEC, postToolUse('Agent', agentInput('Explore', undefined, '第二次的任務'), 't2', agentLaunched('agent-a1', 'claude-haiku-5-5', '第二次的任務')));
    expect(o.creature(4 * SEC, 'sonnet')!.history.map((h) => h.summary)).toEqual(['第一次的任務']);
  });

  it('rebuilds a v1 Skill line from its fields, and a v1 subagent line says 子代理開始工作', () => {
    const o = office();
    applyPixelEvent(o.m, v1Line(0, { event: 'PreToolUse', tool_name: 'Skill', command_preview: 'verify-pixel-office', summary: 'Skill: verify-pixel-office', is_verify: true }));
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'verifying', task: '執行驗證' });
    applyPixelEvent(o.m, v1Line(0, { event: 'SubagentStart', detected_model: 'sonnet', subagent: { agent_id: 'a1', agent_type: 'Explore' }, summary: 'Subagent started: Explore' }));
    expect(o.creature(SEC, 'subagent:a1')!.task).toBe('子代理開始工作');
  });

  it('shows the description an Agent call gives on Opus, then on the subagent it launched', () => {
    const o = office();
    o.feed(0, preToolUse('Agent', agentInput('Explore', 'haiku', '搜尋 hook 用法'), 't1'));
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'delegating', task: '搜尋 hook 用法' });
    o.feed(SEC, subagentStart('agent-a1', 'Explore'));
    expect(o.creature(SEC, 'subagent:agent-a1')!.task).toBe('子代理開始工作');
    o.feed(SEC, postToolUse('Agent', agentInput('Explore', 'haiku', '搜尋 hook 用法'), 't1', agentLaunched('agent-a1', 'claude-haiku-5-5', '搜尋 hook 用法')));
    expect(o.creature(2 * SEC, 'subagent:agent-a1')!.task).toBe('搜尋 hook 用法');
    o.feed(3 * SEC, preToolUse('Read', { file_path: 'a.ts' }, 't2', melo('agent-a1')));
    expect(o.creature(4 * SEC, 'subagent:agent-a1')!.task).toBe('讀檔案');
    o.feed(5 * SEC, subagentStop('agent-a1', 'Explore'));
    expect(o.creature(6 * SEC, 'sonnet')!.history.at(-1)).toMatchObject({ summary: '搜尋 hook 用法', outcome: 'done' });
  });

  it('gives the subagent its description when the launch comes before SubagentStart', () => {
    const o = office();
    o.feed(0, postToolUse('Agent', agentInput('Explore'), 't1', agentLaunched('agent-a1', 'claude-haiku-5-5')));
    expect(o.creature(SEC, 'subagent:agent-a1')!.task).toBe(AGENT_DESCRIPTION);
    o.feed(SEC, subagentStart('agent-a1', 'Explore'));
    expect(o.creature(2 * SEC, 'subagent:agent-a1')!.task).toBe(AGENT_DESCRIPTION);
  });

  it("keeps a subagent's own tool phrase when the description comes late", () => {
    const o = office();
    o.feed(0, subagentStart('agent-a1', 'Explore'));
    o.feed(SEC, preToolUse('Grep', { pattern: 'x' }, 't2', melo('agent-a1')));
    o.feed(2 * SEC, postToolUse('Agent', agentInput('Explore'), 't1', agentLaunched('agent-a1', 'claude-haiku-5-5')));
    expect(o.creature(3 * SEC, 'subagent:agent-a1')!.task).toBe('搜尋程式碼');
    o.feed(4 * SEC, subagentStop('agent-a1', 'Explore'));
    expect(o.creature(5 * SEC, 'sonnet')!.history.at(-1)!.summary).toBe(AGENT_DESCRIPTION);
  });

  it('says 子代理開始工作 and 子代理完成工作 for a subagent with no description', () => {
    const o = office();
    o.feed(0, subagentStart('agent-a1', 'Explore'));
    o.feed(0, postToolUse('Agent', { prompt: 'p', subagent_type: 'Explore' }, 't1', { ...agentLaunched('agent-a1', 'claude-haiku-5-5'), description: undefined }));
    expect(o.creature(SEC, 'subagent:agent-a1')!.task).toBe('子代理開始工作');
    o.feed(2 * SEC, subagentStop('agent-a1', 'Explore'));
    const entry = o.creature(3 * SEC, 'sonnet')!.history.at(-1)!;
    expect(entry.summary).toBe('子代理完成工作');
    expect(entry.summary).not.toMatch(/Explore|claude-haiku/);
  });

  it('shows the delegate the description of the call that started it', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', { ...neonBg, description: 'Neon：審查 M2.6' }, 't1'));
    expect([o.creature(SEC, 'opus')!.task, o.creature(SEC, 'neon')!.task]).toEqual(['Neon：審查 M2.6', 'Neon：審查 M2.6']);
  });
});

describe('Stop 之後等一下: only a session still open after its Stop waits on the player (12/11)', () => {
  /** `payload` from session `id`. */
  const of = (id: string, payload: Record<string, unknown>) => ({ ...payload, session_id: id });
  const reasons = (o: ReturnType<typeof office>, offsetMs: number) => {
    tickTimeouts(o.m, T0 + offsetMs);
    return drainCallsNow(o.m).map((c) => [c.reason, c.ts]);
  };

  it('comes STOP_GRACE_MS after the Stop, at the Stop\'s own time; Koru waits for the reply at once', () => {
    const o = office();
    o.feed(0, preToolUse('Edit', {}, 't1'));
    o.feed(SEC, stop());
    expect(o.state(SEC, 'opus')).toBe('waiting_user');
    expect(reasons(o, SEC + STOP_GRACE_MS - 1)).toEqual([]);
    expect(reasons(o, SEC + STOP_GRACE_MS)).toEqual([['opus_stop', new Date(T0 + SEC).toISOString()]]);
    expect(reasons(o, 60 * SEC)).toEqual([]);
  });

  it('a one-shot run in the project (claude -p from a script) never comes: its Stop, its SessionEnd, one more Stop', () => {
    const o = office();
    o.feed(0, of('main', preToolUse('Bash', { command: 'node run-batch.js', run_in_background: true }, 't1')));
    o.feed(SEC, of('one-shot', sessionStart()));
    o.feed(90 * SEC, of('one-shot', stop()));
    o.feed(90 * SEC + 104, of('one-shot', sessionEnd()));
    o.feed(90 * SEC + 107, of('one-shot', stop()));
    expect(reasons(o, 120 * SEC)).toEqual([]);
    // Its late Stop neither leaves Koru waiting nor counts it among the room's sessions.
    expect(o.state(120 * SEC, 'opus')).not.toBe('waiting_user');
    expect(sessionsOf(o, 120 * SEC)).toEqual(['main']);
    // The main session's own Stop still comes.
    o.feed(150 * SEC, of('main', stop()));
    expect(reasons(o, 160 * SEC)).toEqual([['opus_stop', new Date(T0 + 150 * SEC).toISOString()]]);
  });

  it('two Stops then the SessionEnd, as a one-shot run may send them, never come either', () => {
    const o = office();
    o.feed(0, of('one-shot', stop()));
    o.feed(188, of('one-shot', stop()));
    o.feed(188, of('one-shot', sessionEnd()));
    expect(reasons(o, 30 * SEC)).toEqual([]);
  });

  it('work again within the wait: that turn was not the last, so only the next Stop comes', () => {
    const o = office();
    o.feed(0, stop());
    o.feed(SEC, preToolUse('Read', {}, 't2'));
    expect(reasons(o, 10 * SEC)).toEqual([]);
    o.feed(20 * SEC, stop());
    expect(reasons(o, 30 * SEC)).toEqual([['opus_stop', new Date(T0 + 20 * SEC).toISOString()]]);
  });

  it("a subagent's late event within the wait does not cancel it", () => {
    const o = office();
    o.feed(0, stop());
    o.feed(SEC, subagentStop('agent-late', 'Explore'));
    expect(reasons(o, 10 * SEC).map(([reason]) => reason)).toEqual(['subagent_done', 'opus_stop']);
  });

  it('a session resumed after its SessionEnd is open again: its next Stop comes, and it counts again', () => {
    const o = office();
    o.feed(0, stop());
    o.feed(100, sessionEnd());
    expect(reasons(o, 10 * SEC)).toEqual([]);
    o.feed(60 * SEC, { ...sessionStart(), source: 'resume' });
    o.feed(61 * SEC, preToolUse('Read', {}, 't3'));
    o.feed(70 * SEC, stop());
    expect(reasons(o, 80 * SEC)).toEqual([['opus_stop', new Date(T0 + 70 * SEC).toISOString()]]);
  });

  it('a line of an earlier event that lands after the Stop (hooks run on their own) does not cancel it (審查第 1 點)', () => {
    const o = office();
    o.feed(10 * SEC, stop());
    o.feed(10 * SEC - 100, postToolUse('Bash', { command: 'npm test' }, 't9', bashOutput('ok')));
    expect(reasons(o, 20 * SEC)).toEqual([['opus_stop', new Date(T0 + 10 * SEC).toISOString()]]);
  });

  it('a later event read with the Stop, past its wait, finds the call already raised (審查第 2 點)', () => {
    const o = office();
    o.feed(0, stop());
    // No tick between them: the office read both in one go.
    o.feed(5 * SEC, preToolUse('Read', {}, 't2'));
    expect(drainCallsNow(o.m).map((c) => c.reason)).toEqual(['opus_stop']);
  });

  it("a one-shot run while the project's session works leaves Koru working for that session (審查第 3 點)", () => {
    const o = office();
    o.feed(0, of('main', preToolUse('Edit', {}, 't1')));
    o.feed(SEC, of('one-shot', stop()));
    expect(o.state(SEC, 'opus')).toBe('working');
    o.feed(SEC + 130, of('one-shot', sessionEnd()));
    o.feed(SEC + 134, of('one-shot', stop()));
    expect(o.state(30 * SEC, 'opus')).toBe('working');
    expect(reasons(o, 30 * SEC)).toEqual([]);
  });

  it('another session still open after its Stop, while Koru works for the first: Koru waits for it once the call comes', () => {
    const o = office();
    o.feed(0, of('main', preToolUse('Edit', {}, 't1')));
    o.feed(SEC, of('second', stop()));
    expect(o.state(2 * SEC, 'opus')).toBe('working');
    expect(reasons(o, SEC + STOP_GRACE_MS)).toEqual([['opus_stop', new Date(T0 + SEC).toISOString()]]);
    expect(o.creature(SEC + STOP_GRACE_MS, 'opus')).toMatchObject({ state: 'waiting_user', task: '等你回覆' });
  });

  it('a newer Stop of the session that lists background work still running takes back the held one (審查第 4 點)', () => {
    const o = office();
    o.feed(0, stop());
    o.feed(SEC, stop([backgroundTask('bg-1')]));
    expect(reasons(o, 30 * SEC)).toEqual([]);
  });

  it('a late line of the one-shot run from before its SessionEnd does not open it again', () => {
    const o = office();
    o.feed(10 * SEC, of('one-shot', stop()));
    o.feed(10 * SEC + 100, of('one-shot', sessionEnd()));
    o.feed(10 * SEC - 500, of('one-shot', postToolUse('Bash', { command: 'echo hi' }, 't9', bashOutput('hi'))));
    o.feed(10 * SEC + 104, of('one-shot', stop()));
    expect(reasons(o, 30 * SEC)).toEqual([]);
  });

  it('dropHeldStops forgets a call still waiting (the startup replay)', () => {
    const o = office();
    o.feed(0, stop());
    dropHeldStops(o.m);
    expect(reasons(o, 10 * SEC)).toEqual([]);
  });
});

describe('AI 找我: who comes to find the player (D2)', () => {
  /** What each call says, without its id and time. */
  const said = (calls: FindMeCall[]) => calls.map(({ model, instanceId, tier, reason, summary }) => ({ model, instanceId, tier, reason, summary }));
  const emitLine = (offsetMs: number, fields: Partial<PixelEvent>): PixelEvent => ({
    ...parsePixelEvent(JSON.stringify({ v: 2, ts: new Date(T0 + offsetMs).toISOString(), source: 'emit', event: 'Activity' })),
    ...fields,
  });
  const v1Line = (offsetMs: number, fields: Record<string, unknown>) =>
    parsePixelEvent(JSON.stringify({ v: 1, ts: new Date(T0 + offsetMs).toISOString(), source: 'hook', session_id: 'demo-session-0001', project: 'demo-office', ...fields }));
  const opusQuota = (remainingPct: number, resetsAt = T0 + 3_600 * SEC) =>
    normalizeAllQuotas(
      {
        statusline: { updated_at: new Date(T0).toISOString(), rate_limits: { five_hour: { used_percentage: 100 - remainingPct, resets_at: resetsAt / 1000 } } },
        agyUsage: null,
        stateQuota: [],
        codexUsage: null,
      },
      T0,
    );

  describe('Tier 1', () => {
    it('Opus asking for approval comes once, even when the permission_prompt notification follows', () => {
      const o = office();
      o.feed(0, permissionRequest('Bash', { command: 'rm -rf build' }));
      o.feed(SEC, notification('permission_prompt'));
      expect(said(drainCalls(o.m))).toEqual([{ model: 'opus', instanceId: 'model:opus', tier: 1, reason: 'waiting_user', summary: '等你核准' }]);
    });

    it('waiting again after working comes again', () => {
      const o = office();
      o.feed(0, permissionRequest('Bash', { command: 'rm -rf build' }));
      o.feed(SEC, preToolUse('Bash', { command: 'rm -rf build' }, 't1'));
      o.feed(2 * SEC, notification('idle_prompt'));
      expect(drainCalls(o.m).map((c) => [c.reason, c.summary])).toEqual([
        ['waiting_user', '等你核准'],
        ['waiting_user', '等你回覆'],
      ]);
    });

    it("a subagent's permission request is Tier 1, and that subagent walks over", () => {
      const o = office();
      o.feed(0, subagentStart('agent-p1', 'Explore'));
      o.feed(SEC, { ...permissionRequest('Bash', { command: 'npm test' }), agent_id: 'agent-p1', agent_type: 'Explore' });
      expect(said(drainCalls(o.m))).toEqual([{ model: 'sonnet', instanceId: 'subagent:agent-p1', tier: 1, reason: 'waiting_user', summary: '等你核准' }]);
    });

    it('any creature set to waiting_user by hand comes, once', () => {
      const o = office();
      applyPixelEvent(o.m, emitLine(0, { detected_model: 'neon', state: 'waiting_user', summary: '要你選一個' }));
      applyPixelEvent(o.m, emitLine(SEC, { detected_model: 'neon', state: 'waiting_user', summary: '要你選一個' }));
      expect(said(drainCalls(o.m))).toEqual([{ model: 'neon', instanceId: 'model:neon', tier: 1, reason: 'waiting_user', summary: '要你選一個' }]);
    });

    it("Opus's main-session Stop comes with a fixed phrase, the project folder, and the Stop's time", () => {
      const o = office();
      o.feed(0, preToolUse('Edit', { file_path: `${DEMO_HOME}\\projects\\demo-office\\a.ts` }, 't1'));
      o.feed(4 * SEC, stop());
      const calls = drainCalls(o.m);
      expect(said(calls)).toEqual([{ model: 'opus', instanceId: 'model:opus', tier: 1, reason: 'opus_stop', summary: '這輪做完了' }]);
      expect(calls[0]).toMatchObject({ project: 'demo-office', ts: new Date(T0 + 4 * SEC).toISOString() });
    });

    it('each session that stops comes, even while Opus is busy for another session', () => {
      const o = office();
      o.feed(0, { ...preToolUse('Edit', {}, 't1'), session_id: 'session-a' });
      o.feed(SEC, stop([], 'session-b'));
      expect(drainCalls(o.m).map((c) => c.reason)).toEqual(['opus_stop']);
    });

    it("a call names the project of the event that raised it, not the creature's last one", () => {
      const o = office();
      o.feed(0, { ...preToolUse('Edit', {}, 't1'), session_id: 'session-a' });
      o.feed(SEC, { ...stop([], 'session-b'), cwd: `${DEMO_HOME}\\projects\\other-app` });
      expect(drainCalls(o.m).map((c) => c.project)).toEqual(['other-app']);
    });

    it('a Stop with background work still running is not the whole task: only the last, empty Stop comes', () => {
      const o = office();
      o.feed(0, preToolUse('Edit', {}, 't1'));
      o.feed(SEC, stop([backgroundTask('bg-1')]));
      expect(drainCalls(o.m).filter((c) => c.reason === 'opus_stop')).toEqual([]);
      o.feed(60 * SEC, stop([]));
      expect(drainCalls(o.m).map((c) => c.reason)).toContain('opus_stop');
    });

    it('SessionEnd and a timeout never come', () => {
      const o = office();
      o.feed(0, preToolUse('Edit', {}, 't1'));
      o.feed(SEC, sessionEnd());
      o.feed(2 * SEC, preToolUse('Edit', {}, 't2'));
      tickTimeouts(o.m, T0 + 2 * SEC + TIMEOUT_MS.work.opus);
      expect(drainCalls(o.m)).toEqual([]);
    });

    it("Opus's quota running out comes once, and again only after it came back", () => {
      const o = office();
      setQuotas(o.m, opusQuota(40), T0);
      setQuotas(o.m, opusQuota(0), T0 + SEC);
      setQuotas(o.m, opusQuota(0), T0 + 2 * SEC);
      expect(said(drainCalls(o.m))).toEqual([{ model: 'opus', instanceId: 'model:opus', tier: 1, reason: 'opus_exhausted', summary: '額度用完了，可以改用 agy Opus' }]);
      setQuotas(o.m, opusQuota(30, T0 + 7_200 * SEC), T0 + 3 * SEC);
      setQuotas(o.m, opusQuota(0, T0 + 7_200 * SEC), T0 + 4 * SEC);
      expect(drainCalls(o.m).map((c) => c.reason)).toEqual(['opus_exhausted']);
    });

    it('offers agy Opus only while Claude Code is the controller: under agy it just says the quota ran out (M5)', () => {
      const o = office();
      o.m.controller = 'agy:claude-opus-5-5-high';
      setQuotas(o.m, opusQuota(40), T0);
      setQuotas(o.m, opusQuota(0), T0 + SEC);
      expect(said(drainCalls(o.m))).toEqual([{ model: 'opus', instanceId: 'model:opus', tier: 1, reason: 'opus_exhausted', summary: '額度用完了' }]);
    });

    it('another creature running out of quota never comes', () => {
      const o = office();
      const neonOut = normalizeAllQuotas(
        {
          statusline: null,
          agyUsage: {
            data: {
              status: 'SUCCESS',
              command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', description: 'Gemini 4 Neon', buckets: [{ id: 'g', window: '5h', remaining_fraction: 0, reset_time: new Date(T0 + 90 * SEC).toISOString() }] }] } },
            },
            fetchedAtMs: T0,
          },
          stateQuota: [],
          codexUsage: null,
        },
        T0,
      );
      expect(neonOut.neon.status).toBe('exhausted');
      setQuotas(o.m, neonOut, T0);
      expect(drainCalls(o.m)).toEqual([]);
    });

    it('emit notify for Opus is Tier 1 and changes no state', () => {
      const o = office();
      applyPixelEvent(o.m, emitLine(0, { event: 'Notification', detected_model: 'opus', notification_type: 'ai_calls_you', summary: '看這裡' }));
      expect(said(drainCalls(o.m))).toEqual([{ model: 'opus', instanceId: 'model:opus', tier: 1, reason: 'notify', summary: '看這裡' }]);
      expect(o.state(SEC, 'opus')).toBe('idle');
    });
  });

  describe('Tier 2', () => {
    it("a foreground grok call that ends done comes with grok's task, never its command", () => {
      const o = office();
      o.feed(0, preToolUse('Bash', { ...grokFg, description: 'Grok：查社群反應' }, 't1'));
      o.feed(SEC, postToolUse('Bash', { ...grokFg, description: 'Grok：查社群反應' }, 't1', bashOutput()));
      const calls = drainCalls(o.m);
      expect(said(calls)).toEqual([{ model: 'grok', instanceId: 'model:grok', tier: 2, reason: 'delegate_done', summary: 'Grok：查社群反應' }]);
      expect(JSON.stringify(calls)).not.toContain('grok -p');
    });

    it('a rate-limited delegate call never comes', () => {
      const o = office();
      o.feed(0, preToolUse('Bash', grokFg, 't1'));
      o.feed(SEC, postToolUse('Bash', grokFg, 't1', bashOutput('', 'Error: 429 Too Many Requests')));
      expect(drainCalls(o.m).filter((c) => c.model === 'grok')).toEqual([]);
    });

    it('a timed-out foreground delegate never comes', () => {
      const o = office();
      o.feed(0, preToolUse('Bash', grokFg, 't1'));
      tickTimeouts(o.m, T0 + TIMEOUT_MS.work.grok);
      expect(drainCalls(o.m).filter((c) => c.model === 'grok')).toEqual([]);
    });

    it('each background job that ends done comes, whether a Stop or the office ends it', () => {
      const o = office();
      for (const [id, at] of [['bg-1', 0], ['bg-2', 5 * SEC]] as const) {
        o.feed(at, preToolUse('Bash', neonBg, id));
        o.feed(at + SEC, postToolUse('Bash', neonBg, id, bashBackgroundLaunched(id)));
      }
      drainCalls(o.m);
      o.feed(30 * SEC, stop([backgroundTask('bg-2')]));
      completeBackgroundJob(o.m, 'bg-2', 'done', T0 + 40 * SEC);
      const calls = drainCalls(o.m).filter((c) => c.reason === 'delegate_done');
      expect(said(calls)).toEqual([
        { model: 'neon', instanceId: 'model:neon', tier: 2, reason: 'delegate_done', summary: '執行指令' },
        { model: 'neon', instanceId: 'model:neon', tier: 2, reason: 'delegate_done', summary: '執行指令' },
      ]);
      expect(new Set(calls.map((c) => c.id)).size).toBe(2);
    });

    it('a background job that times out never comes', () => {
      const o = office();
      o.feed(0, preToolUse('Bash', hydrogenBg, 'bg-1'));
      o.feed(SEC, postToolUse('Bash', hydrogenBg, 'bg-1', bashBackgroundLaunched('bg-1')));
      tickTimeouts(o.m, T0 + SEC + TIMEOUT_MS.work.hydrogen);
      expect(drainCalls(o.m).filter((c) => c.model === 'hydrogen')).toEqual([]);
    });

    it("a subagent's SubagentStop comes with its own task, once", () => {
      const o = office();
      o.feed(0, subagentStart('agent-s1', 'Explore'));
      o.feed(SEC, postToolUse('Agent', agentInput('Explore'), 'toolu_a', agentLaunched('agent-s1', 'claude-sonnet-5')));
      o.feed(9 * SEC, subagentStop('agent-s1', 'Explore'));
      o.feed(10 * SEC, subagentStop('agent-s1', 'Explore'));
      expect(said(drainCalls(o.m))).toEqual([{ model: 'sonnet', instanceId: 'subagent:agent-s1', tier: 2, reason: 'subagent_done', summary: AGENT_DESCRIPTION }]);
    });

    it('a subagent that times out never comes', () => {
      const o = office();
      o.feed(0, subagentStart('agent-s2', 'Explore'));
      tickTimeouts(o.m, T0 + TIMEOUT_MS.work.sonnet);
      expect(drainCalls(o.m)).toEqual([]);
    });

    it.each(['neon', 'hydrogen', 'grok', 'sonnet'] as const)('emit notify for %s is Tier 2', (model) => {
      const o = office();
      applyPixelEvent(o.m, emitLine(0, { event: 'Notification', detected_model: model, notification_type: 'ai_calls_you', summary: '看這裡' }));
      expect(said(drainCalls(o.m))).toEqual([{ model, instanceId: `model:${model}`, tier: 2, reason: 'notify', summary: '看這裡' }]);
    });
  });

  describe('the wait for the reply after a whole-task Stop', () => {
    it('records the turn as done, then waits with 等你回覆 and the ! cue, with one call', () => {
      const o = office();
      o.feed(0, preToolUse('Edit', {}, 't1'));
      o.feed(SEC, stop());
      const opus = o.creature(2 * SEC, 'opus')!;
      expect(opus).toMatchObject({ state: 'waiting_user', bubble: '!', task: '等你回覆', toolName: null, startedAtEpochMs: T0 + SEC });
      expect(opus.history.at(-1)).toMatchObject({ summary: '修改檔案', outcome: 'done' });
      expect(drainCalls(o.m).map((c) => c.reason)).toEqual(['opus_stop']);
    });

    it('the later idle_prompt neither comes again nor changes the wait', () => {
      const o = office();
      o.feed(0, stop());
      const before = o.creature(SEC, 'opus');
      o.feed(61 * SEC, notification('idle_prompt'));
      expect(drainCalls(o.m).map((c) => c.reason)).toEqual(['opus_stop']);
      expect(o.creature(62 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', task: before!.task, startedAtEpochMs: before!.startedAtEpochMs });
    });

    it("lasts until that session's next tool call, and other sessions leave it be", () => {
      const o = office();
      o.feed(0, stop([], 'session-a'));
      o.feed(5 * MIN, { ...preToolUse('Read', {}, 't9'), session_id: 'session-b' });
      expect(o.state(6 * MIN, 'opus')).toBe('waiting_user');
      o.feed(7 * MIN, { ...preToolUse('Read', {}, 't2'), session_id: 'session-a' });
      expect(o.creature(7 * MIN + SEC, 'opus')).toMatchObject({ state: 'working', bubble: null });
    });

    it("ends with that session's next Stop or its SessionEnd", () => {
      const o = office();
      o.feed(0, stop());
      o.feed(MIN, stop());
      expect(o.state(MIN + SEC, 'opus')).toBe('waiting_user');
      o.feed(2 * MIN, sessionEnd());
      expect(o.state(2 * MIN + SEC, 'opus')).toBe('idle');
    });

    it('a paused Stop, with background work still running, shows no wait', () => {
      const o = office();
      o.feed(0, preToolUse('Edit', {}, 't1'));
      o.feed(SEC, stop([backgroundTask('bg-1')]));
      expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'idle', bubble: null });
    });

    it("wins over work for another session once its call comes (STOP_GRACE_MS, 12/11), as a permission wait does, and keeps an earlier wait", () => {
      const o = office();
      o.feed(0, { ...preToolUse('Edit', {}, 't1'), session_id: 'session-a' });
      o.feed(SEC, stop([], 'session-b'));
      expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'working' });
      expect(o.creature(SEC + STOP_GRACE_MS, 'opus')).toMatchObject({ state: 'waiting_user', task: '等你回覆', toolName: null });
      const p = office();
      p.feed(0, { ...permissionRequest('Bash', { command: 'ls' }), session_id: 'session-a' });
      p.feed(SEC, stop([], 'session-b'));
      expect(p.creature(SEC + STOP_GRACE_MS, 'opus')).toMatchObject({ state: 'waiting_user', task: '等你核准' });
    });

    it('lasts 12 hours at most, so a Claude Code closed without SessionEnd leaves no ! behind', () => {
      const o = office();
      o.feed(0, stop());
      expect(TIMEOUT_MS.awaitingReply).toBe(12 * 60 * MIN);
      expect(o.state(TIMEOUT_MS.awaitingReply - 1, 'opus')).toBe('waiting_user');
      expect(o.state(TIMEOUT_MS.awaitingReply, 'opus')).toBe('idle');
    });
  });

  describe('idle_prompt after a Stop', () => {
    it('is the same stop: Opus waits, but nobody comes twice', () => {
      const o = office();
      o.feed(0, preToolUse('Edit', {}, 't1'));
      o.feed(SEC, stop());
      o.feed(61 * SEC, notification('idle_prompt'));
      expect(drainCalls(o.m).map((c) => c.reason)).toEqual(['opus_stop']);
      expect(o.state(62 * SEC, 'opus')).toBe('waiting_user');
    });

    it("a subagent's event in between does not make it new", () => {
      const o = office();
      o.feed(0, stop());
      o.feed(5 * SEC, subagentStop('agent-late', 'Explore'));
      o.feed(61 * SEC, notification('idle_prompt'));
      expect(drainCalls(o.m).map((c) => c.reason)).toEqual(['opus_stop', 'subagent_done']);
    });

    it('comes again once the main agent did something in that session', () => {
      const o = office();
      o.feed(0, stop());
      o.feed(5 * SEC, preToolUse('Read', {}, 't2'));
      o.feed(61 * SEC, notification('idle_prompt'));
      expect(drainCalls(o.m).map((c) => c.reason)).toEqual(['opus_stop', 'waiting_user']);
    });

    it('in another session still comes', () => {
      const a = office();
      a.feed(0, stop([backgroundTask('bg-1')], 'session-a'));
      a.feed(61 * SEC, { ...notification('idle_prompt'), session_id: 'session-a' });
      expect(drainCalls(a.m)).toEqual([]);
      const b = office();
      b.feed(0, stop([backgroundTask('bg-1')], 'session-a'));
      b.feed(61 * SEC, { ...notification('idle_prompt'), session_id: 'session-b' });
      expect(drainCalls(b.m).map((c) => c.reason)).toEqual(['waiting_user']);
    });
  });

  describe('replayed v1 lines', () => {
    it('raise the same calls with plain summaries: no raw summary, no command', () => {
      const o = office();
      const grok = { tool_name: 'Bash', detected_model: 'grok', command_preview: 'grok -p "what"', summary: 'Bash: grok -p "what"' };
      applyPixelEvent(o.m, v1Line(0, { event: 'PreToolUse', tool_use_id: 't1', ...grok }));
      applyPixelEvent(o.m, v1Line(SEC, { event: 'PostToolUse', tool_use_id: 't1', ...grok }));
      applyPixelEvent(o.m, v1Line(2 * SEC, { event: 'Stop', summary: 'Turn finished' }));
      applyPixelEvent(o.m, v1Line(62 * SEC, { event: 'Notification', notification_type: 'idle_prompt', summary: 'Notification: idle_prompt' }));
      const calls = drainCalls(o.m);
      expect(said(calls)).toEqual([
        { model: 'grok', instanceId: 'model:grok', tier: 2, reason: 'delegate_done', summary: '執行指令' },
        { model: 'opus', instanceId: 'model:opus', tier: 1, reason: 'opus_stop', summary: '這輪做完了' },
      ]);
      expect(JSON.stringify(calls)).not.toMatch(/grok -p|Turn finished|Bash:/);
    });
  });

  describe('ids and draining', () => {
    const feedAll = (o: ReturnType<typeof office>) => {
      o.feed(0, permissionRequest('Bash', { command: 'npm test' }));
      o.feed(SEC, preToolUse('Bash', grokFg, 't1'));
      o.feed(2 * SEC, postToolUse('Bash', grokFg, 't1', bashOutput()));
      o.feed(3 * SEC, stop());
      o.feed(4 * SEC, subagentStart('agent-i1', 'Explore'));
      o.feed(5 * SEC, subagentStop('agent-i1', 'Explore'));
    };

    it('the same events give the same ids, and different calls different ids', () => {
      const [a, b] = [office(), office()];
      feedAll(a);
      feedAll(b);
      const ids = drainCalls(a.m).map((c) => c.id);
      expect(ids).toEqual(drainCalls(b.m).map((c) => c.id));
      expect(ids).toHaveLength(4);
      expect(new Set(ids).size).toBe(4);
    });

    it('drainCalls hands over each call once', () => {
      const o = office();
      o.feed(0, stop());
      expect(drainCalls(o.m)).toHaveLength(1);
      expect(drainCalls(o.m)).toEqual([]);
    });
  });
});

describe('the tool on the desk monitor (M4 D2)', () => {
  it('takes the tool at PreToolUse, keeps it through PostToolUse, changes with the next tool and clears at idle', () => {
    const o = office();
    expect(o.creature(0, 'opus')!.toolName).toBeNull();
    o.feed(0, preToolUse('Edit', { file_path: 'a.ts' }, 't1'));
    expect(o.creature(SEC, 'opus')!.toolName).toBe('Edit');
    o.feed(2 * SEC, postToolUse('Edit', {}, 't1', {}));
    expect(o.creature(3 * SEC, 'opus')).toMatchObject({ state: 'working', toolName: 'Edit' });
    o.feed(4 * SEC, preToolUse('Read', { file_path: 'a.ts' }, 't2'));
    expect(o.creature(5 * SEC, 'opus')!.toolName).toBe('Read');
    o.feed(6 * SEC, stop());
    expect(o.creature(7 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', toolName: null });
    o.feed(7 * SEC, sessionEnd());
    expect(o.creature(8 * SEC, 'opus')).toMatchObject({ state: 'idle', toolName: null });
  });

  it('keeps the last tool through an event that names none, and clears it when the work times out', () => {
    const o = office();
    o.feed(0, preToolUse('Bash', { command: 'npm run build' }, 't1'));
    o.feed(SEC, notification('permission_prompt'));
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', toolName: 'Bash' });
    expect(o.creature(TIMEOUT_MS.waitingUser + 2 * SEC, 'opus')).toMatchObject({ state: 'idle', toolName: null });
  });

  it("gives the delegating caller its Bash call, never the delegate, which has no tool of its own", () => {
    const o = office();
    o.feed(0, preToolUse('Bash', grokFg, 't1'));
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'delegating', toolName: 'Bash' });
    expect(o.creature(SEC, 'grok')).toMatchObject({ state: 'working', toolName: null });
    o.feed(2 * SEC, preToolUse('Bash', hydrogenBg, 't2'));
    o.feed(3 * SEC, postToolUse('Bash', hydrogenBg, 't2', bashBackgroundLaunched('bg-1')));
    expect(o.creature(4 * SEC, 'hydrogen')).toMatchObject({ state: 'working', toolName: null });
  });

  it("gives Opus the Agent call and a launched subagent only its own tools", () => {
    const o = office();
    o.feed(0, preToolUse('Agent', agentInput('code-reviewer'), 't1'));
    o.feed(SEC, subagentStart('agent-r1', 'code-reviewer'));
    o.feed(SEC, postToolUse('Agent', agentInput('code-reviewer'), 't1', agentLaunched('agent-r1', 'claude-sonnet-5')));
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'working', toolName: 'Agent' });
    expect(o.creature(2 * SEC, 'subagent:agent-r1')).toMatchObject({ state: 'verifying', toolName: null });
    o.feed(3 * SEC, preToolUse('Bash', { command: 'npx vitest run' }, 't2', melo('agent-r1', 'code-reviewer')));
    expect(o.creature(4 * SEC, 'subagent:agent-r1')).toMatchObject({ state: 'verifying', toolName: 'Bash' });
    expect(o.creature(4 * SEC, 'opus')!.toolName).toBe('Agent');
  });

  it('keeps the tool when emit activity changes the state by hand, and clears it when emit sets idle', () => {
    const o = office();
    /** An `emit activity` line for Opus, as scripts/emit.ts writes it: no tool. */
    const emitted = (offsetMs: number, state: 'waiting_user' | 'idle') =>
      applyPixelEvent(o.m, parsePixelEvent(JSON.stringify({ v: 2, ts: new Date(T0 + offsetMs).toISOString(), source: 'emit', event: 'Activity', session_id: null, project: null, cwd: null, tool_name: null, tool_use_id: null, run_in_background: null, detected_model: 'opus', state, subagent: null, notification_type: null, summary: '等你' })));
    o.feed(0, preToolUse('Grep', { pattern: 'x' }, 't1'));
    emitted(SEC, 'waiting_user');
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', toolName: 'Grep' });
    emitted(3 * SEC, 'idle');
    expect(o.creature(4 * SEC, 'opus')).toMatchObject({ state: 'idle', toolName: null });
  });
});

describe('sessions (M4 D7): what a room\'s tab counts', () => {
  /** `payload` as sent by session `session` working in the folder `folder` under the demo home. */
  const from = (session: string, folder: string, payload: Record<string, unknown>) => ({ ...payload, session_id: session, cwd: `${DEMO_HOME}\\projects\\${folder}` });
  const edit = (id: string) => preToolUse('Edit', { file_path: 'a.ts' }, id);

  it('has none before any event', () => {
    expect(sessionsOf(office(), 0)).toEqual([]);
  });

  it('counts each session once however many events it sends, in the order first seen', () => {
    const o = office();
    o.feed(0, from('s-1', 'beta', edit('t1')));
    o.feed(SEC, from('s-2', 'beta', edit('t2')));
    o.feed(2 * SEC, from('s-1', 'beta', edit('t3')));
    expect(sessionsOf(o, 3 * SEC)).toEqual(['s-1', 's-2']);
  });

  it("counts a subagent's events for its session, and a session with no folder too", () => {
    const o = office();
    o.feed(0, from('s-1', 'beta', subagentStart('agent-p1', 'Explore')));
    o.feed(SEC, { ...edit('t1'), session_id: 's-2', cwd: undefined });
    expect(sessionsOf(o, 2 * SEC)).toEqual(['s-1', 's-2']);
  });

  it('drops a session at its SessionEnd, keeping the others', () => {
    const o = office();
    o.feed(0, from('s-alpha', 'alpha', edit('t1')));
    o.feed(SEC, from('s-beta', 'alpha', edit('t2')));
    o.feed(2 * SEC, from('s-beta', 'alpha', sessionEnd()));
    expect(sessionsOf(o, 3 * SEC)).toEqual(['s-alpha']);
    o.feed(4 * SEC, from('s-alpha', 'alpha', sessionEnd()));
    expect(sessionsOf(o, 5 * SEC)).toEqual([]);
  });

  it('drops a session 30 minutes after its last event, counted from the event, and a newer event keeps it', () => {
    expect(SESSION_TIMEOUT_MS).toBe(30 * MIN);
    const o = office();
    o.feed(0, from('s-1', 'beta', edit('t1')));
    o.feed(10 * MIN, from('s-2', 'beta', edit('t2')));
    o.feed(20 * MIN, from('s-2', 'beta', postToolUse('Edit', {}, 't2', {})));
    expect(sessionsOf(o, 30 * MIN - 1)).toEqual(['s-1', 's-2']);
    expect(sessionsOf(o, 30 * MIN)).toEqual(['s-2']);
    expect(sessionsOf(o, 50 * MIN)).toEqual([]);
  });

  it('ends sessions a replay left behind on the first tick, as it ends their work', () => {
    const o = office();
    o.feed(0, from('s-old', 'beta', edit('t1')));
    expect(tickTimeouts(o.m, T0 + 2 * 60 * MIN)).toBe(true);
    expect([...o.m.sessions.keys()]).toEqual([]);
  });

  it('carries no path or cwd in the snapshot, only folder names', () => {
    const o = office();
    o.feed(0, from('s-beta', 'beta', edit('t1')));
    o.feed(SEC, from('s-beta', 'beta', subagentStart('agent-p2', 'Explore')));
    const text = JSON.stringify(o.snapshot(2 * SEC));
    for (const leak of ['Users', 'demo\\\\', 'projects\\\\', '"cwd"']) expect(text).not.toContain(leak);
    expect(o.creature(2 * SEC, 'subagent:agent-p2')!.project).toBe('beta');
  });
});

describe("agy's own hook (plan G3)", () => {
  /** Who comes, without the call's id and time. */
  const said = (calls: FindMeCall[]) => calls.map(({ model, tier, reason, summary }) => ({ model, tier, reason, summary }));
  const AGY_OPUS = 'agy:claude-opus-5-5-high';
  /** Who started the agy whose hook wrote the line: the user, Claude Code's `agy -p`, or the office's model switch. */
  const OWN: AgyOrigin = { fromClaude: false, controller: false };
  const CLAUDE: AgyOrigin = { fromClaude: true, controller: false };
  const CONTROLLER: AgyOrigin = { fromClaude: false, controller: true };
  const OTHER_AGY = { conversationId: AGY_SUB_CONVERSATION, rootConversationId: AGY_SUB_CONVERSATION };
  /**
   * An office whose `feedAgy` runs agy payloads through the hook's converter, started by the user unless `origin` says
   * otherwise. A payload the hook writes no line for never reaches the office.
   */
  function agyOffice({ controller = 'claude' }: { controller?: ControllerId } = {}) {
    const o = office();
    o.m.controller = controller;
    const lineOf = (offsetMs: number, payload: Record<string, unknown>, origin = OWN) => agyPayloadToPixelEvent(payload, new Date(T0 + offsetMs), DEMO_HOME, origin);
    const feedAgy = (offsetMs: number, payload: Record<string, unknown>, origin = OWN) => {
      const e = lineOf(offsetMs, payload, origin);
      if (e) applyPixelEvent(o.m, e);
    };
    /** One whole agy turn: think, run a test, stop. */
    const turn = (origin: AgyOrigin, stopFields: Parameters<typeof agyStop>[0] = {}, opts?: AgyOptions) => {
      feedAgy(SEC, agyPreInvocation(0, 1, opts), origin);
      feedAgy(2 * SEC, agyPreToolUse(runCommand('call-run-1'), 2, opts), origin);
      feedAgy(3 * SEC, agyPostToolUse(runCommand('call-run-1'), '', 2, opts), origin);
      feedAgy(4 * SEC, agyStop(stopFields, opts), origin);
    };
    return { ...o, lineOf, feedAgy, turn };
  }
  const neonFg = { command: 'agy -p "review" --model gemini-4-neon-low', description: 'Neon：審查計畫' };

  describe('started by Claude (CLAUDECODE=1): Claude owns the work, agy only shows its step', () => {
    it("shows agy's step on the card and monitor while Claude's agy -p runs; agy's Stop ends nothing, Claude's PostToolUse does", () => {
      const o = agyOffice();
      o.feed(0, preToolUse('Bash', neonFg, 'toolu_n1'));
      o.feedAgy(SEC, agyPreInvocation(0), CLAUDE);
      expect(o.creature(SEC, 'neon')).toMatchObject({ state: 'working', task: '思考中' });
      o.feedAgy(2 * SEC, agyPreToolUse(runCommand('call-run-1')), CLAUDE);
      expect(o.creature(2 * SEC, 'neon')).toMatchObject({ state: 'working', task: AGY_SUMMARY, toolName: 'run_command' });
      // The refinement never starts verifying or restarts the work's clock.
      expect(o.creature(2 * SEC, 'neon')!.startedAtEpochMs).toBe(T0);
      o.feedAgy(3 * SEC, agyPostToolUse(runCommand('call-run-1')), CLAUDE);
      o.feedAgy(4 * SEC, agyStop(), CLAUDE);
      expect(o.creature(4 * SEC, 'neon')).toMatchObject({ state: 'working', task: AGY_SUMMARY });
      expect(o.state(4 * SEC, 'opus')).toBe('delegating');
      expect(drainCalls(o.m)).toEqual([]);

      o.feed(5 * SEC, postToolUse('Bash', neonFg, 'toolu_n1', bashOutput('looks fine')));
      expect(o.creature(5 * SEC, 'neon')).toMatchObject({ state: 'idle', task: null, history: [{ summary: 'Neon：審查計畫', outcome: 'done' }] });
      expect(said(drainCalls(o.m))).toEqual([{ model: 'neon', tier: 2, reason: 'delegate_done', summary: 'Neon：審查計畫' }]);
    });

    it("leaves an idle creature alone, and a model with no creature changes nothing", () => {
      const o = agyOffice();
      o.turn(CLAUDE);
      o.feedAgy(5 * SEC, agyPreToolUse(readFile('c1'), 2, { model: 'claude-opus-5-5-high' }), CLAUDE);
      expect(o.snapshot(6 * SEC).creatures.map((c) => c.state)).toEqual(['idle', 'idle', 'idle', 'idle', 'idle']);
      expect(drainCalls(o.m)).toEqual([]);
    });

    it("refines Hydrogen's step for a Hydrogen model", () => {
      const o = agyOffice();
      o.feed(0, preToolUse('Bash', { command: 'agy -p "x" --model gemini-4-hydrogen-high' }, 'toolu_h1'));
      o.feedAgy(SEC, agyPreToolUse(readFile('c1'), 2, { model: 'gemini-4-hydrogen-high' }), CLAUDE);
      expect(o.creature(SEC, 'hydrogen')).toMatchObject({ state: 'working', task: '讀檔案', toolName: 'read_file' });
      expect(o.state(SEC, 'neon')).toBe('idle');
    });

    it("keeps a background agy -p's Neon working past agy's Stop until its job ends", () => {
      const o = agyOffice();
      o.feed(0, preToolUse('Bash', neonBg, 'toolu_b1'));
      o.feed(SEC, postToolUse('Bash', neonBg, 'toolu_b1', bashBackgroundLaunched('bg-n1')));
      o.feedAgy(2 * SEC, agyPreToolUse(readFile('c1')), CLAUDE);
      o.feedAgy(3 * SEC, agyStop(), CLAUDE);
      expect(o.creature(3 * SEC, 'neon')).toMatchObject({ state: 'working', task: '讀檔案' });
      o.feed(4 * SEC, stop([]));
      expect(o.state(4 * SEC, 'neon')).toBe('idle');
    });

    it("adds no session of its own: Claude's session already lists the project", () => {
      const o = agyOffice();
      o.feed(0, preToolUse('Bash', neonFg, 'toolu_n1'));
      o.turn(CLAUDE);
      expect(sessionsOf(o, 5 * SEC)).toHaveLength(1);
    });
  });

  describe('started by the user beside Claude Code: the Gemini creature works and finishes like a delegate', () => {
    it('Neon thinks, verifies, works, and comes over at Stop with Tier 2', () => {
      const o = agyOffice();
      o.feedAgy(SEC, agyPreInvocation(0));
      expect(o.creature(SEC, 'neon')).toMatchObject({ state: 'working', task: '思考中', toolName: null });
      o.feedAgy(2 * SEC, agyPreToolUse(runCommand('call-run-1')));
      expect(o.creature(2 * SEC, 'neon')).toMatchObject({ state: 'verifying', task: AGY_SUMMARY, toolName: 'run_command' });
      o.feedAgy(4 * SEC, agyStop());
      expect(o.creature(4 * SEC, 'neon')).toMatchObject({ state: 'idle', history: [{ summary: AGY_SUMMARY, outcome: 'done' }] });
      expect(o.state(4 * SEC, 'opus')).toBe('idle');
      expect(said(drainCalls(o.m))).toEqual([{ model: 'neon', tier: 2, reason: 'delegate_done', summary: AGY_SUMMARY }]);
    });

    it('a Hydrogen model is Hydrogen; any other model is Neon', () => {
      const hydrogen = agyOffice();
      hydrogen.turn(OWN, {}, { model: 'gemini-4-hydrogen-high' });
      expect(hydrogen.creature(5 * SEC, 'hydrogen')!.history).toHaveLength(1);
      const claudeInAgy = agyOffice();
      claudeInAgy.feedAgy(SEC, agyPreToolUse(readFile('c1'), 2, { model: 'claude-opus-5-5-high' }));
      expect(claudeInAgy.state(SEC, 'neon')).toBe('working');
    });

    it('a canceled or failed run ends as 中斷 and brings nobody over; a rate-limited one as 額度不足', () => {
      for (const [fields, outcome] of [
        [{ terminationReason: 'USER_CANCELED' }, 'interrupted'],
        [{ terminationReason: 'ERROR', error: 'something broke' }, 'interrupted'],
        [{ terminationReason: 'ERROR', error: '429 Too Many Requests' }, 'rate_limited'],
      ] as const) {
        const o = agyOffice();
        o.turn(OWN, fields);
        expect(o.creature(5 * SEC, 'neon'), outcome).toMatchObject({ state: 'idle', history: [{ outcome }] });
        expect(drainCalls(o.m)).toEqual([]);
      }
    });

    it('a Stop that is not fully idle, or continues, ends nothing', () => {
      const o = agyOffice();
      o.feedAgy(SEC, agyPreToolUse(readFile('c1')));
      o.feedAgy(2 * SEC, agyStop({ fullyIdle: false }));
      o.feedAgy(3 * SEC, agyStop({ continuationActive: true }));
      expect(o.state(3 * SEC, 'neon')).toBe('working');
    });

    it("a subagent's events land on the same creature, and no subagent creature appears", () => {
      const o = agyOffice();
      o.feedAgy(SEC, agyPreToolUse(readFile('c1')));
      o.feedAgy(2 * SEC, agyPreToolUse(runCommand('c2', 'ls'), 3, { conversationId: AGY_SUB_CONVERSATION, rootConversationId: AGY_CONVERSATION }));
      expect(o.creature(2 * SEC, 'neon')).toMatchObject({ state: 'working', task: AGY_SUMMARY });
      expect(o.snapshot(2 * SEC).creatures).toHaveLength(5);
    });

    it("lists the project as a session, and times out at Neon's work limit with no Stop", () => {
      const o = agyOffice();
      o.feedAgy(0, agyPreToolUse(readFile('c1')));
      expect(sessionsOf(o, SEC)).toHaveLength(1);
      expect(o.state(TIMEOUT_MS.work.neon - 1, 'neon')).toBe('working');
      expect(o.creature(TIMEOUT_MS.work.neon, 'neon')).toMatchObject({ state: 'idle', history: [{ outcome: 'timed_out' }] });
    });

    it("Claude's agy -p and the user's own agy interleave: the user's agy neither takes Neon over nor ends Claude's call", () => {
      const o = agyOffice();
      o.feed(0, preToolUse('Bash', neonFg, 'toolu_n1'));
      o.feedAgy(SEC, agyPreInvocation(0, 1, OTHER_AGY));
      o.feedAgy(2 * SEC, agyPreToolUse(runCommand('call-run-1'), 2, OTHER_AGY));
      expect(o.creature(2 * SEC, 'neon')).toMatchObject({ state: 'working', task: 'Neon：審查計畫' });
      o.feedAgy(3 * SEC, agyStop({}, OTHER_AGY));
      expect(o.creature(3 * SEC, 'neon')).toMatchObject({ state: 'working', task: 'Neon：審查計畫', history: [] });
      expect(drainCalls(o.m)).toEqual([]);
      o.feed(4 * SEC, postToolUse('Bash', neonFg, 'toolu_n1', bashOutput('ok')));
      expect(o.creature(4 * SEC, 'neon')).toMatchObject({ state: 'idle', history: [{ summary: 'Neon：審查計畫', outcome: 'done' }] });
      expect(said(drainCalls(o.m))).toEqual([{ model: 'neon', tier: 2, reason: 'delegate_done', summary: 'Neon：審查計畫' }]);
    });

    it('two of the user\'s own agy conversations: the second waits its turn, and only the first one\'s Stop ends the work', () => {
      const o = agyOffice();
      o.feedAgy(SEC, agyPreToolUse(readFile('c1')));
      o.feedAgy(2 * SEC, agyPreToolUse(runCommand('c2'), 2, OTHER_AGY));
      expect(o.creature(2 * SEC, 'neon')).toMatchObject({ state: 'working', task: '讀檔案' });
      o.feedAgy(3 * SEC, agyStop({}, OTHER_AGY));
      expect(o.creature(3 * SEC, 'neon')).toMatchObject({ state: 'working', task: '讀檔案', history: [] });
      o.feedAgy(4 * SEC, agyStop());
      expect(o.creature(4 * SEC, 'neon')).toMatchObject({ state: 'idle', history: [{ summary: '讀檔案', outcome: 'done' }] });
      expect(said(drainCalls(o.m))).toEqual([{ model: 'neon', tier: 2, reason: 'delegate_done', summary: '讀檔案' }]);
      // Neon is free again: the other conversation's next step takes it.
      o.feedAgy(5 * SEC, agyPreToolUse(readFile('c3'), 2, OTHER_AGY));
      expect(o.creature(5 * SEC, 'neon')).toMatchObject({ state: 'working', task: '讀檔案' });
    });

    it('a finished run leaves the HUD at its Stop, and its next event brings it back', () => {
      const o = agyOffice();
      o.turn(OWN);
      expect(sessionsOf(o, 5 * SEC)).toEqual([]);
      o.feedAgy(6 * SEC, agyPreInvocation(0));
      expect(sessionsOf(o, 6 * SEC)).toHaveLength(1);
    });
  });

  describe('the controller (PIXEL_OFFICE_AGY_ROLE=controller): the controller seat works, and its Stop is the main agent turn end', () => {
    it('Koru works, then waits for the reply and comes over with Tier 1; Neon stays idle', () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.feedAgy(SEC, agyPreInvocation(0), CONTROLLER);
      expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'working', task: '思考中' });
      o.feedAgy(2 * SEC, agyPreToolUse(runCommand('call-run-1')), CONTROLLER);
      expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'verifying', task: AGY_SUMMARY, toolName: 'run_command' });
      o.feedAgy(4 * SEC, agyStop(), CONTROLLER);
      expect(o.creature(4 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', bubble: '!', task: '等你回覆', history: [{ summary: AGY_SUMMARY, outcome: 'done' }] });
      expect(o.state(4 * SEC, 'neon')).toBe('idle');
      expect(said(drainCalls(o.m))).toEqual([{ model: 'opus', tier: 1, reason: 'opus_stop', summary: '這輪做完了' }]);
      // The seat now waits on that conversation, so it stays listed (only the user's own agy leaves at its Stop).
      expect(sessionsOf(o, 4 * SEC)).toHaveLength(1);
      o.feedAgy(5 * SEC, agyPreInvocation(0), CONTROLLER);
      expect(o.creature(5 * SEC, 'opus')).toMatchObject({ state: 'working', task: '思考中' });
      expect(sessionsOf(o, 5 * SEC)).toHaveLength(1);
    });

    it("who owns a line is the line's own marker, not the office's controller at apply time", () => {
      const underClaude = agyOffice();
      underClaude.turn(CONTROLLER);
      expect(underClaude.creature(5 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', history: [{ summary: AGY_SUMMARY }] });
      expect(underClaude.creature(5 * SEC, 'neon')!.history).toEqual([]);
      const underAgy = agyOffice({ controller: AGY_OPUS });
      underAgy.turn(OWN);
      expect(underAgy.creature(5 * SEC, 'neon')).toMatchObject({ state: 'idle', history: [{ summary: AGY_SUMMARY }] });
      expect(underAgy.state(5 * SEC, 'opus')).toBe('idle');
    });

    it('the marker wins over CLAUDECODE: an office started inside Claude Code passes it to the agy it launches', () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.feedAgy(SEC, agyPreToolUse(readFile('c1')), { fromClaude: true, controller: true });
      expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'working', task: '讀檔案' });
      expect(sessionsOf(o, SEC)).toHaveLength(1);
    });

    it("takes the seat from the Claude turn that was waiting before the switch, and Claude's work takes it back", () => {
      const o = agyOffice();
      o.feed(0, preToolUse('Edit', { file_path: 'a.ts' }, 't1'));
      o.feed(SEC, stop());
      expect(o.state(SEC, 'opus')).toBe('waiting_user');
      o.feedAgy(2 * SEC, agyPreToolUse(readFile('c1')), CONTROLLER);
      expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'working', task: '讀檔案', bubble: null });
      o.feedAgy(3 * SEC, agyStop(), CONTROLLER);
      expect(o.state(3 * SEC, 'opus')).toBe('waiting_user');
      o.feed(4 * SEC, { ...preToolUse('Read', { file_path: 'b.ts' }, 't2'), session_id: 'demo-session-0002' });
      expect(o.creature(4 * SEC, 'opus')).toMatchObject({ state: 'working', task: '讀檔案', bubble: null });
    });

    it('an agy wait holds against nothing: agy has no SessionEnd, so a new controller conversation takes the seat', () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.turn(CONTROLLER);
      expect(o.state(5 * SEC, 'opus')).toBe('waiting_user');
      o.feedAgy(6 * SEC, agyPreToolUse(readFile('c1'), 2, OTHER_AGY), CONTROLLER);
      expect(o.creature(6 * SEC, 'opus')).toMatchObject({ state: 'working', task: '讀檔案', bubble: null });
    });

    it('after a switch to another agy model, its new conversation works on Koru, turn after turn, not held by the old wait', () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.turn(CONTROLLER);
      setController(o.m, 'agy:gemini-4-neon-high', { statusline: null, agyUsage: null, stateQuota: null, codexUsage: null }, T0 + 5 * SEC);
      expect(o.state(5 * SEC, 'opus')).toBe('waiting_user');
      o.feedAgy(6 * SEC, agyPreInvocation(0, 1, OTHER_AGY), CONTROLLER);
      expect(o.creature(6 * SEC, 'opus')).toMatchObject({ state: 'working', task: '思考中' });
      o.feedAgy(7 * SEC, agyStop({}, OTHER_AGY), CONTROLLER);
      o.feedAgy(8 * SEC, agyPreInvocation(0, 1, OTHER_AGY), CONTROLLER);
      expect(o.state(8 * SEC, 'opus')).toBe('working');
    });

    it("an agy -p the controller runs itself is the user's own agy on Neon: its Stop never ends the controller's turn", () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.feedAgy(SEC, agyPreInvocation(0), CONTROLLER);
      o.feedAgy(2 * SEC, agyPreToolUse(runCommand('call-run-1')), CONTROLLER);
      o.feedAgy(3 * SEC, agyPreInvocation(0, 1, OTHER_AGY), CONTROLLER);
      o.feedAgy(4 * SEC, agyPreToolUse(readFile('c1'), 2, OTHER_AGY), CONTROLLER);
      expect(o.creature(4 * SEC, 'opus')).toMatchObject({ state: 'verifying', task: AGY_SUMMARY });
      expect(o.creature(4 * SEC, 'neon')).toMatchObject({ state: 'working', task: '讀檔案' });
      o.feedAgy(5 * SEC, agyStop({}, OTHER_AGY), CONTROLLER);
      expect(o.creature(5 * SEC, 'opus')).toMatchObject({ state: 'verifying', task: AGY_SUMMARY });
      expect(o.creature(5 * SEC, 'neon')).toMatchObject({ state: 'idle', history: [{ summary: '讀檔案', outcome: 'done' }] });
      expect(said(drainCalls(o.m))).toEqual([{ model: 'neon', tier: 2, reason: 'delegate_done', summary: '讀檔案' }]);
      o.feedAgy(6 * SEC, agyPostToolUse(runCommand('call-run-1')), CONTROLLER);
      o.feedAgy(7 * SEC, agyStop(), CONTROLLER);
      expect(o.state(7 * SEC, 'opus')).toBe('waiting_user');
      expect(said(drainCalls(o.m))).toEqual([{ model: 'opus', tier: 1, reason: 'opus_stop', summary: '這輪做完了' }]);
      // Still the controller's own run after the controller's turn ended: a late event of it stays on Neon.
      o.feedAgy(8 * SEC, agyPreInvocation(0, 1, OTHER_AGY), CONTROLLER);
      expect(o.state(8 * SEC, 'opus')).toBe('waiting_user');
      expect(o.state(8 * SEC, 'neon')).toBe('working');
    });

    it('a controller conversation silent for a minute no longer makes a new one nested: the new one takes the seat', () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.feedAgy(SEC, agyPreToolUse(runCommand('call-run-1')), CONTROLLER);
      const later = SEC + NESTED_AGY_WINDOW_MS;
      o.feedAgy(later, agyPreInvocation(0, 1, OTHER_AGY), CONTROLLER);
      expect(o.creature(later, 'opus')).toMatchObject({ state: 'working', task: '思考中' });
      expect(o.state(later, 'neon')).toBe('idle');
    });

    it('a canceled turn waits for the reply but brings nobody over', () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.turn(CONTROLLER, { terminationReason: 'USER_CANCELED' });
      expect(o.creature(5 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', history: [{ outcome: 'interrupted' }] });
      expect(drainCalls(o.m)).toEqual([]);
    });

    it("agy started by Claude still only refines Claude's delegate", () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.turn(CLAUDE);
      expect(o.snapshot(5 * SEC).creatures.map((c) => c.state)).toEqual(['idle', 'idle', 'idle', 'idle', 'idle']);
    });
  });

  describe("a wait from the tool that is no longer in control is released (agy has no SessionEnd)", () => {
    const inputs = { statusline: null, agyUsage: null, stateQuota: null, codexUsage: null };

    it("switching back to Claude Code frees Koru from agy's wait, and Claude's new session works on it", () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.feedAgy(SEC, agyPreInvocation(0), CONTROLLER);
      o.feedAgy(2 * SEC, agyStop(), CONTROLLER);
      expect(o.state(2 * SEC, 'opus')).toBe('waiting_user');
      drainCalls(o.m);
      setController(o.m, 'claude', inputs, T0 + 3 * SEC);
      expect(o.creature(3 * SEC, 'opus')).toMatchObject({ state: 'idle', bubble: null, history: [{ summary: '思考中', outcome: 'done' }] });
      expect(drainCalls(o.m)).toEqual([]);
      o.feed(4 * SEC, { ...preToolUse('Edit', { file_path: 'a.ts' }, 't1'), session_id: 'demo-session-0002' });
      expect(o.creature(4 * SEC, 'opus')).toMatchObject({ state: 'working', task: '修改檔案' });
      o.feed(5 * SEC, { ...stop(), session_id: 'demo-session-0002' });
      expect(o.state(6 * 60 * MIN, 'opus')).toBe('waiting_user');
      expect(o.creature(6 * 60 * MIN, 'opus')!.task).toBe('等你回覆');
    });

    it('six hours after the switch, with no event since, Koru is not still waiting on agy', () => {
      const o = agyOffice({ controller: AGY_OPUS });
      o.turn(CONTROLLER);
      setController(o.m, 'claude', inputs, T0 + 5 * SEC);
      expect(o.state(6 * 60 * MIN, 'opus')).toBe('idle');
    });

    it("switching to agy leaves a Claude turn's wait to Claude's own reply or SessionEnd; agy's work takes the seat from it", () => {
      const o = agyOffice();
      o.feed(0, stop());
      setController(o.m, AGY_OPUS, inputs, T0 + SEC);
      expect(o.state(SEC, 'opus')).toBe('waiting_user');
      o.feedAgy(2 * SEC, agyPreInvocation(0), CONTROLLER);
      expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'working', task: '思考中' });
    });

    it('a replay under the saved controller ends where the running office did: Claude in control drops the agy wait', () => {
      const writer = agyOffice();
      const lines = [writer.lineOf(SEC, agyPreInvocation(0), CONTROLLER)!, writer.lineOf(2 * SEC, agyStop(), CONTROLLER)!];
      const replayed = createOfficeMachine();
      for (const line of lines) applyPixelEvent(replayed, parsePixelEvent(JSON.stringify(line)));
      tickTimeouts(replayed, T0 + 3 * SEC);
      expect(releaseStaleWait(replayed)).toBe(true);
      expect(buildOfficeSnapshot(replayed, T0 + 3 * SEC).creatures[0]).toMatchObject({ id: 'opus', state: 'idle' });
      const underAgy = createOfficeMachine();
      underAgy.controller = AGY_OPUS;
      for (const line of lines) applyPixelEvent(underAgy, parsePixelEvent(JSON.stringify(line)));
      expect(releaseStaleWait(underAgy)).toBe(false);
      expect(buildOfficeSnapshot(underAgy, T0 + 3 * SEC).creatures[0]).toMatchObject({ id: 'opus', state: 'waiting_user' });
    });
  });

  it('leaves Claude Code events exactly as before', () => {
    const o = agyOffice();
    o.feed(0, preToolUse('Bash', neonFg, 'toolu_n1'));
    o.feed(SEC, postToolUse('Bash', neonFg, 'toolu_n1', bashOutput('ok')));
    o.feed(2 * SEC, stop());
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', task: '等你回覆' });
    expect(o.creature(2 * SEC, 'neon')).toMatchObject({ state: 'idle', history: [{ summary: 'Neon：審查計畫', outcome: 'done' }] });
  });
});

describe('looks: each creature looks like the model it runs (12/9 第 3 點)', () => {
  const NO_INPUTS = { statusline: null, agyUsage: null, stateQuota: null, codexUsage: null };
  const looks = (o: ReturnType<typeof office>, offsetMs: number) => Object.fromEntries(o.snapshot(offsetMs).creatures.map((c) => [c.instanceId, c.look]));

  it('starts every fixed creature in its own look', () => {
    expect(looks(office(), 0)).toEqual({ 'model:opus': 'opus', 'model:neon': 'neon', 'model:hydrogen': 'hydrogen', 'model:grok': 'grok', 'model:sonnet': 'sonnet' });
  });

  it("dresses the controller's desk as the model Claude Code last started with, Opus with none, and as agy's model", () => {
    const o = office();
    for (const model of ['sonnet', 'haiku', 'fable', 'opus'] as const) {
      setController(o.m, 'claude', NO_INPUTS, T0, { model, effort: 'high' });
      expect(o.creature(0, 'opus')!.look).toBe(model);
    }
    setController(o.m, 'claude', NO_INPUTS, T0, null);
    expect(o.creature(0, 'opus')!.look).toBe('opus');
    const agy: [ControllerId, string][] = [
      ['agy:claude-opus-5-5-high', 'opus'],
      ['agy:claude-sonnet-5-5-medium', 'sonnet'],
      ['agy:gemini-4-neon-high', 'neon'],
      ['agy:gemini-4-hydrogen-low', 'hydrogen'],
      ['agy:gemini-4-carbon-high', 'carbon'],
      ['agy:gemini-pro-orchestrator', 'neon'],
    ];
    for (const [controller, look] of agy) {
      setController(o.m, controller, NO_INPUTS, T0);
      expect([controller, o.creature(0, 'opus')!.look]).toEqual([controller, look]);
    }
    // A switch to agy keeps Claude Code's launch: back on Claude Code without a new one, it looks as before.
    setController(o.m, 'claude', NO_INPUTS, T0, { model: 'fable', effort: 'medium' });
    setController(o.m, 'agy:gemini-4-neon-high', NO_INPUTS, T0);
    setController(o.m, 'claude', NO_INPUTS, T0);
    expect(o.creature(0, 'opus')!.look).toBe('fable');
    // Only the look moves: the desk, its quota and its instance stay Opus's.
    expect(o.creature(0, 'opus')).toMatchObject({ instanceId: 'model:opus', id: 'opus' });
  });

  it('draws each subagent as its own model, Sonnet until that is known', () => {
    const o = office();
    const launched: [string, string, string][] = [
      ['agent-f', 'claude-fable-5-2', 'fable'],
      ['agent-h', 'claude-haiku-5-5', 'haiku'],
      ['agent-o', 'claude-opus-5-5', 'opus'],
      ['agent-s', 'claude-sonnet-5', 'sonnet'],
      ['agent-x', 'some-future-model', 'sonnet'],
    ];
    o.feed(0, subagentStart('agent-new', 'Explore'));
    expect(o.creature(0, 'subagent:agent-new')!.look).toBe('sonnet');
    launched.forEach(([id, model], i) => {
      o.feed(i * SEC, subagentStart(id, 'Explore'));
      o.feed(i * SEC, postToolUse('Agent', agentInput('Explore'), `t${i}`, agentLaunched(id, model)));
    });
    for (const [id, , look] of launched) expect([id, o.creature(5 * SEC, `subagent:${id}`)!.look]).toEqual([id, look]);
    // Every subagent still sits as Sonnet's: its quota and its history entry are Sonnet's.
    expect(new Set(o.snapshot(5 * SEC).creatures.filter((c) => c.subagent).map((c) => c.id))).toEqual(new Set(['sonnet']));
  });

  it("puts Claude's agy -p on Carbon at Neon's desk in Carbon's look, and Neon's look comes back when it ends", () => {
    const o = office();
    const carbon = { command: 'agy -p "review" --model gemini-4-carbon-high', description: 'Carbon：審查計畫' };
    o.feed(0, preToolUse('Bash', carbon, 'toolu_c1'));
    expect(o.creature(SEC, 'neon')).toMatchObject({ state: 'working', look: 'carbon', task: 'Carbon：審查計畫' });
    o.feed(2 * SEC, postToolUse('Bash', carbon, 'toolu_c1', bashOutput('ok')));
    expect(o.creature(3 * SEC, 'neon')).toMatchObject({ state: 'idle', look: 'neon' });
    // The call that brings it over names it as it looked.
    expect(drainCalls(o.m).filter((c) => c.reason === 'delegate_done').map((c) => [c.instanceId, c.look])).toEqual([['model:neon', 'carbon']]);
    o.feed(4 * SEC, preToolUse('Bash', neonBg, 'toolu_n1'));
    expect(o.creature(5 * SEC, 'neon')!.look).toBe('neon');
    o.feed(6 * SEC, preToolUse('Bash', hydrogenBg, 'toolu_h1'));
    expect(o.creature(7 * SEC, 'hydrogen')!.look).toBe('hydrogen');
  });

  it("takes the look from agy's own hook: the user's Carbon at Neon's desk, and the model agy reports under Claude's agy -p", () => {
    const o = office();
    const carbon = { model: 'gemini-4-carbon-high' };
    const own = (offsetMs: number, payload: Record<string, unknown>, origin: AgyOrigin = { fromClaude: false, controller: false }) =>
      applyPixelEvent(o.m, agyPayloadToPixelEvent(payload, new Date(T0 + offsetMs), DEMO_HOME, origin)!);
    own(SEC, agyPreInvocation(0, 1, carbon));
    expect(o.creature(SEC, 'neon')).toMatchObject({ state: 'working', look: 'carbon' });
    own(2 * SEC, agyStop({}, carbon));
    expect(o.creature(2 * SEC, 'neon')).toMatchObject({ state: 'idle', look: 'neon' });
    // Claude's agy -p named no model; agy's own line says it runs on Carbon.
    o.feed(3 * SEC, preToolUse('Bash', { command: 'agy -p "review"' }, 'toolu_n2'));
    expect(o.creature(3 * SEC, 'neon')!.look).toBe('neon');
    own(4 * SEC, agyPreInvocation(0, 1, carbon), { fromClaude: true, controller: false });
    expect(o.creature(4 * SEC, 'neon')).toMatchObject({ state: 'working', look: 'carbon' });
  });
});

describe("Codex's own hook (12/10 第 6 點)", () => {
  /** An office whose controller is Codex, fed Codex payloads as `--hook --codex` records them. */
  function codexOffice() {
    const o = office();
    setController(o.m, 'codex', { statusline: null, agyUsage: null, stateQuota: null, codexUsage: null }, T0);
    const codex = (offsetMs: number, payload: Record<string, unknown>) =>
      applyPixelEvent(o.m, hookEvent(payload, { env: {}, homeDir: DEMO_HOME, now: new Date(T0 + offsetMs), codex: true })!);
    return { ...o, codex };
  }

  it('the prompt and each tool put Koru (the controller seat, in the Codex look) to work, apply_patch as 修改檔案', () => {
    const o = codexOffice();
    expect(o.snapshot(0).codexHooked).toBe(false);
    o.codex(0, codexPrompt());
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'working', look: 'codex', task: '思考中' });
    expect(o.snapshot(SEC).codexHooked).toBe(true);
    o.codex(2 * SEC, codexPreToolUse('apply_patch', codexPatch(), 'call-p'));
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'working', task: '修改檔案', toolName: 'apply_patch' });
    o.codex(3 * SEC, codexPreToolUse('Bash', codexBash(), 'call-t'));
    expect(o.creature(3 * SEC, 'opus')).toMatchObject({ state: 'verifying', task: '執行指令' });
    o.codex(4 * SEC, codexPostToolUse('Bash', codexBash(), 'call-t'));
    expect(o.creature(4 * SEC, 'opus')!.state).toBe('working');
  });

  it('a Stop ends the turn: Koru waits for a reply and comes to the player with 「這輪做完了」 (opus_stop)', () => {
    const o = codexOffice();
    o.codex(0, codexPrompt());
    o.codex(SEC, codexStop());
    expect(o.creature(2 * SEC, 'opus')).toMatchObject({ state: 'waiting_user', bubble: '!', task: '等你回覆' });
    expect(drainCalls(o.m).map((c) => [c.reason, c.instanceId, c.look, c.tier, c.summary, c.project])).toEqual([['opus_stop', 'model:opus', 'codex', 1, '這輪做完了', 'demo-office']]);
    // Its next prompt ends the wait.
    o.codex(3 * SEC, codexPrompt());
    expect(o.creature(3 * SEC, 'opus')!.state).toBe('working');
  });

  it('a PermissionRequest waits for approval and calls, like Claude Code\'s', () => {
    const o = codexOffice();
    o.codex(0, codexPermission('Bash', codexBash('rm -rf build')));
    expect(o.creature(SEC, 'opus')).toMatchObject({ state: 'waiting_user', task: '等你核准' });
    expect(drainCalls(o.m).map((c) => [c.reason, c.instanceId, c.tier])).toEqual([['waiting_user', 'model:opus', 1]]);
  });

  it('a subagent comes in by the door at SubagentStart and leaves at SubagentStop; SessionEnd ends the session', () => {
    const o = codexOffice();
    o.codex(0, codexPrompt());
    o.codex(SEC, codexSubagentStart('codex-agent-1', 'worker'));
    expect(o.creature(SEC, 'subagent:codex-agent-1')).toMatchObject({ state: 'working', task: '子代理開始工作', subagent: { agentType: 'worker' } });
    o.codex(2 * SEC, codexSubagentStop('codex-agent-1', 'worker'));
    expect(o.creature(2 * SEC, 'subagent:codex-agent-1')).toBeUndefined();
    expect(drainCalls(o.m).map((c) => c.reason)).toEqual(['subagent_done']);
    expect(sessionsOf(o, 3 * SEC)).toEqual(['codex-session-0001']);
    o.codex(4 * SEC, codexSessionEnd());
    expect(sessionsOf(o, 5 * SEC)).toEqual([]);
    expect(o.creature(5 * SEC, 'opus')!.state).toBe('idle');
  });
});
