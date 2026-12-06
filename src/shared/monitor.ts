/** The monitor on each desk glows with what its creature is doing (M4 D2). */
import { toolGroupOf, type ToolGroup } from './plain-text.ts';
import type { AgentState, MonitorColor } from './types.ts';

/**
 * A state that decides the colour whatever the tool. Verifying and delegating both usually run through Bash (a test
 * command, `agy -p`, `grok -p`), so they win over it; null leaves the colour to the tool.
 */
const STATE_COLOR: Readonly<Record<AgentState, MonitorColor | null>> = {
  idle: 'off',
  exhausted: 'off',
  verifying: 'green',
  delegating: 'purple',
  working: null,
  waiting_user: null,
};

/** Groups with no colour of their own leave the screen plain white. */
const GROUP_COLOR: Readonly<Record<ToolGroup, MonitorColor>> = {
  edit: 'blue',
  shell: 'orange',
  read: 'cyan',
  search: 'cyan',
  agent: 'purple',
  web: 'white',
  ask: 'white',
};

export function monitorColorOf(state: AgentState, toolName: string | null): MonitorColor {
  const group = toolGroupOf(toolName);
  return STATE_COLOR[state] ?? (group === null ? 'white' : GROUP_COLOR[group]);
}
