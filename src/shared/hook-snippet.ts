/**
 * The Claude Code settings fragment that installs the pixel hook, and the agy hooks.json that does the same for agy.
 * The one-click setup (src/shared/setup.ts) merges them into the user's settings, only after the user confirms it in
 * the office's window; they are also printed for a user who would rather paste them in by hand.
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
 * hook cannot set ELECTRON_RUN_AS_NODE.
 */
export const packagedHookSnippet = (execPath: string): HookSnippet => hookSnippet(execPath, ['--hook']);

// ---- agy (.ai/agy-hook-measurement.md) ----

/**
 * The agy events the office reads. agy waits for each hook (about 0.1 s for `--hook`), so only these are registered:
 * SessionStart and PostInvocation would add a wait and change nothing.
 */
export const AGY_HOOK_EVENTS = ['PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop'] as const;
/** The tool events take a matcher; `*` is every tool. */
const AGY_TOOL_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse']);
/** The name of the office's block in agy's hooks.json. */
export const AGY_HOOK_NAME = 'pixel-office';

export interface AgyCommandHook {
  type: 'command';
  /** One command line: agy takes no args array. */
  command: string;
  timeout: number;
}

type AgyHookEntry = AgyCommandHook | { matcher: '*'; hooks: AgyCommandHook[] };
/** The whole content of an agy `hooks.json` holding only the office's block. */
export type AgyHookSnippet = Record<typeof AGY_HOOK_NAME, Record<(typeof AGY_HOOK_EVENTS)[number], AgyHookEntry[]>>;

/**
 * One command line for agy, which runs it as `cmd /s /c "<line>"` (measured, agy 1.5.27): every part in double quotes,
 * so spaces, `&`, `^`, `(`, `)`, `|`, `<` and `>` stay literal. cmd cannot quote a `"`, and expands `%NAME%` even
 * inside quotes, so a part holding either throws.
 */
export function agyCommandLine(command: string, args: readonly string[]): string {
  const parts = [command, ...args];
  if (parts.some((part) => /["%]/.test(part))) throw new Error('the hook\'s path holds " or %, which agy\'s command line cannot carry');
  return parts.map((part) => `"${part}"`).join(' ');
}

/** `commandLine` as agy will run it for every office event. */
export function agyHookSnippet(commandLine: string): AgyHookSnippet {
  const hook = (): AgyCommandHook => ({ type: 'command', command: commandLine, timeout: HOOK_TIMEOUT_SEC });
  const entry = (event: string): AgyHookEntry => (AGY_TOOL_EVENTS.has(event) ? { matcher: '*', hooks: [hook()] } : hook());
  return { [AGY_HOOK_NAME]: Object.fromEntries(AGY_HOOK_EVENTS.map((e) => [e, [entry(e)]])) } as AgyHookSnippet;
}

/** The installed app's agy hook, `"<exe>" --hook`. */
export const packagedAgyHookSnippet = (execPath: string): AgyHookSnippet => agyHookSnippet(agyCommandLine(execPath, ['--hook']));
