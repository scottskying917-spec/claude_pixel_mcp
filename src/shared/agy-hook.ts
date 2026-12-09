/**
 * Reads agy's own hook payloads (shapes measured in .ai/agy-hook-measurement.md, agy 1.5.27). Each field is picked by
 * name: the prompt, tool output, file contents, transcripts and commands never reach the line.
 */
import type { PixelAgy, PixelEvent } from './formats.ts';
import { geminiCreatureOf, hasRateLimit429, isVerifyCommand } from './model-detector.ts';
import { plainPhrase } from './plain-text.ts';
import { folderName, redactText } from './redact.ts';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** The terminations that end a run without finishing it. */
const INTERRUPTED: ReadonlySet<string> = new Set(['USER_CANCELED', 'ERROR']);

/** The environment variable the office's model switch sets on the agy it starts as the controller, and its value. */
export const AGY_ROLE_ENV = 'PIXEL_OFFICE_AGY_ROLE';
export const AGY_CONTROLLER_ROLE = 'controller';

/** Who started the agy whose hook runs: Claude Code's Bash tool (`CLAUDECODE=1`), the office as its controller, or both. */
export interface AgyOrigin {
  fromClaude: boolean;
  controller: boolean;
}

/** A model id the line may keep: short, with no spaces or control characters. */
const MODEL_ID = /^[\w.:-]{1,64}$/;

/**
 * Whether the office keeps this event. A turn calls the model many times, so only its first call (invocation 0) starts
 * work; a Stop counts only once agy is fully idle with no continuation. A subagent's conversation reports its tools to
 * its root, but its own turn start and Stop are not the root's. SessionStart and PostInvocation say nothing new.
 */
function kept(event: string, raw: Json): boolean {
  const root = str(raw.rootConversationId);
  const isSubagent = root !== null && root !== raw.conversationId;
  switch (event) {
    case 'PreToolUse':
    case 'PostToolUse':
      return true;
    case 'PreInvocation':
      return !isSubagent && raw.invocationNum === 0;
    case 'Stop':
      return !isSubagent && raw.fullyIdle === true && raw.continuationActive !== true;
    default:
      return false;
  }
}

/** Read from Stop's `terminationReason` and `error`; the error text itself is never kept. */
function stopOutcome(raw: Json): PixelAgy['outcome'] {
  if (hasRateLimit429(str(raw.error) ?? '')) return 'rate_limited';
  return INTERRUPTED.has(str(raw.terminationReason) ?? '') ? 'interrupted' : 'done';
}

/**
 * One agy hook payload to one redacted `events.jsonl` line, or null when it is not agy's (no `hookEventName`,
 * `conversationId` and `modelName`) or is an event the office does not keep. `origin` is recorded as is: from Claude,
 * the line names only the creature Claude's own `agy -p` would put to work, or none.
 */
export function agyPayloadToPixelEvent(raw: unknown, now: Date, homeDir: string, { fromClaude, controller }: AgyOrigin): PixelEvent | null {
  if (!isObject(raw)) return null;
  const event = str(raw.hookEventName);
  const conversation = str(raw.conversationId);
  const model = str(raw.modelName);
  if (event === null || conversation === null || model === null || !kept(event, raw)) return null;
  const call = isObject(raw.toolCall) ? raw.toolCall : null;
  const toolName = call && str(call.name);
  const args = call && isObject(call.args) ? call.args : {};
  // run_command's command line only decides whether it verifies; its own one-line summary is what the card shows.
  const command = toolName === 'run_command' ? str(args.CommandLine) : null;
  const said = toolName === 'run_command' ? str(args.toolSummary) : null;
  const isVerify = command === null ? null : isVerifyCommand(command);
  const phrase = plainPhrase({ event, tool_name: toolName, notification_type: null, is_verify: isVerify, state: null });
  const cwd = str(raw.cwd);
  const creature = geminiCreatureOf(model);
  return {
    v: 2,
    ts: now.toISOString(),
    source: 'hook',
    event,
    // A subagent's conversation reports to its root, so it stays with the same creature.
    session_id: str(raw.rootConversationId) ?? conversation,
    project: cwd && folderName(cwd, homeDir),
    cwd,
    tool_name: toolName,
    tool_use_id: call && str(call.id),
    run_in_background: null,
    detected_model: fromClaude ? creature : (creature ?? 'neon'),
    state: null,
    subagent: null,
    notification_type: null,
    summary: (said && redactText(said, homeDir)) || phrase,
    background_task_id: null,
    background_output_path: null,
    launched_agent_id: null,
    resolved_model: null,
    background_task_ids: null,
    rate_limited: null,
    is_verify: isVerify,
    antigravity: { model: MODEL_ID.test(model) ? model : null, from_claude: fromClaude, controller, outcome: event === 'Stop' ? stopOutcome(raw) : null },
  };
}
