import { deflateSync } from 'node:zlib';
import { describe as group, expect, it } from 'vitest';
import { DEMO_HOME, FAKE_KEY, GROK_COMMAND, KEYED_DESCRIPTION_SHOWN } from '../../../../fixtures/hook-payloads.ts';
import { formatFindMeLine } from '../../../../src/shared/find-me-log.ts';
import { hookPayloadToPixelEvent } from '../../../../src/shared/model-detector.ts';
import { OFFICE_ROWS, parseOffice } from '../../../../src/shared/office.ts';
import { applyPixelEvent, createOfficeMachine, drainCalls, releaseHeldStops } from '../../../../src/shared/state-machine.ts';
import type { OfficeStateDump } from '../../../../src/shared/types.ts';
import { createWorld, dumpState } from '../../../../src/shared/world.ts';
import { AGY_DESCRIPTION, GROK_DESCRIPTION, HOOK_PAYLOADS, UsageError, WAIT_STATE_MS, completeJsonLines, describe, facingTo, holds, idleEnv, nextTo, onePixelRgb, parseAction, parseActions, parseCondition, splitArgs, valueAt } from './actions.ts';

group('splitArgs', () => {
  it.each([
    ['', []],
    ['  press:ArrowUp \t shot:moved  state ', ['press:ArrowUp', 'shot:moved', 'state']],
    ['emit:"quota --model neon --remaining 5" state', ['emit:quota --model neon --remaining 5', 'state']],
    ["--task 'npm test' --ts x", ['--task', 'npm test', '--ts', 'x']],
    [`emit:"activity --task 'a b'"`, ["emit:activity --task 'a b'"]],
    [`'say "hi"'`, ['say "hi"']],
    ['"a\\"b" "c\\\\d"', ['a"b', 'c\\d']],
    ['"C:\\Users\\demo" C:\\Users\\demo', ['C:\\Users\\demo', 'C:\\Users\\demo']],
    ['"" a""b', ['', 'ab']],
  ])('%j -> %j', (text, words) => expect(splitArgs(text)).toEqual(words));

  it.each(['"open', "it's", 'emit:"quota --model neon'])('an unclosed quote is a usage error: %j', (text) => {
    expect(() => splitArgs(text)).toThrow(UsageError);
  });

  it('nested quotes survive two splits, as emit: needs', () => {
    const [token] = splitArgs(`emit:"activity --model opus --state working --task 'npm test'"`);
    expect(splitArgs(token.slice('emit:'.length))).toEqual(['activity', '--model', 'opus', '--state', 'working', '--task', 'npm test']);
  });
});

group('parseAction', () => {
  it('keeps the M1 actions', () => {
    expect(parseActions('press:Control+ArrowDown hold:ArrowUp:1000 wait:50 state shot:moved focus:other')).toEqual([
      { kind: 'press', key: 'Control+ArrowDown' },
      { kind: 'hold', key: 'ArrowUp', ms: 1000 },
      { kind: 'wait', ms: 50 },
      { kind: 'state', label: 'state' },
      { kind: 'shot', label: 'moved' },
      { kind: 'focus', target: 'other' },
    ]);
  });

  it('reads emit, emit-hook and wait-state from one --do text', () => {
    const [emit, hook, wait] = parseActions(`emit:"activity --model opus --state working --task 'npm test'" emit-hook:permission-bash wait-state:creature:opus.bubble=!`);
    expect(emit).toEqual({ kind: 'emit', args: ['activity', '--model', 'opus', '--state', 'working', '--task', 'npm test'] });
    expect(hook).toEqual({ kind: 'emit-hook', name: 'permission-bash' });
    expect(wait).toMatchObject({ kind: 'wait-state', timeoutMs: WAIT_STATE_MS, condition: { creature: 'opus', path: ['bubble'], value: '!' } });
  });

  it('reads a click on a map tile, and describes it the same way', () => {
    expect(parseAction('click:12,12')).toEqual({ kind: 'click', tile: { x: 12, y: 12 } });
    expect(describe(parseAction('click:3,10'))).toBe('click:3,10');
  });

  it('splits wait-state at its first colon only', () => {
    expect(parseAction('wait-state:popup.instanceId=model:neon')).toMatchObject({ condition: { creature: null, path: ['popup', 'instanceId'], value: 'model:neon' } });
  });

  it.each(['emit:', 'emit-hook:', 'emit-hook:nope', 'emit-hook:toString', 'wait-state:', 'wait:soon', 'shot:a/b', 'focus:desk', 'jump', 'click', 'click:3', 'click:-1,2', 'click:a,b'])('%j is a usage error', (token) => {
    expect(() => parseAction(token)).toThrow(UsageError);
  });
});

group('wait-state conditions', () => {
  const office = parseOffice(OFFICE_ROWS);
  const fresh = (): OfficeStateDump => dumpState(createWorld(office));
  const test = (state: OfficeStateDump, text: string) => holds(state, parseCondition(text));

  it('matches strings as written and everything else as JSON', () => {
    const state = fresh();
    const neon = state.creatures.find((c) => c.id === 'neon')!;
    Object.assign(neon, { quotaColor: 'yellow', remainingPct: 5, task: 'a=b c' });
    expect(test(state, 'creature:neon.quotaColor=yellow')).toBe(true);
    expect(test(state, 'creature:neon.quotaColor=red')).toBe(false);
    expect(test(state, 'creature:neon.remainingPct=5')).toBe(true);
    expect(test(state, 'creature:neon.remainingPct="5"')).toBe(false);
    expect(test(state, 'creature:neon.task=a=b c')).toBe(true);
    expect(test(state, 'creature:hydrogen.remainingPct=null')).toBe(true);
    expect(test(state, 'popup=null')).toBe(true);
    expect(test(state, 'snapshotSeq=0')).toBe(true);
    expect(test(state, 'player.tile={"x":9,"y":11}')).toBe(true);
    expect(test(state, 'creatures.1.id=neon')).toBe(true);
  });

  it('a string field matches digits as text', () => {
    const state = fresh();
    state.creatures[0].task = '42';
    expect(test(state, 'creature:opus.task=42')).toBe(true);
  });

  it('a path that is not there, or not an own field, never holds', () => {
    const state = fresh();
    for (const text of ['popup.instanceId=model:neon', 'creature:neon.nope=undefined', 'creature:neon.constructor=[object Object]', 'player.tile.__proto__={}', 'creatures.9.id=neon']) {
      expect(valueAt(state, parseCondition(text)), text).toBeUndefined();
      expect(test(state, text), text).toBe(false);
    }
  });

  it("selects a subagent's own creature by its agent id, and creature:sonnet is always Melo (M4 D6)", () => {
    const state = fresh();
    const melo = state.creatures[4];
    state.creatures.push({ ...melo, instanceId: 'subagent:agent-7', state: 'working', subagent: { agentId: 'agent-7', agentType: 'Explore', actualModel: null } });
    expect(parseCondition('creature:subagent:agent-7.state=working')).toMatchObject({ creature: 'subagent:agent-7', path: ['state'] });
    expect(test(state, 'creature:subagent:agent-7.state=working')).toBe(true);
    expect(test(state, 'creature:subagent:agent-7.subagent.agentId=agent-7')).toBe(true);
    expect(test(state, 'creature:sonnet.state=idle')).toBe(true);
    expect(test(state, 'creature:sonnet.subagent=null')).toBe(true);
    expect(valueAt(state, parseCondition('creature:subagent:agent-8.state=working'))).toBeUndefined();
  });

  it.each(['state', '=idle', 'creature:bob.state=idle', 'creature:neon=idle', 'creature:subagent:.state=idle', 'creature:subagent:a b.state=idle', 'creature:subagent:agent-7=working', 'player..tile=1', 'player.tile x=1', 'popup.instance-id=x', 'player[0]=1'])('%j is a usage error', (text) => {
    expect(() => parseCondition(text)).toThrow(UsageError);
  });
});

group('tiles', () => {
  const at = { x: 9, y: 11 };

  it('nextTo holds for the four tiles around a tile, never for the tile itself or a diagonal', () => {
    expect([{ x: 8, y: 11 }, { x: 10, y: 11 }, { x: 9, y: 10 }, { x: 9, y: 12 }].map((t) => nextTo(t, at))).toEqual([true, true, true, true]);
    expect([at, { x: 8, y: 10 }, { x: 11, y: 11 }].map((t) => nextTo(t, at))).toEqual([false, false, false]);
  });

  it('facingTo looks from a visitor toward the player on each side', () => {
    expect([{ x: 8, y: 11 }, { x: 10, y: 11 }, { x: 9, y: 12 }, { x: 9, y: 10 }].map((from) => facingTo(from, at))).toEqual(['right', 'left', 'up', 'down']);
  });
});

group('emit-hook payloads', () => {
  const event = (name: keyof typeof HOOK_PAYLOADS) => hookPayloadToPixelEvent(HOOK_PAYLOADS[name], new Date('2026-12-05T00:00:00Z'),'C:\\Users\\demo')!;

  it.each([
    ['permission-bash', 'PermissionRequest', 'opus'],
    ['agy-neon', 'PreToolUse', 'neon'],
    ['agy-neon-key', 'PreToolUse', 'neon'],
    ['grok-search', 'PreToolUse', 'grok'],
    ['subagent-start', 'SubagentStart', 'sonnet'],
    ['subagent-stop', 'SubagentStop', 'sonnet'],
    ['opus-stop', 'Stop', 'opus'],
    ['grok-call', 'PreToolUse', 'grok'],
    ['grok-done', 'PostToolUse', 'grok'],
    ['idle-prompt', 'Notification', 'opus'],
  ] as const)('%s is a %s for %s', (name, hook, model) => {
    expect(event(name)).toMatchObject({ event: hook, detected_model: model });
  });

  it('the calls carry plain descriptions, which become their summary; the keyed one is masked', () => {
    expect([event('agy-neon').summary, event('grok-search').summary, event('agy-neon-key').summary]).toEqual([AGY_DESCRIPTION, GROK_DESCRIPTION, KEYED_DESCRIPTION_SHOWN]);
    expect(event('permission-bash').summary).toBe('等你核准');
  });

  it('subagent-launched carries the model the subagent really runs', () => {
    expect(event('subagent-launched')).toMatchObject({ event: 'PostToolUse', launched_agent_id: 'agent-verify-1', resolved_model: 'claude-sonnet-5' });
  });

  it('grok-call and grok-done carry the raw grok command, so a run can prove it never reaches the card or the log', () => {
    expect(HOOK_PAYLOADS['grok-call']).toMatchObject({ tool_input: { command: GROK_COMMAND } });
    expect(HOOK_PAYLOADS['grok-done']).toMatchObject({ tool_input: { command: GROK_COMMAND }, tool_use_id: HOOK_PAYLOADS['grok-call'].tool_use_id });
    expect(GROK_COMMAND).toMatch(/^grok -p /);
  });

  /** The AI 找我 log lines a run of these payloads would write, one second apart. */
  const logLines = (...names: (keyof typeof HOOK_PAYLOADS)[]) => {
    const m = createOfficeMachine();
    names.forEach((name, i) => applyPixelEvent(m, hookPayloadToPixelEvent(HOOK_PAYLOADS[name], new Date(Date.UTC(2026, 11, 5, 0, 0, i)), DEMO_HOME)!));
    // The log as it stands once every Stop's wait (STOP_GRACE_MS, 12/11) is over.
    releaseHeldStops(m, Number.POSITIVE_INFINITY);
    return drainCalls(m).map((c) => formatFindMeLine(c, DEMO_HOME));
  };

  it('grok-call then grok-done brings Grok over at Tier 2 with its description, never its command', () => {
    const lines = logLines('grok-call', 'grok-done');
    expect(lines.map((l) => JSON.parse(l))).toMatchObject([{ model: 'grok', tier: 2, reason: 'delegate_done', summary: GROK_DESCRIPTION }]);
    expect(lines.join(' ')).not.toMatch(/grok -p|sk-test/);
  });

  it('opus-stop then idle-prompt brings Opus over once', () => {
    expect(logLines('opus-stop', 'idle-prompt').map((l) => JSON.parse(l))).toMatchObject([{ model: 'opus', tier: 1, reason: 'opus_stop' }]);
    expect(logLines('idle-prompt').map((l) => JSON.parse(l))).toMatchObject([{ model: 'opus', tier: 1, reason: 'waiting_user', summary: '等你回覆' }]);
  });

  it('no payload leaks the fake key once converted', () => {
    for (const name of Object.keys(HOOK_PAYLOADS) as (keyof typeof HOOK_PAYLOADS)[]) expect(JSON.stringify(event(name))).not.toContain(FAKE_KEY);
  });
});

group('completeJsonLines', () => {
  it('reads only lines that end in a newline: another process may be mid-append', () => {
    expect(completeJsonLines('')).toEqual([]);
    expect(completeJsonLines('{"n":1')).toEqual([]);
    expect(completeJsonLines('{"n":1}\n')).toEqual([{ n: 1 }]);
    expect(completeJsonLines('{"n":1}\n{"n":2}\n{"n":')).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('accepts CRLF endings and skips blank lines', () => {
    expect(completeJsonLines('{"n":1}\r\n\n{"n":2}\r\n')).toEqual([{ n: 1 }, { n: 2 }]);
  });
});

group('hook (journeys only)', () => {
  it('has no --do syntax: a journey builds the payload', () => {
    expect(() => parseAction('hook:subagent-start')).toThrow(UsageError);
  });

  it('describes itself by its label, with the backdated time when there is one', () => {
    expect(describe({ kind: 'hook', label: 'agent-2 Edit', payload: {} })).toBe('hook:agent-2 Edit');
    expect(describe({ kind: 'hook', label: 'start', payload: {}, ts: '2026-12-06T00:00:00.000Z' })).toBe('hook:start --ts 2026-12-06T00:00:00.000Z');
  });
});

group('idleEnv', () => {
  it('sets nothing without --idle-ms, so the app never idles', () => {
    expect(idleEnv(undefined, undefined)).toEqual({});
  });

  it('passes a threshold, and a seed with it', () => {
    expect(idleEnv('1500', undefined)).toEqual({ PIXEL_OFFICE_IDLE_MS: '1500' });
    expect(idleEnv('1500', '6')).toEqual({ PIXEL_OFFICE_IDLE_MS: '1500', PIXEL_OFFICE_IDLE_SEED: '6' });
    expect(idleEnv('1', '0')).toEqual({ PIXEL_OFFICE_IDLE_MS: '1', PIXEL_OFFICE_IDLE_SEED: '0' });
  });

  it.each([
    ['0', undefined],
    ['-5', undefined],
    ['1.5', undefined],
    ['1e3', undefined],
    ['', undefined],
    ['99999999999999999999', undefined],
    ['1500', 'six'],
    ['1500', '-1'],
    [undefined, '6'],
  ])('refuses --idle-ms %j with --idle-seed %j, which the app would ignore', (ms, seed) => {
    expect(() => idleEnv(ms, seed)).toThrow(UsageError);
  });
});

group('onePixelRgb', () => {
  /** A 1x1 PNG of `bytes` after the filter byte, with the CRCs left at zero: the reader never checks them. */
  const png = (filter: number, bytes: number[], colorType = 6) => {
    const chunk = (type: string, data: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(data.length, 0);
      head.write(type, 4, 'ascii');
      return Buffer.concat([head, data, Buffer.alloc(4)]);
    };
    const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, colorType, 0, 0, 0]);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from([filter, ...bytes]))), chunk('IEND', Buffer.alloc(0))]);
  };

  it.each([0, 1, 2, 3, 4])('reads the RGB of an RGBA pixel under filter %i', (filter) => {
    expect(onePixelRgb(png(filter, [0xff, 0xa9, 0x4d, 0xff]))).toBe(0xffa94d);
  });

  it('reads an RGB pixel too', () => {
    expect(onePixelRgb(png(0, [0x3b, 0x3a, 0x4a], 2))).toBe(0x3b3a4a);
  });
});
