/**
 * Claude Code hook payloads with exactly the keys measured in .ai/hook-measurement.md (Claude Code 2.1.336).
 * Values are made up: demo paths, demo ids, and a fake key inside the prompts to prove it never leaks.
 */

export const DEMO_HOME = 'C:\\Users\\demo';
export const DEMO_CWD = 'C:\\Users\\demo\\projects\\demo-office';
export const FAKE_KEY = 'sk-test-secret-1234567890abcdef';
/** What the caller writes in `tool_input.description`: the card shows it as it is, once sanitized. */
export const AGENT_DESCRIPTION = '審查解析器';
/** A description that carries a key and markup: the key must be masked and the markup shown as plain text. */
export const KEYED_DESCRIPTION = `<b>M2.6</b> 用 ${FAKE_KEY} 跑單元測試`;
export const KEYED_DESCRIPTION_SHOWN = '<b>M2.6</b> 用 [REDACTED] 跑單元測試';
/** A raw grok command with a key in it: neither may reach the card or the AI 找我 log (M3). */
export const GROK_COMMAND = `grok -p "what do people say about the demo office" --api-key ${FAKE_KEY}`;

type Payload = Record<string, unknown>;

/** Keys every event carries. */
const common = (hook_event_name: string, session_id = 'demo-session-0001'): Payload => ({
  session_id,
  transcript_path: `${DEMO_HOME}\\.claude\\projects\\demo-office\\${session_id}.jsonl`,
  cwd: DEMO_CWD,
  prompt_id: 'prompt-demo-0001',
  permission_mode: 'default',
  effort: 'high',
  hook_event_name,
});

/** Tool calls made by a subagent carry its `agent_id` and `agent_type`; the main agent's do not. */
export interface Caller {
  agent_id: string;
  agent_type: string;
}

export const preToolUse = (tool_name: string, tool_input: Payload, tool_use_id: string, caller?: Caller): Payload => ({
  ...common('PreToolUse'),
  ...caller,
  tool_name,
  tool_input,
  tool_use_id,
});

export const postToolUse = (tool_name: string, tool_input: Payload, tool_use_id: string, tool_response: unknown, caller?: Caller): Payload => ({
  ...preToolUse(tool_name, tool_input, tool_use_id, caller),
  hook_event_name: 'PostToolUse',
  duration_ms: 1234,
  tool_response,
});

export const bashOutput = (stdout = 'ok', stderr = ''): Payload => ({ stdout, stderr, interrupted: false, isImage: false, noOutputExpected: false });

/** A `run_in_background: true` Bash call: PostToolUse comes right away with the task id and output file. */
export const bashBackgroundLaunched = (backgroundTaskId: string): Payload => ({
  ...bashOutput(''),
  backgroundTaskId,
  backgroundOutputPath: `${DEMO_HOME}\\AppData\\Local\\Temp\\claude\\tasks\\${backgroundTaskId}.output`,
});

export const agentInput = (subagent_type: string, model?: string, description = AGENT_DESCRIPTION): Payload => ({
  description,
  prompt: `Read ${DEMO_HOME}\\secret-plan.md and use ${FAKE_KEY}`,
  subagent_type,
  ...(model ? { model } : {}),
});

/** PostToolUse(Agent) right after an async launch: the model the subagent really runs is `resolvedModel`. */
export const agentLaunched = (agentId: string, resolvedModel: string, description = AGENT_DESCRIPTION): Payload => ({
  isAsync: true,
  status: 'async_launched',
  agentId,
  description,
  resolvedModel,
  prompt: `Read ${DEMO_HOME}\\secret-plan.md and use ${FAKE_KEY}`,
  outputFile: `${DEMO_HOME}\\AppData\\Local\\Temp\\claude\\agents\\${agentId}.output`,
  canReadOutputFile: true,
  canContinueAgent: true,
});

/** Arrives just before PostToolUse(Agent), with no model. */
export const subagentStart = (agent_id: string, agent_type: string): Payload => ({ ...common('SubagentStart'), agent_id, agent_type });

export interface BackgroundTask {
  id: string;
  type: string;
  status: string;
  description: string;
  agent_type?: string;
}

export const backgroundTask = (id: string, type = 'bash'): BackgroundTask => ({ id, type, status: 'running', description: 'demo job' });

export const subagentStop = (agent_id: string, agent_type: string, background_tasks: BackgroundTask[] = []): Payload => ({
  ...common('SubagentStop'),
  agent_id,
  agent_type,
  agent_transcript_path: `${DEMO_HOME}\\.claude\\projects\\demo-office\\agent-${agent_id}.jsonl`,
  last_assistant_message: `Done. The key was ${FAKE_KEY}`,
  stop_hook_active: false,
  background_tasks,
  session_crons: [],
});

export const stop = (background_tasks: BackgroundTask[] = [], session_id?: string): Payload => ({
  ...common('Stop', session_id),
  last_assistant_message: `All done. The key was ${FAKE_KEY}`,
  stop_hook_active: false,
  background_tasks,
  session_crons: [],
});

export const notification = (notification_type: string): Payload => ({
  ...common('Notification'),
  message: 'Claude needs your permission to use Bash',
  title: 'Claude Code',
  notification_type,
});

export const permissionRequest = (tool_name: string, tool_input: Payload): Payload => ({
  ...common('PermissionRequest'),
  tool_name,
  tool_input,
  permission_suggestions: [],
});

export const sessionStart = (): Payload => ({ ...common('SessionStart'), source: 'startup' });
export const sessionEnd = (): Payload => ({ ...common('SessionEnd'), reason: 'other' });
