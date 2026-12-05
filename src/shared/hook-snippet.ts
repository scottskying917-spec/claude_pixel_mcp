/**
 * The Claude Code settings fragment that installs the pixel hook. It is printed for the user to paste in by hand:
 * nothing in this repo ever writes a Claude settings file.
 */

/** Every event the office reads (plan-m2 C1). */
export const HOOK_EVENTS = ['SessionStart', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd'] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** Seconds; the hook only appends one line, so this is a ceiling, never a wait (it runs async). */
export const HOOK_TIMEOUT_SEC = 5;

/**
 * Exec form: with `args` present, Claude Code spawns `command` directly with `args` as its argv. No shell parses
 * the paths, so the hook runs the same whether Windows has Git Bash or falls back to PowerShell.
 */
export interface CommandHook {
  type: 'command';
  command: string;
  args: string[];
  /** Claude Code never waits for an async hook (.ai/hook-measurement.md finding 1). */
  async: true;
  timeout: number;
}

/** No `matcher`: every tool and every event. */
export type HookSnippet = { hooks: Record<HookEvent, { hooks: CommandHook[] }[]> };

export function hookSnippet(nodePath: string, scriptPath: string): HookSnippet {
  const hook = (): CommandHook => ({ type: 'command', command: nodePath, args: [scriptPath], async: true, timeout: HOOK_TIMEOUT_SEC });
  return { hooks: Object.fromEntries(HOOK_EVENTS.map((e) => [e, [{ hooks: [hook()] }]])) as HookSnippet['hooks'] };
}
