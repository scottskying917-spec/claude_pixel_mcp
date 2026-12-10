import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FormatError, findAgyGroup, formatQuotaLine, parseAgyUsage, parsePixelEvent, parseStateQuota, parseStatusline } from './formats.ts';

describe('parseStatusline', () => {
  const valid = { updated_at: '2026-12-04T09:00:00+08:00', rate_limits: { five_hour: { used_percentage: 40, resets_at: 1796360400 } } };

  it('accepts the Claude format with Unix-second resets', () => {
    expect(parseStatusline(JSON.stringify(valid)).rate_limits.five_hour).toEqual({ used_percentage: 40, resets_at: 1796360400 });
  });

  it('rejects an ISO resets_at, broken JSON and a missing rate_limits', () => {
    const iso = { ...valid, rate_limits: { five_hour: { used_percentage: 40, resets_at: '2026-12-04T05:00:00Z' } } };
    expect(() => parseStatusline(JSON.stringify(iso))).toThrow(FormatError);
    expect(() => parseStatusline('{"updated_at":')).toThrow(FormatError);
    expect(() => parseStatusline(JSON.stringify({ updated_at: valid.updated_at }))).toThrow(FormatError);
  });
});

describe('parseAgyUsage', () => {
  const usage = (buckets: unknown[]) =>
    JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Renamed group', description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen', buckets }] } } });

  it('finds the Neon group by description, not by name', () => {
    const parsed = parseAgyUsage(usage([{ id: 'g-5h', window: '5h', remaining_fraction: 0.08, reset_time: '2026-12-04T03:30:00Z' }]));
    expect(findAgyGroup(parsed, 'Gemini 4 Hydrogen')?.buckets[0].remaining_fraction).toBe(0.08);
    expect(findAgyGroup(parsed, 'Claude Opus')).toBeUndefined();
  });

  it('drops a window agy marks disabled, which has no reset_time: a group out for the week still parses', () => {
    // agy's own shape on 12/9, with the Claude group out for the week.
    const parsed = parseAgyUsage(
      usage([
        { id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-11T09:56:25Z' },
        { id: '3p-5h', window: '5h', disabled: true, remaining_fraction: 1 },
      ]),
    );
    expect(findAgyGroup(parsed, 'Gemini 4 Neon')?.buckets).toEqual([{ id: '3p-weekly', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-11T09:56:25Z' }]);
    expect(() => parseAgyUsage(usage([{ id: 'g-5h', window: '5h', disabled: false, remaining_fraction: 1 }]))).toThrow(FormatError);
    // The message counts agy's own list, disabled buckets included.
    expect(() => parseAgyUsage(usage([{ id: 'off', window: '5h', disabled: true }, { id: 'bad', window: 'weekly' }]))).toThrow('group 0 bucket 1 ');
  });

  it('rejects a bucket without remaining_fraction', () => {
    expect(() => parseAgyUsage(usage([{ id: 'g-5h', window: '5h', reset_time: '2026-12-04T03:30:00Z' }]))).toThrow(FormatError);
  });
});

describe('parseStateQuota', () => {
  const line = { modelId: 'grok', exhaustedAt: '2026-12-04T08:10:00+08:00', resetsAt: '2026-12-04T10:10:00+08:00' };

  it('reads only the 額度 block, and round-trips formatQuotaLine', () => {
    const md = ['# STATE', '- not-quota exhausted_at=x', '## 額度', formatQuotaLine(line), '', '## Next', '- grok exhausted_at=2026-01-01T00:00:00Z resets_at=2026-01-01T01:00:00Z'].join('\r\n');
    expect(parseStateQuota(md)).toEqual([line]);
  });

  it('an empty block or no block means nothing is exhausted', () => {
    expect(parseStateQuota('# STATE\n## 額度\n')).toEqual([]);
    expect(parseStateQuota('# STATE\n')).toEqual([]);
  });

  it('rejects a malformed line inside the block', () => {
    expect(() => parseStateQuota('## 額度\n- grok exhausted_at=soon resets_at=later\n')).toThrow(FormatError);
  });
});

const EVENT_KEYS = [
  'antigravity',
  'background_output_path',
  'background_task_id',
  'background_task_ids',
  'codex',
  'cwd',
  'delegate_model',
  'detected_model',
  'event',
  'is_verify',
  'launched_agent_id',
  'notification_type',
  'project',
  'rate_limited',
  'resolved_model',
  'run_in_background',
  'session_id',
  'source',
  'state',
  'subagent',
  'summary',
  'tool_name',
  'tool_use_id',
  'ts',
  'v',
];

describe('parsePixelEvent', () => {
  it('fills missing optional fields with null', () => {
    const e = parsePixelEvent(JSON.stringify({ v: 1, ts: '2026-12-04T01:00:00Z', source: 'emit', event: 'Notification', detected_model: 'opus', summary: '任務完成' }));
    expect(e).toMatchObject({ detected_model: 'opus', summary: '任務完成', cwd: null, state: null, subagent: null, tool_name: null });
  });

  it('rejects another version, an unknown source, model or state', () => {
    const base = { v: 1, ts: '2026-12-04T01:00:00Z', source: 'hook', event: 'Stop' };
    for (const bad of [
      { v: 3 },
      { v: 0 },
      { v: '2' },
      { source: 'mouse' },
      { detected_model: 'gpt' },
      { state: 'dancing' },
      { subagent: { agent_type: 'Explore' } },
      { subagent: { agent_id: '' } },
      { subagent: { agent_id: 'a1', model: 7 } },
      { run_in_background: 'yes' },
      { rate_limited: 1 },
      { is_verify: 'true' },
      { antigravity: 'agy' },
      { antigravity: { model: 'gemini-4-neon-low' } },
      { antigravity: { model: '', from_claude: true } },
      { antigravity: { model: 7, from_claude: true } },
      { antigravity: { model: 'gemini-4-neon-low', from_claude: true, controller: 'yes' } },
      { antigravity: { model: 'gemini-4-neon-low', from_claude: 'yes' } },
      { antigravity: { model: 'gemini-4-neon-low', from_claude: false, outcome: 'timed_out' } },
      { codex: 'yes' },
      { codex: { model: '' } },
      { codex: { model: 5 } },
      { background_task_id: 5 },
      { background_task_ids: 'b1' },
      { background_task_ids: ['b1', 2] },
      { ts: '1' },
      { ts: 'May 1 2026' },
      { ts: '2026-12-04' },
    ]) {
      expect(() => parsePixelEvent(JSON.stringify({ ...base, ...bad })), JSON.stringify(bad)).toThrow(FormatError);
    }
  });

  it('reads v1 and v2 lines', () => {
    for (const v of [1, 2]) expect(parsePixelEvent(JSON.stringify({ v, ts: '2026-12-04T01:00:00Z', source: 'hook', event: 'Stop' })).v).toBe(v);
  });

  it('keeps only the named fields, so an old command_preview never reaches the office', () => {
    const old = { v: 1, ts: '2026-12-04T01:00:00Z', source: 'hook', event: 'PreToolUse', tool_name: 'Bash', command_preview: 'agy -p [prompt] --model gemini-4-neon-high', extra: 'x' };
    const e = parsePixelEvent(JSON.stringify(old));
    expect(Object.keys(e).sort()).toEqual(EVENT_KEYS);
    expect(JSON.stringify(e)).not.toMatch(/command_preview|agy -p|extra/);
  });

  it('normalizes a subagent so omitted fields are null', () => {
    const e = parsePixelEvent(JSON.stringify({ v: 1, ts: '2026-12-04T01:00+08:00', source: 'hook', event: 'SubagentStart', subagent: { agent_id: 'a1' } }));
    expect(e.subagent).toEqual({ agent_id: 'a1', agent_type: null, model: null });
  });

  it('reads every demo line as v2 with no command preview, with the M2 fields as null', () => {
    const lines = readFileSync(new URL('../../fixtures/demo-data/events.jsonl', import.meta.url), 'utf8').trim().split(/\r?\n/);
    for (const line of lines) expect(JSON.parse(line)).not.toHaveProperty('command_preview');
    for (const e of lines.map(parsePixelEvent)) {
      expect(e).toMatchObject({ v: 2, background_task_id: null, background_output_path: null, launched_agent_id: null, resolved_model: null, background_task_ids: null, rate_limited: null, is_verify: null });
    }
  });

  it('reads an agy line, its outcome and model null and its controller false when omitted, and older lines with no antigravity as null', () => {
    const base = { v: 2, ts: '2026-12-09T13:20:00Z', source: 'hook', event: 'Stop' };
    const agy = (antigravity: object) => parsePixelEvent(JSON.stringify({ ...base, antigravity })).antigravity;
    expect(agy({ model: 'gemini-4-neon-low', from_claude: true, controller: true, outcome: 'interrupted' })).toEqual({
      model: 'gemini-4-neon-low',
      from_claude: true,
      controller: true,
      outcome: 'interrupted',
    });
    expect(agy({ model: 'gemini-4-neon-low', from_claude: false })).toEqual({ model: 'gemini-4-neon-low', from_claude: false, controller: false, outcome: null });
    expect(agy({ model: null, from_claude: false, controller: false })!.model).toBeNull();
    expect(agy({ from_claude: true })!.model).toBeNull();
    expect(parsePixelEvent(JSON.stringify(base)).antigravity).toBeNull();
  });

  it('reads a Codex line, its model null when omitted, and older lines with no codex as null (12/10 第 6 點)', () => {
    const base = { v: 2, ts: '2026-12-10T13:20:00Z', source: 'hook', event: 'Stop' };
    expect(parsePixelEvent(JSON.stringify({ ...base, codex: { model: 'gpt-5.5' } })).codex).toEqual({ model: 'gpt-5.5' });
    expect(parsePixelEvent(JSON.stringify({ ...base, codex: {} })).codex).toEqual({ model: null });
    expect(parsePixelEvent(JSON.stringify(base)).codex).toBeNull();
  });

  it('keeps the M2 fields when present', () => {
    const e = parsePixelEvent(
      JSON.stringify({ v: 1, ts: '2026-12-04T01:00:00Z', source: 'hook', event: 'Stop', background_task_ids: ['b1', 'b2'], rate_limited: false, is_verify: true, resolved_model: 'claude-haiku-5-5' }),
    );
    expect(e).toMatchObject({ background_task_ids: ['b1', 'b2'], rate_limited: false, is_verify: true, resolved_model: 'claude-haiku-5-5' });
  });
});
