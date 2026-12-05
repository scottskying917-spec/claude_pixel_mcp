import { describe, expect, it } from 'vitest';
import type { PopupDump } from '../shared/types.ts';
import { STATE_CUE, STATE_LABEL, creatureBadge, formatDuration, popupLines, quotaBar } from './visuals.ts';

describe('STATE_CUE', () => {
  it('gives each busy state its own cue, idle none, and exhausted the countdown', () => {
    expect(STATE_CUE).toEqual({
      idle: 'none',
      working: 'bounce',
      delegating: 'handoff',
      verifying: 'check',
      waiting_user: 'bubble',
      exhausted: 'countdown',
    });
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '00:00:00'],
    [59, '00:00:59'],
    [3599, '00:59:59'],
    [3600, '01:00:00'],
    [5 * 3600 + 61, '05:01:01'],
    [86_399, '23:59:59'],
    [86_400, '1440m'],
    [7 * 86_400 - 1, '10079m'],
    [-5, '00:00:00'],
    [12.9, '00:00:12'],
  ])('%s s is %s', (sec, text) => {
    expect(formatDuration(sec)).toBe(text);
  });
});

describe('quotaBar', () => {
  it('fills to the remaining share in the quota color', () => {
    expect(quotaBar('normal', 50)).toEqual({ kind: 'level', fill: 0.5, color: 0x7ed957 });
    expect(quotaBar('yellow', 5)).toEqual({ kind: 'level', fill: 0.05, color: 0xffe066 });
    expect(quotaBar('red', 0)).toEqual({ kind: 'level', fill: 0, color: 0xff6b6b });
  });

  it('shows ? for gray, and nothing for a quota with no percentage', () => {
    expect(quotaBar('gray', null)).toEqual({ kind: 'unknown' });
    expect(quotaBar('gray', 40)).toEqual({ kind: 'unknown' });
    expect(quotaBar('normal', null)).toEqual({ kind: 'hidden' });
  });
});

describe('popupLines', () => {
  const neon: PopupDump = {
    instanceId: 'model:neon',
    id: 'neon',
    state: 'working',
    task: 'Neon：審查卡片白話計畫',
    elapsedSec: 65,
    remainingPct: 7.6,
    subagent: null,
    lastResult: null,
  };

  it('shows name and model, the state and the task in plain Chinese, elapsed time and quota', () => {
    expect(popupLines(neon, 'Prizu')).toEqual(['Prizu · neon', '工作中', 'Neon：審查卡片白話計畫', '已跑 00:01:05', '額度 8%']);
  });

  it('names a subagent by its actual model and type, and shows the newest result', () => {
    const melo: PopupDump = {
      ...neon,
      instanceId: 'subagent:agent-1',
      id: 'sonnet',
      state: 'verifying',
      task: '子代理開始工作',
      elapsedSec: null,
      remainingPct: null,
      subagent: { agentId: 'agent-1', agentType: 'code-reviewer', actualModel: 'claude-sonnet-5' },
      lastResult: { ts: '2026-12-04T00:55:00Z', summary: '搜尋 hook 用法', outcome: 'timed_out' },
    };
    expect(popupLines(melo, 'Melo')).toEqual([
      'Melo · claude-sonnet-5 · code-reviewer',
      STATE_LABEL.verifying,
      '子代理開始工作',
      '額度 ?',
      '上次 逾時 · 搜尋 hook 用法',
    ]);
    expect(popupLines({ ...melo, subagent: { agentId: 'agent-1', agentType: null, actualModel: null } }, 'Melo')[0]).toBe('Melo · model pending · subagent');
  });

  it('shows the task as it is, never as a shell prompt', () => {
    const lines = popupLines({ ...neon, task: '執行指令', lastResult: { ts: '2026-12-04T00:55:00Z', summary: '執行指令', outcome: 'done' } }, 'Koru');
    expect(lines[2]).toBe('執行指令');
    expect(lines.at(-1)).toBe('上次 完成 · 執行指令');
    expect(lines.some((l) => l.startsWith('$ '))).toBe(false);
  });

  it('never rounds a quota that is left down to 0%', () => {
    const quota = (remainingPct: number) => popupLines({ ...neon, remainingPct }, 'Prizu').find((l) => l.startsWith('額度'));
    expect(quota(0.4)).toBe('額度 <1%');
    expect(quota(0)).toBe('額度 0%');
    expect(quota(1.4)).toBe('額度 1%');
  });

  it('keeps markup as literal text', () => {
    const lines = popupLines({ ...neon, task: '<script>alert(1)</script> & <b>x</b>' }, '<img src=x onerror=alert(1)>');
    expect(lines[0]).toBe('<img src=x onerror=alert(1)> · neon');
    expect(lines[2]).toBe('<script>alert(1)</script> & <b>x</b>');
  });
});

describe('creatureBadge', () => {
  it('marks only Opus, and only while an agy model is the controller', () => {
    expect(creatureBadge('opus', 'agy:claude-opus-5-5-high')).toBe('agy');
    expect(creatureBadge('opus', 'agy:claude-sonnet-5-5-low')).toBe('agy');
    expect(creatureBadge('opus', 'claude')).toBeNull();
    for (const id of ['neon', 'hydrogen', 'grok', 'sonnet'] as const) expect(creatureBadge(id, 'agy:claude-opus-5-5-high')).toBeNull();
  });
});
