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

/** `command` and `args` as Claude Code will spawn them: `node <script>` in a checkout, `<exe> --hook` installed. */
export function hookSnippet(command: string, args: readonly string[]): HookSnippet {
  const hook = (): CommandHook => ({ type: 'command', command, args: [...args], async: true, timeout: HOOK_TIMEOUT_SEC });
  return { hooks: Object.fromEntries(HOOK_EVENTS.map((e) => [e, [{ hooks: [hook()] }]])) as HookSnippet['hooks'] };
}

/**
 * The installed app runs the hook itself, `<exe> --hook` (M6 D4): it may have no node, and Claude Code's command
 * hook cannot set ELECTRON_RUN_AS_NODE. A portable build gets none: its exe lives in a temp folder that goes away.
 */
export function packagedHookSnippet(execPath: string, portable: boolean): HookSnippet | null {
  return portable ? null : hookSnippet(execPath, ['--hook']);
}
