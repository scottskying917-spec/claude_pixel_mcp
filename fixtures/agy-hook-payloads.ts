/**
 * agy hook payloads with exactly the keys measured in .ai/agy-hook-measurement.md (agy 1.5.27). Values are made up: a
 * demo home, demo UUIDs, and a fake key inside the prompt, tool output and file contents to prove it never leaks.
 */
import { DEMO_CWD, DEMO_HOME, FAKE_KEY } from './hook-payloads.ts';

export const AGY_CONVERSATION = '00000000-0000-4000-8000-00000000a9e1';
/** An agy subagent's own conversation, reporting to AGY_CONVERSATION. */
export const AGY_SUB_CONVERSATION = '00000000-0000-4000-8000-00000000a9e2';
export const AGY_MODEL = 'gemini-4-neon-low';
/** The one-line summary agy writes for a run_command call; the card shows it. */
export const AGY_SUMMARY = '執行單元測試';

type Payload = Record<string, unknown>;

export interface AgyOptions {
  model?: string;
  conversationId?: string;
  rootConversationId?: string;
}

/** Keys every event carries. */
const common = (hookEventName: string, { model = AGY_MODEL, conversationId = AGY_CONVERSATION, rootConversationId = AGY_CONVERSATION }: AgyOptions = {}): Payload => ({
  hookEventName,
  conversationId,
  rootConversationId,
  modelName: model,
  cwd: DEMO_CWD,
  workspacePaths: [DEMO_CWD],
  transcriptPath: `${DEMO_HOME}\\.gemini\\antigravity-cli\\brain\\${conversationId}\\transcript.jsonl`,
  artifactDirectoryPath: `${DEMO_HOME}\\.gemini\\antigravity-cli\\brain\\${conversationId}`,
  lastUserInput: `/plan read ${DEMO_HOME}\\secret-plan.md and use ${FAKE_KEY}`,
});

export interface AgyToolCall {
  id: string;
  name: string;
  args: Payload;
}

export const readFile = (id: string): AgyToolCall => ({ id, name: 'read_file', args: { Path: `${DEMO_CWD}\\README.md` } });

/** `Content` is the whole file: never recorded. */
export const writeFile = (id: string): AgyToolCall => ({
  id,
  name: 'write_file',
  args: {
    Path: `${DEMO_CWD}\\plan.md`,
    Content: `# plan\nkey: ${FAKE_KEY}\n`,
    Overwrite: true,
    ArtifactMetadata: { Summary: `plan with ${FAKE_KEY}`, RequestFeedback: false, UserFacing: true },
  },
});

export const editFile = (id: string): AgyToolCall => ({
  id,
  name: 'edit_file',
  args: { Path: `${DEMO_CWD}\\config.ts`, Target: `const key = '${FAKE_KEY}';`, Replacement: `const key = process.env.KEY; // was ${FAKE_KEY}` },
});

/** `CommandLine` only decides whether the call verifies; `toolSummary` is the card's text. */
export const runCommand = (id: string, CommandLine = `npm test -- --token ${FAKE_KEY}`, toolSummary = AGY_SUMMARY): AgyToolCall => ({
  id,
  name: 'run_command',
  args: { CommandLine, toolSummary, WaitMsBeforeAsync: 5000 },
});

export const invokeSubagent = (id: string): AgyToolCall => ({
  id,
  name: 'invoke_subagent',
  args: { Prompt: `Read ${DEMO_HOME}\\secret-plan.md and use ${FAKE_KEY}`, Role: 'researcher', TypeName: 'general' },
});

export const searchWeb = (id: string): AgyToolCall => ({ id, name: 'search_web', args: { query: 'demo office hooks' } });

export const agySessionStart = (o?: AgyOptions): Payload => common('SessionStart', o);

export const agyPreInvocation = (invocationNum: number, initialNumSteps = 1, o?: AgyOptions): Payload => ({
  ...common('PreInvocation', o),
  invocationNum,
  initialNumSteps,
});

export const agyPostInvocation = (invocationNum: number, initialNumSteps = 1, o?: AgyOptions): Payload => ({
  ...agyPreInvocation(invocationNum, initialNumSteps, o),
  hookEventName: 'PostInvocation',
});

export const agyPreToolUse = (toolCall: AgyToolCall, stepIdx = 2, o?: AgyOptions): Payload => ({ ...common('PreToolUse', o), toolCall, stepIdx });

/** `result` is the tool's output: never recorded. `error` is empty on success. */
export const agyPostToolUse = (toolCall: AgyToolCall, error = '', stepIdx = 2, o?: AgyOptions): Payload => ({
  ...agyPreToolUse(toolCall, stepIdx, o),
  hookEventName: 'PostToolUse',
  error,
  result: `output with ${FAKE_KEY} from ${DEMO_HOME}\\secret-plan.md`,
});

export interface AgyStopFields {
  terminationReason?: string;
  fullyIdle?: boolean;
  continuationActive?: boolean;
  error?: string;
  executionNum?: number;
}

export const agyStop = (
  { terminationReason = 'NO_TOOL_CALL', fullyIdle = true, continuationActive = false, error = '', executionNum = 0 }: AgyStopFields = {},
  o?: AgyOptions,
): Payload => ({ ...common('Stop', o), executionNum, terminationReason, fullyIdle, continuationActive, error });
