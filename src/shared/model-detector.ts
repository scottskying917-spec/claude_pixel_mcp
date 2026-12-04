/**
 * Reads Claude Code hook payloads (shapes measured in .ai/hook-measurement.md) and Bash commands:
 * who does the work, whether a command verifies, and whether a delegate hit its rate limit.
 */
import type { PixelEvent } from './formats.ts';
import { redactCommand, redactHome, redactText } from './redact.ts';
import { isPrintFlag, program, simpleCommands, type ShellWord } from './shell.ts';
import type { DelegateModel, ModelId } from './types.ts';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export const BASH_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell']);
/** `Task` is the Agent tool's old name. */
export const AGENT_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task']);

// ---- Commands ----

const texts = (words: readonly ShellWord[]) => words.map((w) => w.text);

function optionValue(args: readonly string[], ...names: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    if (names.includes(args[i])) return args[i + 1] ?? null;
    const inline = names.find((n) => args[i].startsWith(`${n}=`));
    if (inline) return args[i].slice(inline.length + 1);
  }
  return null;
}

/**
 * The creature a Bash command hands work to: `agy -p` is Neon unless its `--model` names Hydrogen
 * (another `--model` is not Gemini work), and `grok -p` is Grok. `agy usage` and `grok usage` are not work.
 */
export function detectDelegate(command: string): DelegateModel | null {
  for (const words of simpleCommands(command)) {
    const { name, args: argWords } = program(words);
    const args = texts(argWords);
    if (!args.some(isPrintFlag)) continue;
    if (name === 'grok') return 'grok';
    if (name !== 'agy') continue;
    const model = (optionValue(args, '--model', '-m') ?? 'gemini-4-neon').toLowerCase();
    if (model.includes('hydrogen')) return 'hydrogen';
    if (model.includes('neon')) return 'neon';
  }
  return null;
}

const TEST_TOOLS = new Set(['vitest', 'jest', 'playwright', 'pytest', 'tsc', 'eslint', 'mocha']);
const VERIFY_SCRIPT = /^(test|t|e2e|lint|build|verify|typecheck|check)(:|$)/;
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

/** Tests, builds, type checks, linters, and verify scripts such as verify-pixel-office's drive.ts. */
export function isVerifyCommand(command: string): boolean {
  return simpleCommands(command).some((words) => {
    const { name, args: argWords } = program(words);
    const args = texts(argWords);
    if (TEST_TOOLS.has(name)) return true;
    if (PACKAGE_MANAGERS.has(name)) {
      const script = args[0] === 'run' || args[0] === 'run-script' ? args[1] : args[0];
      return script !== undefined && VERIFY_SCRIPT.test(script);
    }
    if (name === 'cargo' || name === 'go') return args[0] === 'test';
    if (name === 'node' || name === 'python' || name === 'python3' || name === 'py') {
      return args.some((a) => /verify/i.test(a)) || (args[0] === '-m' && TEST_TOOLS.has(args[1]));
    }
    return false;
  });
}

const RATE_LIMIT = /\b429\b|rate[ _-]?limit|too many requests|resource[ _]exhausted|quota exceeded/i;

/** Whether a Bash tool_response (`{stdout, stderr, ...}`) or a plain string reports HTTP 429 or a rate limit. */
export function hasRateLimit429(toolResponse: unknown): boolean {
  const text = isObject(toolResponse)
    ? [toolResponse.stdout, toolResponse.stderr].filter((s) => typeof s === 'string').join('\n')
    : typeof toolResponse === 'string'
      ? toolResponse
      : '';
  return RATE_LIMIT.test(text);
}

// ---- Hook payloads ----

/** tool_input keys worth showing for non-Bash tools, most telling first. Never `prompt` or `description`. */
const PREVIEW_KEYS = ['file_path', 'notebook_path', 'path', 'pattern', 'url', 'skill', 'subagent_type'] as const;

function commandPreview(toolName: string | null, input: Json, homeDir: string): string | null {
  if (toolName === null) return null;
  if (BASH_TOOLS.has(toolName)) {
    const command = str(input.command);
    return command && redactCommand(command, homeDir);
  }
  const value = PREVIEW_KEYS.map((k) => str(input[k])).find((v) => v !== null);
  return value ? redactText(value, homeDir) : null;
}

/** A short line built only from names and redacted previews: no prompt, message, or assistant text. */
function summarize(event: string, toolName: string | null, preview: string | null, raw: Json, homeDir: string): string {
  const tagged = (label: string, detail: string | null) => redactText(detail ? `${label}: ${detail}` : label, homeDir);
  switch (event) {
    case 'PreToolUse':
    case 'PostToolUse':
      return tagged(toolName ?? 'tool', preview);
    case 'PermissionRequest':
      return tagged('Permission needed', toolName);
    case 'Notification':
      return tagged('Notification', str(raw.notification_type));
    case 'SubagentStart':
      return tagged('Subagent started', str(raw.agent_type));
    case 'SubagentStop':
      return tagged('Subagent finished', str(raw.agent_type));
    case 'Stop':
      return 'Turn finished';
    case 'SessionStart':
      return tagged('Session started', str(raw.source));
    case 'SessionEnd':
      return tagged('Session ended', str(raw.reason));
    default:
      return redactText(event, homeDir);
  }
}

/** The last folder of `cwd`, read after folding the home dir, so the home folder itself shows as `~`. */
function projectName(cwd: string, homeDir: string): string {
  return redactHome(cwd, homeDir).split(/[\\/]+/).filter(Boolean).at(-1) ?? cwd;
}

/**
 * One raw hook payload (parsed stdin JSON) to one redacted `events.jsonl` line, or null when it is not a hook payload.
 * `detected_model` is the creature doing the work: the delegate for `agy -p`/`grok -p`, `sonnet` for the Agent tool
 * and subagent lifecycle events, otherwise the caller (`sonnet` when the payload carries `agent_id`, else `opus`).
 */
export function hookPayloadToPixelEvent(raw: unknown, now: Date, homeDir: string): PixelEvent | null {
  if (!isObject(raw)) return null;
  const event = str(raw.hook_event_name);
  if (event === null) return null;
  const toolName = str(raw.tool_name);
  const input = isObject(raw.tool_input) ? raw.tool_input : {};
  const response = raw.tool_response;
  const isBash = toolName !== null && BASH_TOOLS.has(toolName);
  const isAgent = toolName !== null && AGENT_TOOLS.has(toolName);
  const command = isBash ? str(input.command) : null;
  const delegate = command === null ? null : detectDelegate(command);
  const agentId = str(raw.agent_id);
  const caller: ModelId = agentId ? 'sonnet' : 'opus';
  const lifecycle = event === 'SubagentStart' || event === 'SubagentStop';
  const posted = event === 'PostToolUse' && isObject(response) ? response : null;
  const bash = isBash ? posted : null;
  // Only the measured async launch names a subagent still to come; any other Agent response is unverified.
  const launch = isAgent && posted?.status === 'async_launched' ? posted : null;
  const outputPath = bash && str(bash.backgroundOutputPath);
  const cwd = str(raw.cwd);
  const preview = commandPreview(toolName, input, homeDir);
  return {
    v: 1,
    ts: now.toISOString(),
    source: 'hook',
    event,
    session_id: str(raw.session_id),
    project: cwd && projectName(cwd, homeDir),
    cwd,
    tool_name: toolName,
    tool_use_id: str(raw.tool_use_id),
    run_in_background: isBash ? input.run_in_background === true : null,
    command_preview: preview,
    detected_model: delegate ?? (isAgent || lifecycle ? 'sonnet' : caller),
    state: null,
    subagent: agentId ? { agent_id: agentId, agent_type: str(raw.agent_type), model: null } : null,
    notification_type: str(raw.notification_type),
    summary: summarize(event, toolName, preview, raw, homeDir),
    background_task_id: bash && str(bash.backgroundTaskId),
    background_output_path: outputPath && redactHome(outputPath, homeDir),
    launched_agent_id: launch && str(launch.agentId),
    resolved_model: launch && str(launch.resolvedModel),
    background_task_ids: Array.isArray(raw.background_tasks) ? raw.background_tasks.flatMap((t) => (isObject(t) && str(t.id) ? [t.id as string] : [])) : null,
    rate_limited: event === 'PostToolUse' && delegate ? hasRateLimit429(response) : null,
    is_verify: command === null ? null : isVerifyCommand(command),
  };
}
