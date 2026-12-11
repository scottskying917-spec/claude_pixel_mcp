/**
 * The Claude Code settings fragment that installs the pixel hook, and the agy hooks.json that does the same for agy.
 * The one-click setup (src/shared/setup.ts) merges them into the user's settings, only after the user confirms it in
 * the office's window; they are also printed for a user who would rather paste them in by hand.
 */

/** Every event the office reads (plan-m2 C1). */
export const HOOK_EVENTS = ['SessionStart', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd'] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/**
 * Seconds; the hook only appends one line, so this is a ceiling, never a wait (it runs async). The hook itself gives
 * an event up after `HOOK_WAIT_MS` (src/hook/record-hook.ts), long before this.
 */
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
 * hook cannot set ELECTRON_RUN_AS_NODE. The app's entry (src/main/boot.ts) runs it without loading the app.
 */
export const packagedHookSnippet = (execPath: string): HookSnippet => hookSnippet(execPath, ['--hook']);

// ---- agy (.ai/agy-hook-measurement.md) ----

/**
 * The agy events the office reads. agy waits for each hook (about 0.06 s for `--hook` since 12/11, 0.075 s before, and 0.2 s at the longest), so only these are registered:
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

// ---- Codex (12/10 第 6 點, https://learn.chatgpt.com/docs/hooks.md) ----

/** The Codex events the office reads. Codex has no Notification; its prompt starts the turn. */
export const CODEX_HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Stop', 'SubagentStart', 'SubagentStop', 'SessionEnd'] as const;
/** The tool events take a `matcher`, a regex on `tool_name`; the others ignore one, so theirs is left out. */
const CODEX_TOOL_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse', 'PermissionRequest']);
/** Codex runs SessionEnd in the foreground whatever `async` says, for at most 3 seconds. */
const CODEX_SESSION_END_TIMEOUT_SEC = 3;

/**
 * The file Codex's hook command runs, in the office's own folder. Codex's documentation does not say which shell runs a
 * hook on Windows, nor how it quotes, so the command is this file's bare path, which needs no quotes in any shell.
 */
export const CODEX_SHIM_NAME = 'pixel-office-codex-hook.cmd';

/** The shim's text, written with CRLF as cmd expects: `<exe> --hook --codex`, the exe quoted. */
export const codexShimText = (exe: string): string => `@"${exe}" --hook --codex\r\n`;

export interface CodexCommandHook {
  type: 'command';
  command: string;
  timeout: number;
  /** Codex never waits for an async hook; SessionEnd has none, since Codex runs it in the foreground anyway. */
  async?: true;
}

export interface CodexHookGroup {
  matcher?: '.*';
  hooks: CodexCommandHook[];
}

/** The office's group for one Codex event, running `command` (the shim's path). */
export function codexHookGroup(event: string, command: string): CodexHookGroup {
  const hook: CodexCommandHook =
    event === 'SessionEnd' ? { type: 'command', command, timeout: CODEX_SESSION_END_TIMEOUT_SEC } : { type: 'command', command, timeout: HOOK_TIMEOUT_SEC, async: true };
  return CODEX_TOOL_EVENTS.has(event) ? { matcher: '.*', hooks: [hook] } : { hooks: [hook] };
}
