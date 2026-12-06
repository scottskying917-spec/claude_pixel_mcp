import { describe, expect, it } from 'vitest';
import { monitorColorOf } from './monitor.ts';
import { AGENT_STATES, MONITOR_COLORS, type AgentState } from './types.ts';

const TOOL_COLORS = [
  ['Edit', 'blue'],
  ['Write', 'blue'],
  ['MultiEdit', 'blue'],
  ['NotebookEdit', 'blue'],
  ['Bash', 'orange'],
  ['PowerShell', 'orange'],
  ['Read', 'cyan'],
  ['NotebookRead', 'cyan'],
  ['Grep', 'cyan'],
  ['Glob', 'cyan'],
  ['LS', 'cyan'],
  ['Agent', 'purple'],
  ['Task', 'purple'],
] as const;

/** Tools outside the four groups, and a missing tool: the screen is on, in no group's colour. */
const OTHER_TOOLS = ['WebFetch', 'WebSearch', 'AskUserQuestion', 'Skill', 'mcp__github__create_issue', 'constructor', '__proto__', '', null];

describe('monitorColorOf', () => {
  it.each(['idle', 'exhausted'] as const)('is off while %s, whatever the tool', (state) => {
    for (const tool of [...TOOL_COLORS.map(([t]) => t), ...OTHER_TOOLS]) expect(monitorColorOf(state, tool)).toBe('off');
  });

  it('is green while verifying and purple while delegating, over any tool, Bash included', () => {
    for (const tool of [...TOOL_COLORS.map(([t]) => t), ...OTHER_TOOLS]) {
      expect(monitorColorOf('verifying', tool)).toBe('green');
      expect(monitorColorOf('delegating', tool)).toBe('purple');
    }
  });

  it.each(TOOL_COLORS)('working or waiting on the player, %s is %s', (tool, color) => {
    expect(monitorColorOf('working', tool)).toBe(color);
    expect(monitorColorOf('waiting_user', tool)).toBe(color);
  });

  it.each(OTHER_TOOLS)('working or waiting on the player, the tool %j is white', (tool) => {
    expect(monitorColorOf('working', tool)).toBe('white');
    expect(monitorColorOf('waiting_user', tool)).toBe('white');
  });

  it('gives every state a colour from the list', () => {
    for (const state of AGENT_STATES as readonly AgentState[]) expect(MONITOR_COLORS).toContain(monitorColorOf(state, 'Bash'));
    expect(MONITOR_COLORS).toEqual(['off', 'blue', 'orange', 'cyan', 'purple', 'green', 'white']);
  });
});
