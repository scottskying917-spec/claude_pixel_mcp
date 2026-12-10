import { describe, expect, it } from 'vitest';
import { DEMO_HOME, FAKE_KEY, GROK_COMMAND, bashOutput, permissionRequest, postToolUse, preToolUse, stop } from '../../fixtures/hook-payloads.ts';
import { hookPayloadToPixelEvent } from '../shared/model-detector.ts';
import { applyPixelEvent, buildOfficeSnapshot, createOfficeMachine } from '../shared/state-machine.ts';
import { MONITOR_COLORS, type PopupDump, type ProjectSnapshot, type TaskHistoryEntry } from '../shared/types.ts';
import { CODEX_NO_HOOK, MONITOR_SCREEN, PROJECT_LABEL_MAX_CHARS, STATE_CUE, STATE_LABEL, creatureBadge, formatDuration, labelLeft, popupLines, projectHud, projectLabel, quotaBar } from './visuals.ts';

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

  it('says Codex\'s progress waits for its hook, on the controller wearing the Codex look (第 4 點)', () => {
    expect(popupLines({ ...neon, id: 'opus', look: 'codex', state: 'idle', task: null, elapsedSec: null }, 'Tobi')).toContain(CODEX_NO_HOOK);
    expect(popupLines(neon, 'Prizu')).not.toContain(CODEX_NO_HOOK);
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

describe('the project HUD and labels (M4 D7)', () => {
  const project = (name: string, sessions = 1): ProjectSnapshot => ({ name, sessions, grokExhausted: false });

  it('lists the projects in order on the HUD, and shows nothing with none', () => {
    expect(projectHud([])).toBeNull();
    expect(projectHud([project('alpha', 0)])).toBe('專案：alpha');
    expect(projectHud([project('alpha'), project('beta')])).toBe('專案：alpha · beta');
  });

  it('labels a busy creature with its project only while two or more projects have sessions', () => {
    const busy = { activityState: 'working', project: 'beta' } as const;
    const two = [project('alpha'), project('beta')];
    expect(projectLabel(busy, two)).toBe('beta');
    expect(projectLabel({ ...busy, activityState: 'waiting_user' }, two)).toBe('beta');
    expect(projectLabel(busy, [project('beta')])).toBeNull();
    // The bound project with no session is listed, but nobody works in it.
    expect(projectLabel(busy, [project('alpha', 0), project('beta')])).toBeNull();
    expect(projectLabel({ ...busy, activityState: 'idle' }, two)).toBeNull();
    expect(projectLabel({ ...busy, project: null }, two)).toBeNull();
  });

  it('keeps the label short: a long name ends in an ellipsis', () => {
    const two = [project('alpha'), project('beta')];
    const long = 'a-very-long-project-name';
    const label = projectLabel({ activityState: 'working', project: long }, two)!;
    expect([...label]).toHaveLength(PROJECT_LABEL_MAX_CHARS);
    expect(label).toBe(`${long.slice(0, PROJECT_LABEL_MAX_CHARS - 1)}…`);
    expect(projectLabel({ activityState: 'working', project: '專案測試名稱很長的' }, two)).toBe('專案測試名稱很…');
  });
});

describe('labelLeft (where a project tag goes, in screen pixels)', () => {
  // A 16 px sprite at 3x in a 960 px window.
  const at = (headX: number, labelWidth: number) => labelLeft(headX, 16, labelWidth, 3, 960);

  it('right of the head when it fits', () => {
    expect(at(8 * 16 + 8, 40)).toBe((8 * 16 + 8 + 8 + 1) * 3);
  });

  it('left of the head when it would run off the right edge, as on the last column', () => {
    const left = at(18 * 16 + 8, 96);
    expect(left + 96).toBeLessThanOrEqual((18 * 16 + 8 - 8 - 1) * 3);
    expect(left).toBeGreaterThanOrEqual(0);
  });
});
