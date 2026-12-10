import { describe, expect, it } from 'vitest';
import { DEMO_HOME, FAKE_KEY, bashOutput, postToolUse, preToolUse } from '../../fixtures/hook-payloads.ts';
import { FIND_ME_LIST_MAX, FIND_ME_LOG_KEEP, FIND_ME_LOG_MAX_LINES, formatFindMeLine, listFindMeLog, parseFindMeLine, trimFindMeLog } from './find-me-log.ts';
import { FormatError } from './formats.ts';
import { hookPayloadToPixelEvent } from './model-detector.ts';
import { applyPixelEvent, createOfficeMachine, drainCalls } from './state-machine.ts';
import type { FindMeCall } from './types.ts';

const CALL: FindMeCall = {
  id: 'opus_stop:model:opus:demo-session-0001:2026-12-06T01:00:00.000Z',
  ts: '2026-12-06T01:00:00.000Z',
  model: 'opus',
  look: 'opus',
  instanceId: 'model:opus',
  tier: 1,
  reason: 'opus_stop',
  project: 'demo-office',
  summary: '這輪做完了',
};
const line = (fields: Record<string, unknown>) => JSON.stringify({ v: 1, ...CALL, ...fields });

describe('formatFindMeLine', () => {
  it('writes v 1 and the allowed fields only', () => {
    const leaky = { ...CALL, command: 'grok -p "what"', cwd: `${DEMO_HOME}\\projects\\demo-office` } as FindMeCall;
    const written = JSON.parse(formatFindMeLine(leaky, DEMO_HOME));
    expect(written).toEqual({ v: 1, ...CALL });
    expect(Object.keys(written)).toEqual(['v', 'id', 'ts', 'model', 'look', 'instanceId', 'tier', 'reason', 'project', 'summary']);
  });

  it('writes one line', () => {
    expect(formatFindMeLine({ ...CALL, summary: '第一行\n第二行' }, DEMO_HOME)).not.toContain('\n');
  });

  it('masks a key and the home dir in the summary, and keeps only the folder name of a project', () => {
    const written = JSON.parse(formatFindMeLine({ ...CALL, summary: `用 ${FAKE_KEY} 讀 ${DEMO_HOME}\\a.md`, project: `${DEMO_HOME}\\projects\\demo-office` }, DEMO_HOME));
    expect(written.summary).toBe('用 [REDACTED] 讀 ~\\a.md');
    expect(written.project).toBe('demo-office');
  });

  it('a project that is the home folder itself shows as ~, never the account name', () => {
    expect(JSON.parse(formatFindMeLine({ ...CALL, project: DEMO_HOME }, DEMO_HOME)).project).toBe('~');
  });

  it('a grok call never puts its command in the log', () => {
    const m = createOfficeMachine();
    const grok = { command: `grok -p "what do people say" --key ${FAKE_KEY}` };
    for (const [ms, payload] of [
      [0, preToolUse('Bash', grok, 'toolu_grok')],
      [1000, postToolUse('Bash', grok, 'toolu_grok', bashOutput())],
    ] as const) {
      applyPixelEvent(m, hookPayloadToPixelEvent(payload, new Date(Date.parse(CALL.ts) + ms), DEMO_HOME)!);
    }
    const lines = drainCalls(m).map((c) => formatFindMeLine(c, DEMO_HOME));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ model: 'grok', tier: 2, reason: 'delegate_done', summary: '執行指令' });
    expect(lines[0]).not.toMatch(/grok -p|what do people say|sk-test/);
  });
});

describe('parseFindMeLine', () => {
  it('reads back what formatFindMeLine wrote', () => {
    expect(parseFindMeLine(formatFindMeLine(CALL, DEMO_HOME), DEMO_HOME)).toEqual({ v: 1, ...CALL });
  });

  it('reads a line from before the looks as its creature looking like its own model', () => {
    const old = JSON.stringify({ v: 1, ...CALL, model: 'grok', look: undefined });
    expect(parseFindMeLine(old, DEMO_HOME)).toMatchObject({ model: 'grok', look: 'grok' });
    expect(parseFindMeLine(line({ look: 'fable' }), DEMO_HOME)).toMatchObject({ model: 'opus', look: 'fable' });
  });

  it('drops fields it does not know, and masks the summary again', () => {
    const entry = parseFindMeLine(line({ command: 'grok -p "x"', summary: `key ${FAKE_KEY}` }), DEMO_HOME);
    expect(entry).not.toHaveProperty('command');
    expect(entry.summary).toBe('key [REDACTED]');
  });

  it.each([
    ['an unknown version', { v: 2 }],
    ['no version', { v: undefined }],
    ['no id', { id: '' }],
    ['a bad time', { ts: 'yesterday' }],
    ['an unknown model', { model: 'gpt' }],
    ['an unknown look', { look: 'bunny' }],
    ['an unknown tier', { tier: 3 }],
    ['an unknown reason', { reason: 'bored' }],
    ['a project that is not text', { project: 7 }],
    ['no summary', { summary: null }],
  ])('rejects %s', (_, fields) => {
    expect(() => parseFindMeLine(line(fields), DEMO_HOME)).toThrow(FormatError);
  });

  it('rejects a line that is not a JSON object', () => {
    expect(() => parseFindMeLine('[1]', DEMO_HOME)).toThrow(FormatError);
    expect(() => parseFindMeLine('{', DEMO_HOME)).toThrow(FormatError);
  });
});

describe('trimFindMeLog', () => {
  const log = (n: number) => Array.from({ length: n }, (_, i) => line({ id: `call-${i + 1}` })).join('\n') + '\n';

  it(`leaves a log of ${FIND_ME_LOG_MAX_LINES} lines alone`, () => {
    expect(trimFindMeLog(log(FIND_ME_LOG_MAX_LINES))).toBeNull();
  });

  it(`keeps the newest ${FIND_ME_LOG_KEEP} lines of a longer log`, () => {
    const kept = trimFindMeLog(log(FIND_ME_LOG_MAX_LINES + 1))!;
    const ids = kept.trimEnd().split('\n').map((l) => JSON.parse(l).id);
    expect(ids).toHaveLength(FIND_ME_LOG_KEEP);
    expect([ids[0], ids.at(-1)]).toEqual([`call-${FIND_ME_LOG_MAX_LINES + 1 - FIND_ME_LOG_KEEP + 1}`, `call-${FIND_ME_LOG_MAX_LINES + 1}`]);
    expect(kept.endsWith('\n')).toBe(true);
  });

  it('counts lines, not blank ones or CRLF endings', () => {
    expect(trimFindMeLog(log(FIND_ME_LOG_MAX_LINES).replaceAll('\n', '\r\n') + '\r\n\r\n')).toBeNull();
  });
});

describe('listFindMeLog', () => {
  it(`lists the newest ${FIND_ME_LIST_MAX} first, skipping lines it cannot read`, () => {
    const lines = Array.from({ length: 150 }, (_, i) => line({ id: `call-${i + 1}` }));
    lines.splice(149, 0, 'not json', line({ v: 9 }));
    const listed = listFindMeLog(lines.join('\r\n') + '\n', DEMO_HOME);
    expect(listed).toHaveLength(FIND_ME_LIST_MAX);
    expect([listed[0].id, listed[1].id, listed.at(-1)!.id]).toEqual(['call-150', 'call-149', 'call-51']);
  });

  it('is empty for an empty log', () => {
    expect(listFindMeLog('', DEMO_HOME)).toEqual([]);
  });
});
