/**
 * Reads Claude Code hook payloads (shapes measured in .ai/hook-measurement.md) and Bash commands:
 * who does the work, whether a command verifies, and whether a delegate hit its rate limit.
 */
import type { PixelEvent } from './formats.ts';
import { APPROVAL_PHRASE, DESCRIPTION_TOOLS, TOOL_GROUPS, plainPhrase } from './plain-text.ts';
import { folderName, redactHome, redactText } from './redact.ts';
import { isPrintFlag, program, simpleCommands, type ShellWord } from './shell.ts';
import type { DelegateModel, ModelId } from './types.ts';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export const BASH_TOOLS: ReadonlySet<string> = new Set(TOOL_GROUPS.shell);
/** `Task` is the Agent tool's old name. */
export const AGENT_TOOLS: ReadonlySet<string> = new Set(TOOL_GROUPS.agent);
/** The events whose tool input may carry the caller's description; any other event shows its fixed phrase. */
const TOOL_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse', 'PermissionRequest']);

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
 * The Gemini creature an agy model runs as: Hydrogen for `*hydrogen*`; Neon for `*neon*`, and for `*carbon*`, whose work
 * lands on Neon's desk in Carbon's look (12/9 第 3 點); none for any other model.
 */
export function geminiCreatureOf(model: string): 'neon' | 'hydrogen' | null {
  const id = model.toLowerCase();
  if (id.includes('hydrogen')) return 'hydrogen';
  if (id.includes('neon') || id.includes('carbon')) return 'neon';
  return null;
}

/** A model id an events.jsonl line may keep: short, with no spaces or control characters. */
export const isPlainModelId = (model: string): boolean => /^[\w.:-]{1,64}$/.test(model);

const DELEGATE_MODEL_ID = /^(?:gemini|claude)-[a-z0-9]+(?:[.-][a-z0-9]+){0,6}$/i;
const DELEGATE_MODEL_MAX_CHARS = 48;

/**
 * The `--model` of a delegate command as events.jsonl keeps it, or null: only a model id's shape (`gemini-4-neon-high`)
 * passes, never a path, a key or other text the user typed there.
 */
export function delegateModelId(model: string): string | null {
  if (model.length > DELEGATE_MODEL_MAX_CHARS || !DELEGATE_MODEL_ID.test(model)) return null;
  return redactText(model, '', DELEGATE_MODEL_MAX_CHARS) === model ? model : null;
}

/**
 * The creature a Bash command hands work to, and the model it names when that has a model id's shape: `agy -p` is Neon unless
 * its `--model` names Hydrogen or Carbon (another `--model` is not Gemini work), and `grok -p` is Grok. `agy usage`
 * and `grok usage` are not work.
 */
export function detectDelegate(command: string): { creature: DelegateModel; model: string | null } | null {
  for (const words of simpleCommands(command)) {
    const { name, args: argWords } = program(words);
    const args = texts(argWords);
    if (!args.some(isPrintFlag)) continue;
    if (name === 'grok') return { creature: 'grok', model: null };
    if (name !== 'agy') continue;
    const model = optionValue(args, '--model', '-m');
    const creature = geminiCreatureOf(model ?? 'gemini-4-neon');
    if (creature) return { creature, model: model === null ? null : delegateModelId(model) };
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

/**
 * What the card says: the caller's own description for the tools that take one, else the fixed phrase. A permission
 * request says it waits for approval of that description.
 */
function plainSummary(event: string, toolName: string | null, input: Json, response: unknown, phrase: string, homeDir: string): string {
  if (toolName === null || !DESCRIPTION_TOOLS.has(toolName) || !TOOL_EVENTS.has(event)) return phrase;
  // PostToolUse(Agent) repeats the description in its launch response; no other response is read.
  const launch = event === 'PostToolUse' && AGENT_TOOLS.has(toolName) && isObject(response) ? str(response.description) : null;
  const shown = [str(input.description), launch].map((said) => (said === null ? '' : redactText(said, homeDir))).find((s) => s !== '') ?? '';
  if (shown === '') return phrase;
  return event === 'PermissionRequest' ? redactText(`${APPROVAL_PHRASE}：${shown}`, homeDir) : shown;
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
  const delegated = command === null ? null : detectDelegate(command);
  const delegate = delegated?.creature ?? null;
  const agentId = str(raw.agent_id);
  const caller: ModelId = agentId ? 'sonnet' : 'opus';
  const lifecycle = event === 'SubagentStart' || event === 'SubagentStop';
  const posted = event === 'PostToolUse' && isObject(response) ? response : null;
  const bash = isBash ? posted : null;
  // Only the measured async launch names a subagent still to come; any other Agent response is unverified.
  const launch = isAgent && posted?.status === 'async_launched' ? posted : null;
  const outputPath = bash && str(bash.backgroundOutputPath);
  const cwd = str(raw.cwd);
  const notificationType = str(raw.notification_type);
  // Skill verifies by name; its input is never kept, so this is decided here.
  const isVerify = command !== null ? isVerifyCommand(command) : toolName === 'Skill' ? /verif/i.test(str(input.skill) ?? '') : null;
  const phrase = plainPhrase({ event, tool_name: toolName, notification_type: notificationType, is_verify: isVerify, state: null });
  return {
    v: 2,
    ts: now.toISOString(),
    source: 'hook',
    event,
    session_id: str(raw.session_id),
    project: cwd && folderName(cwd, homeDir),
    cwd,
    tool_name: toolName,
    tool_use_id: str(raw.tool_use_id),
    run_in_background: isBash ? input.run_in_background === true : null,
    detected_model: delegate ?? (isAgent || lifecycle ? 'sonnet' : caller),
    delegate_model: delegated?.model ?? null,
    state: null,
    subagent: agentId ? { agent_id: agentId, agent_type: str(raw.agent_type), model: null } : null,
    notification_type: notificationType,
    summary: plainSummary(event, toolName, input, response, phrase, homeDir),
    background_task_id: bash && str(bash.backgroundTaskId),
    background_output_path: outputPath && redactHome(outputPath, homeDir),
    launched_agent_id: launch && str(launch.agentId),
    resolved_model: launch && str(launch.resolvedModel),
    background_task_ids: Array.isArray(raw.background_tasks) ? raw.background_tasks.flatMap((t) => (isObject(t) && str(t.id) ? [t.id as string] : [])) : null,
    rate_limited: event === 'PostToolUse' && delegate ? hasRateLimit429(response) : null,
    is_verify: isVerify,
    antigravity: null,
    codex: null,
  };
}
