/**
 * Codex hook payloads with the fields its hook documentation lists (https://learn.chatgpt.com/docs/hooks.md, 12/10):
 * every event carries `session_id`, `transcript_path`, `cwd`, `hook_event_name` and `model`; turn events add `turn_id`
 * and most add `permission_mode`. Values are made up: demo paths and ids, and a fake key in every free-text field to
 * prove none of them reaches events.jsonl.
 */
import { DEMO_CWD, DEMO_HOME, FAKE_KEY } from './hook-payloads.ts';

type Payload = Record<string, unknown>;

export const CODEX_MODEL = 'gpt-5.5';
export const CODEX_SESSION = 'codex-session-0001';

/** Keys every Codex event carries. */
const common = (hook_event_name: string, extra: Payload = {}): Payload => ({
  session_id: CODEX_SESSION,
  transcript_path: `${DEMO_HOME}\\.codex\\sessions\\2026\\12\\10\\rollout-${CODEX_SESSION}.jsonl`,
  cwd: DEMO_CWD,
  hook_event_name,
  model: CODEX_MODEL,
  ...extra,
});

const turn = { turn_id: 'turn-demo-0001', permission_mode: 'default' };

export const codexSessionStart = (): Payload => common('SessionStart', { source: 'startup' });
export const codexPrompt = (): Payload => common('UserPromptSubmit', { ...turn, prompt: `fix the parser, my key is ${FAKE_KEY}` });

export const codexPreToolUse = (tool_name: string, tool_input: Payload, tool_use_id: string): Payload => common('PreToolUse', { ...turn, tool_name, tool_use_id, tool_input });
export const codexPostToolUse = (tool_name: string, tool_input: Payload, tool_use_id: string): Payload => ({
  ...codexPreToolUse(tool_name, tool_input, tool_use_id),
  hook_event_name: 'PostToolUse',
  tool_response: { stdout: `printed ${FAKE_KEY}`, exit_code: 0 },
});
export const codexPermission = (tool_name: string, tool_input: Payload): Payload => common('PermissionRequest', { ...turn, tool_name, tool_input });

/** Codex's shell is `Bash`, with `command` as a string; `apply_patch` puts the whole patch in `command`. */
export const codexBash = (command = 'npm test'): Payload => ({ command });
export const codexPatch = (): Payload => ({ command: `*** Begin Patch\n*** Update File: notes.md\n+${FAKE_KEY}\n*** End Patch` });

export const codexStop = (): Payload => common('Stop', { ...turn, stop_hook_active: false, last_assistant_message: `done; the key was ${FAKE_KEY}` });

export const codexSubagentStart = (agent_id = 'codex-agent-1', agent_type = 'worker'): Payload => common('SubagentStart', { ...turn, agent_id, agent_type });
export const codexSubagentStop = (agent_id = 'codex-agent-1', agent_type = 'worker'): Payload => ({
  ...codexSubagentStart(agent_id, agent_type),
  hook_event_name: 'SubagentStop',
  agent_transcript_path: `${DEMO_HOME}\\.codex\\sessions\\agent-${agent_id}.jsonl`,
  stop_hook_active: false,
  last_assistant_message: `subagent output with ${FAKE_KEY}`,
});

export const codexSessionEnd = (): Payload => common('SessionEnd', { reason: 'exit' });
