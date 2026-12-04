/**
 * The Claude Code settings fragment that installs the pixel hook. It is printed for the user to paste in by hand:
 * nothing in this repo ever writes a Claude settings file.
 */

/** Every event the office reads (plan-m2 C1). */
export const HOOK_EVENTS = ['SessionStart', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd'] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** Seconds; the hook only appends one line, so this is a ceiling, never a wait (it runs async). */
export const HOOK_TIMEOUT_SEC = 5;

export interface CommandHook {
  type: 'command';
  command: string;
  /** Claude Code never waits for an async hook (.ai/hook-measurement.md finding 1). */
  async: true;
  timeout: number;
}

/** No `matcher`: every tool and every event. */
export type HookSnippet = { hooks: Record<HookEvent, { hooks: CommandHook[] }[]> };

/**
 * One word for the shell Claude Code runs hooks in (Git Bash on Windows): a Windows path gets forward slashes,
 * then the word is double-quoted with bash's specials inside double quotes escaped.
 */
export function shellWord(path: string): string {
  const windows = /^[a-z]:[\\/]/i.test(path) || path.startsWith('\\\\');
  const word = windows ? path.replaceAll('\\', '/') : path;
  return `"${word.replace(/[$`"\\]/g, '\\$&')}"`;
}

export const hookCommand = (nodePath: string, scriptPath: string) => `${shellWord(nodePath)} ${shellWord(scriptPath)}`;

export function hookSnippet(nodePath: string, scriptPath: string): HookSnippet {
  const hook: CommandHook = { type: 'command', command: hookCommand(nodePath, scriptPath), async: true, timeout: HOOK_TIMEOUT_SEC };
  return { hooks: Object.fromEntries(HOOK_EVENTS.map((e) => [e, [{ hooks: [{ ...hook }] }]])) as HookSnippet['hooks'] };
}
