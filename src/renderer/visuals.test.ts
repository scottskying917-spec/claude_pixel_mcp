import { describe, expect, it } from 'vitest';
import { DEMO_HOME, FAKE_KEY, GROK_COMMAND, bashOutput, permissionRequest, postToolUse, preToolUse, stop } from '../../fixtures/hook-payloads.ts';
import { hookPayloadToPixelEvent } from '../shared/model-detector.ts';
import { applyPixelEvent, buildOfficeSnapshot, createOfficeMachine } from '../shared/state-machine.ts';
import { MONITOR_COLORS, type PopupDump, type RoomSnapshot, type TaskHistoryEntry } from '../shared/types.ts';
import { CODEX_NO_HOOK, CODEX_UNTRUSTED, MONITOR_SCREEN, NO_PROJECT_ROOM, STATE_CUE, STATE_LABEL, creatureBadge, formatDuration, popupLines, quotaBar, roomTabs } from './visuals.ts';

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
    look: 'neon',
    state: 'working',
    task: 'Neon：審查卡片白話計畫',
    elapsedSec: 65,
    remainingPct: 7.6,
    subagent: null,
    project: null,
    history: [],
  };

  it('shows name and model, the state and the task in plain Chinese, elapsed time and quota', () => {
    expect(popupLines(neon, 'Prizu')).toEqual(['Prizu · neon', '工作中', 'Neon：審查卡片白話計畫', '已跑 00:01:05', '額度 8%']);
  });

  it('tells how to get Codex\'s progress, on the controller wearing the Codex look, until the room has had a Codex hook event (12/10 第 6 點)', () => {
    const tobi = { ...neon, id: 'opus' as const, look: 'codex' as const, state: 'idle' as const, task: null, elapsedSec: null };
    expect(CODEX_NO_HOOK).toBe('看進度：用模型 hook 設定裝好，再 /hooks 信任');
    expect(CODEX_UNTRUSTED).toBe('看進度：到 Codex 輸入 /hooks 信任辦公室的 hook');
    // Not installed: the setup first. Installed with no event yet: trust it in /hooks. An event seen: no line.
    expect(popupLines(tobi, 'Tobi', { installed: false, hooked: false })[2]).toBe(CODEX_NO_HOOK);
    expect(popupLines(tobi, 'Tobi', { installed: true, hooked: false })[2]).toBe(CODEX_UNTRUSTED);
    const seen = popupLines(tobi, 'Tobi', { installed: true, hooked: true });
    expect(seen).not.toContain(CODEX_NO_HOOK);
    expect(seen).not.toContain(CODEX_UNTRUSTED);
    // Events seen with the item read otherwise (a hook added by hand) need no line either.
    expect(popupLines(tobi, 'Tobi', { installed: false, hooked: true })).not.toContain(CODEX_NO_HOOK);
    expect(popupLines(tobi, 'Tobi')).toContain(CODEX_NO_HOOK);
    expect(popupLines(neon, 'Prizu', { installed: true, hooked: false })).not.toContain(CODEX_UNTRUSTED);
  });

  it('says 閒置中 for an idle creature, with no task or elapsed time', () => {
    expect(popupLines({ ...neon, state: 'idle', task: null, elapsedSec: null }, 'Prizu')).toEqual(['Prizu · neon', '閒置中', '額度 8%']);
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
      history: [{ ts: '2026-12-04T00:55:00Z', summary: '搜尋 hook 用法', outcome: 'timed_out' }],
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
    const lines = popupLines({ ...neon, task: '執行指令', history: [{ ts: '2026-12-04T00:55:00Z', summary: '執行指令', outcome: 'done' }] }, 'Koru');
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

  /** A history entry at local `hour:minute` on 2026-12-04, as the state machine stores it (ISO, UTC). */
  const entry = (hour: number, minute: number, summary: string, outcome: TaskHistoryEntry['outcome'] = 'done'): TaskHistoryEntry => ({
    ts: new Date(2026, 11, 4, hour, minute).toISOString(),
    summary,
    outcome,
  });
  const five = [entry(10, 5, '第五件'), entry(9, 40, '第四件', 'timed_out'), entry(9, 3, '第三件', 'rate_limited'), entry(8, 0, '第二件'), entry(0, 9, '第一件')];

  it('keeps the task on lines[2] and puts the project right after it, or no project line without one', () => {
    const lines = popupLines({ ...neon, project: 'demo-office', history: five }, 'Prizu');
    expect(lines.slice(0, 4)).toEqual(['Prizu · neon', '工作中', 'Neon：審查卡片白話計畫', '專案：demo-office']);
    expect(popupLines({ ...neon, history: five }, 'Prizu')[2]).toBe('Neon：審查卡片白話計畫');
    expect(popupLines({ ...neon, history: five }, 'Prizu').some((l) => l.startsWith('專案'))).toBe(false);
  });

  it('shows the newest result as 上次 and up to four earlier ones under 更早, local HH:mm, five at most and none twice', () => {
    expect(popupLines({ ...neon, project: 'demo-office', history: five }, 'Prizu')).toEqual([
      'Prizu · neon',
      '工作中',
      'Neon：審查卡片白話計畫',
      '專案：demo-office',
      '已跑 00:01:05',
      '額度 8%',
      '上次 完成 · 第五件',
      '更早',
      '09:40 逾時 · 第四件',
      '09:03 額度不足 · 第三件',
      '08:00 完成 · 第二件',
      '00:09 完成 · 第一件',
    ]);
    // A sixth entry never shows: five in all.
    const six = popupLines({ ...neon, history: [...five, entry(23, 59, '太舊了')] }, 'Prizu');
    expect(six.filter((l) => /^\d\d:\d\d /.test(l))).toHaveLength(4);
    expect(six.join('\n')).not.toContain('太舊了');
  });

  it('has no 更早 section with one result or none', () => {
    expect(popupLines({ ...neon, history: [entry(23, 59, '只有一件')] }, 'Prizu').slice(-2)).toEqual(['額度 8%', '上次 完成 · 只有一件']);
    expect(popupLines(neon, 'Prizu')).not.toContain('更早');
  });

  it('never shows a command or a key, from the task to the oldest result', () => {
    const m = createOfficeMachine();
    const T0 = Date.parse('2026-12-04T01:00:00Z');
    const feed = (sec: number, payload: Record<string, unknown>) => applyPixelEvent(m, hookPayloadToPixelEvent(payload, new Date(T0 + sec * 1000), DEMO_HOME)!);
    const grok = { command: GROK_COMMAND };
    for (let i = 0; i < 6; i++) {
      feed(i * 10, preToolUse('Bash', grok, `t${i}`));
      feed(i * 10 + 5, postToolUse('Bash', grok, `t${i}`, bashOutput('people like it')));
    }
    feed(70, preToolUse('Bash', grok, 't7'));
    feed(80, permissionRequest('Bash', { command: `rm -rf build --token ${FAKE_KEY}` }));
    feed(90, stop());
    const creatures = buildOfficeSnapshot(m, T0 + 91_000).creatures;
    for (const c of creatures.filter((c) => c.history.length > 0)) {
      const lines = popupLines({ ...neon, id: c.id, task: c.task ?? '等你核准', project: c.project, history: c.history.toReversed() }, c.id);
      expect(lines.filter((l) => /^(上次|\d\d:\d\d) /.test(l))).toHaveLength(Math.min(5, c.history.length));
      expect(lines.join('\n')).not.toMatch(/grok -p|rm -rf|--api-key|--token|sk-test|Bash|^\$ /m);
    }
    expect(creatures.find((c) => c.id === 'grok')!.history).toHaveLength(5);
  });

  it('keeps markup as literal text', () => {
    const lines = popupLines({ ...neon, task: '<script>alert(1)</script> & <b>x</b>' }, '<img src=x onerror=alert(1)>');
    expect(lines[0]).toBe('<img src=x onerror=alert(1)> · neon');
    expect(lines[2]).toBe('<script>alert(1)</script> & <b>x</b>');
  });
});

describe('MONITOR_SCREEN', () => {
  it('draws every monitor colour as its own screen colour, and off as the darkest', () => {
    const screens = MONITOR_COLORS.map((c) => MONITOR_SCREEN[c]);
    expect(new Set(screens).size).toBe(MONITOR_COLORS.length);
    const light = (rgb: number) => ((rgb >> 16) & 0xff) + ((rgb >> 8) & 0xff) + (rgb & 0xff);
    for (const c of MONITOR_COLORS.filter((c) => c !== 'off')) expect(light(MONITOR_SCREEN[c])).toBeGreaterThan(light(MONITOR_SCREEN.off) * 2);
  });
});

describe('creatureBadge', () => {
  it('marks only Opus, and only while an agy model is the controller', () => {
    expect(creatureBadge('opus', 'agy:claude-opus-5-5-high')).toBe('agy');
    expect(creatureBadge('opus', 'agy:claude-sonnet-5-5-low')).toBe('agy');
    expect(creatureBadge('opus', 'claude')).toBeNull();
    expect(creatureBadge('opus', 'codex')).toBe('codex');
    for (const id of ['neon', 'hydrogen', 'grok', 'sonnet'] as const) expect(creatureBadge(id, 'agy:claude-opus-5-5-high')).toBeNull();
  });
});

describe('roomTabs (12/10 第 11 點)', () => {
  const room = (id: number, name: string | null, fields: Partial<RoomSnapshot> = {}): RoomSnapshot => ({ id, name, color: null, current: false, pinned: false, sessions: 0, busy: 0, findMe: 0, attention: false, ...fields });

  it('gives each room a tab in order, numbered 1 to 9, with its folder name and whether it is current or calls', () => {
    const tabs = roomTabs([room(4, 'alpha', { current: true, pinned: true, color: '#2fb5a3' }), room(7, 'beta', { sessions: 1, attention: true, color: '#E05D5D' })]);
    expect(tabs).toEqual([
      { id: 4, key: 1, label: 'alpha', color: '#2fb5a3', current: true, attention: false, closable: false },
      { id: 7, key: 2, label: 'beta', color: '#E05D5D', current: false, attention: true, closable: false },
    ]);
  });

  it('shows a colour only as #rrggbb: anything else is no swatch (12/10 分頁顏色)', () => {
    const tabs = roomTabs([room(1, 'a', { color: 'red; background: url(x)' }), room(2, 'b', { color: '#12345' }), room(3, null)]);
    expect(tabs.map((t) => t.color)).toEqual([null, null, null]);
  });

  it('names the room with no project, and numbers no tab past the ninth', () => {
    const tabs = roomTabs(Array.from({ length: 10 }, (_, i) => room(i + 1, i === 0 ? null : `p${i}`)));
    expect(tabs[0].label).toBe(NO_PROJECT_ROOM);
    expect(tabs.map((t) => t.key)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, null]);
  });

  it('offers 「✕」 only on a pinned room that is not current and has no session', () => {
    const closable = (fields: Partial<RoomSnapshot>) => roomTabs([room(1, 'a', fields)])[0].closable;
    expect(closable({ pinned: true })).toBe(true);
    expect(closable({ pinned: false })).toBe(false);
    expect(closable({ pinned: true, current: true })).toBe(false);
    expect(closable({ pinned: true, sessions: 1 })).toBe(false);
  });
});
