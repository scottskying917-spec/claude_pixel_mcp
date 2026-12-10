import { describe, expect, it } from 'vitest';
import { OFFICE_ROWS, parseOffice } from '../shared/office.ts';
import type { CreatureSnapshot, Look } from '../shared/types.ts';
import { createWorld, type World } from '../shared/world.ts';
import { dismiss } from './click-outside.ts';
import type { LogLine } from './find-me-log-view.ts';
import type { KeyInput } from './model-switch-menu.ts';
import { SUBAGENT_ROWS, SubagentList, liveSubagents, opensSubagentList, subagentRow } from './subagent-list.ts';

const office = parseOffice(OFFICE_ROWS);
const T0 = Date.parse('2026-12-10T01:00:00Z');
const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });
const NAMES: Partial<Record<Look, string>> = { fable: 'Vela', sonnet: 'Melo' };
const nameOf = (look: Look) => NAMES[look] ?? look;

/** A live subagent as the snapshot names it. */
function subagent(n: number, over: Partial<CreatureSnapshot> = {}): CreatureSnapshot {
  const melo = createWorld(office).creatures.find((c) => c.id === 'sonnet')!;
  return {
    ...melo,
    instanceId: `subagent:agent-${n}`,
    look: 'sonnet',
    state: 'working',
    activityState: 'working',
    task: `第 ${n} 件事`,
    project: 'demo',
    startedAtEpochMs: T0,
    subagent: { agentId: `agent-${n}`, agentType: 'Explore', actualModel: 'claude-sonnet-5' },
    ...over,
  };
}

/** Ten live subagents: eight drawn (one of them walking out), two offstage. */
function crowdedWorld(): World {
  const world = createWorld(office);
  for (let n = 1; n <= 9; n++) {
    const c = { ...world.creatures[4], ...subagent(n), key: `subagent:agent-${n}` as const, leaving: n === 9 ? ('done' as const) : null };
    world.creatures.push(c);
  }
  world.offstage = [10, 11].map((n) => ({ snapshot: subagent(n, n === 10 ? { look: 'fable', subagent: { agentId: 'agent-10', agentType: 'code-reviewer', actualModel: 'claude-fable-5-2' } } : {}), walksIn: true }));
  return world;
}

describe('liveSubagents', () => {
  it('lists the drawn ones in arrival order, then the offstage ones; one walking out has left', () => {
    expect(liveSubagents(crowdedWorld()).map((c) => c.instanceId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10, 11].map((n) => `subagent:agent-${n}`));
  });
});

describe('subagentRow', () => {
  it('names it by its look, then its model, type, task, project and how long it has run', () => {
    const [, , , , , , , , vela] = liveSubagents(crowdedWorld());
    expect(subagentRow(vela, T0 + 83_000, nameOf)).toBe('Vela · claude-fable-5-2 · code-reviewer · 第 10 件事 · demo · 已跑 00:01:23');
    expect(subagentRow(subagent(1, { task: null, project: null, startedAtEpochMs: null, subagent: { agentId: 'a', agentType: null, actualModel: null } }), T0, nameOf)).toBe(
      'Melo · model pending · subagent · 工作中',
    );
  });
});

describe('SubagentList', () => {
  function open(world = crowdedWorld()) {
    const shown: LogLine[][] = [];
    const list = new SubagentList(world, nameOf, (lines) => shown.push(lines));
    list.open();
    return { world, list, shown, last: () => shown.at(-1)! };
  }

  it('a click outside closes it (12/10 第 8 點)', () => {
    const t = open();
    expect(dismiss(t.list)).toBe(true);
    expect(t.list.isOpen).toBe(false);
    expect(t.last()).toEqual([]);
  });

  it('opens on the first row, lists every live subagent, and scrolls to the last and no further', () => {
    const t = open();
    expect(t.list.dump()).toEqual({ count: 10, selectedIndex: 0 });
    expect(t.last()[0]).toEqual({ role: 'title', text: '子代理清單（10）' });
    expect(t.last().filter((l) => l.role === 'row' || l.role === 'selected')).toHaveLength(SUBAGENT_ROWS);
    for (let i = 0; i < 12; i++) t.list.handleKey(key('ArrowDown'));
    expect(t.list.dump()).toEqual({ count: 10, selectedIndex: 9 });
    expect(t.last().find((l) => l.role === 'selected')!.text).toContain('第 11 件事');
    t.list.handleKey(key('ArrowUp'));
    expect(t.list.dump()!.selectedIndex).toBe(8);
  });

  it('follows the office while open: a subagent that leaves drops off the list, and the cursor stays on a row', () => {
    const t = open();
    for (let i = 0; i < 9; i++) t.list.handleKey(key('ArrowDown'));
    t.world.offstage = [];
    t.list.refresh(Date.now());
    expect(t.list.dump()).toEqual({ count: 8, selectedIndex: 7 });
    const before = t.shown.length;
    t.list.refresh(Date.now());
    expect(t.shown.length).toBe(before);
  });

  it('closes on Esc, Enter or Space, and shows nothing then', () => {
    for (const k of ['Escape', 'Enter', ' ']) {
      const t = open();
      t.list.handleKey(key(k));
      expect([t.list.isOpen, t.list.dump(), t.last()]).toEqual([false, null, []]);
    }
  });

  it('says so when nobody is left', () => {
    const t = open(createWorld(office));
    expect(t.last().map((l) => l.text)).toContain('現在沒有子代理');
  });
});

describe('opensSubagentList', () => {
  it('opens on Enter or Space beside a door, one press, no modifier', () => {
    expect(opensSubagentList(key('Enter'), true)).toBe(true);
    expect(opensSubagentList(key(' '), true)).toBe(true);
    expect(opensSubagentList(key('Enter'), false)).toBe(false);
    expect(opensSubagentList(key('Enter', { repeat: true }), true)).toBe(false);
    expect(opensSubagentList(key('Enter', { ctrlKey: true }), true)).toBe(false);
  });
});
