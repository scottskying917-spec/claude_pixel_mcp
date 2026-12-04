/**
 * On-disk formats the office reads, copied from docs/data-sources.md section 1, plus the
 * `events.jsonl` line format. Parsers check only what a reader relies on and throw FormatError.
 */
import { AGENT_STATES, MODEL_IDS, type AgentState, type ModelId } from './types.ts';

export class FormatError extends Error {}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** ISO 8601 date-time with a zone (`Z` or `+08:00`); seconds optional, as STATE.md lines omit them. `Date.parse` alone takes '1' or 'May 1'. */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
export const isIsoDate = (v: unknown): v is string => typeof v === 'string' && ISO_DATE_TIME.test(v) && !Number.isNaN(Date.parse(v));
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === 'string';

function parseJsonObject(text: string, what: string): Json {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new FormatError(`${what}: not JSON (${(error as Error).message})`);
  }
  if (!isObject(value)) throw new FormatError(`${what}: expected a JSON object`);
  return value;
}

// ---- Claude statusline: ~/.claude/statusline-state.json ----

export interface StatuslineWindow {
  /** Percent already used, 0..100. */
  used_percentage: number;
  /** Unix seconds, not ISO. */
  resets_at: number;
}

export interface StatuslineState {
  updated_at: string;
  model?: string;
  rate_limits: { five_hour?: StatuslineWindow; seven_day?: StatuslineWindow };
}

export function parseStatusline(text: string): StatuslineState {
  const raw = parseJsonObject(text, 'statusline');
  if (!isIsoDate(raw.updated_at)) throw new FormatError('statusline: updated_at is not an ISO date');
  if (!isObject(raw.rate_limits)) throw new FormatError('statusline: rate_limits missing');
  for (const key of ['five_hour', 'seven_day'] as const) {
    const window = raw.rate_limits[key];
    if (window === undefined) continue;
    if (!isObject(window) || !isFiniteNumber(window.used_percentage) || !isFiniteNumber(window.resets_at)) {
      throw new FormatError(`statusline: rate_limits.${key} needs numeric used_percentage and resets_at`);
    }
  }
  return raw as unknown as StatuslineState;
}

// ---- agy usage: `agy usage --json` ----

export interface AgyBucket {
  id: string;
  window: string;
  /** Fraction left, 0..1 (the opposite direction of Claude's used %). */
  remaining_fraction: number;
  /** ISO UTC. 1970 means the group was never used. */
  reset_time: string;
}

export interface AgyGroup {
  name: string;
  /** Lists the models in the group. Match models here, never on `name`. */
  description: string;
  buckets: AgyBucket[];
}

export interface AgyUsage {
  status: string;
  command: { name: string; data: { groups: AgyGroup[] } };
}

export function parseAgyUsage(text: string): AgyUsage {
  const raw = parseJsonObject(text, 'agy usage');
  const command = raw.command;
  const groups = isObject(command) && isObject(command.data) ? command.data.groups : undefined;
  if (typeof raw.status !== 'string' || !Array.isArray(groups)) throw new FormatError('agy usage: command.data.groups missing');
  groups.forEach((group: unknown, g) => {
    if (!isObject(group) || typeof group.name !== 'string' || typeof group.description !== 'string' || !Array.isArray(group.buckets)) {
      throw new FormatError(`agy usage: group ${g} needs name, description and buckets`);
    }
    group.buckets.forEach((bucket: unknown, b) => {
      const ok =
        isObject(bucket) &&
        typeof bucket.window === 'string' &&
        isFiniteNumber(bucket.remaining_fraction) &&
        isIsoDate(bucket.reset_time);
      if (!ok) throw new FormatError(`agy usage: group ${g} bucket ${b} needs window, remaining_fraction and reset_time`);
    });
  });
  return raw as unknown as AgyUsage;
}

/** The group whose description names `model` (for example "Gemini 4 Neon"). */
export const findAgyGroup = (usage: AgyUsage, model: string): AgyGroup | undefined =>
  usage.command.data.groups.find((g) => g.description.includes(model));

// ---- STATE.md quota block: `- <model id> exhausted_at=<ISO> resets_at=<ISO>` ----

export const QUOTA_HEADING = '## 額度';

export interface QuotaLine {
  modelId: string;
  exhaustedAt: string;
  resetsAt: string;
}

const QUOTA_LINE = /^- (\S+) exhausted_at=(\S+) resets_at=(\S+)\s*$/;

export const formatQuotaLine = ({ modelId, exhaustedAt, resetsAt }: QuotaLine): string =>
  `- ${modelId} exhausted_at=${exhaustedAt} resets_at=${resetsAt}`;

/** The line range of the quota block's body: after its heading, up to the next heading. Null without a block. */
export function findQuotaBlock(lines: readonly string[]): { start: number; end: number } | null {
  const heading = lines.findIndex((l) => l.trim() === QUOTA_HEADING);
  if (heading < 0) return null;
  const next = lines.findIndex((l, i) => i > heading && /^#{1,2} /.test(l));
  return { start: heading + 1, end: next < 0 ? lines.length : next };
}

/** Quota lines in the `## 額度` block. A block with no lines is valid; a malformed `- ` line is not. */
export function parseStateQuota(text: string): QuotaLine[] {
  const lines = text.split(/\r?\n/);
  const block = findQuotaBlock(lines);
  if (!block) return [];
  return lines.slice(block.start, block.end).flatMap((line, i) => {
    if (!line.startsWith('- ')) return [];
    const m = QUOTA_LINE.exec(line);
    if (!m || !isIsoDate(m[2]) || !isIsoDate(m[3])) throw new FormatError(`STATE.md: bad quota line ${block.start + i + 1}: ${line}`);
    return [{ modelId: m[1], exhaustedAt: m[2], resetsAt: m[3] }];
  });
}

// ---- events.jsonl: one PixelEvent v1 per line (plan 4.2, with correction 5's `cwd`) ----

export const PIXEL_EVENT_SOURCES = ['hook', 'emit'] as const;
export type PixelEventSource = (typeof PIXEL_EVENT_SOURCES)[number];

export interface PixelSubagent {
  /** One creature per live subagent; M2 keys its instance on this (plan correction 10). */
  agent_id: string;
  agent_type: string | null;
  /** The model the subagent really runs, shown on its info card. */
  model: string | null;
}

export interface PixelEvent {
  v: 1;
  ts: string;
  source: PixelEventSource;
  /** A hook event name (`PreToolUse`, `SubagentStart`, ...) or `Activity` for an injected state. */
  event: string;
  session_id: string | null;
  project: string | null;
  /** Local-only file, so the real cwd is kept (correction 5); redaction happens on display. */
  cwd: string | null;
  tool_name: string | null;
  tool_use_id: string | null;
  run_in_background: boolean | null;
  command_preview: string | null;
  detected_model: ModelId | null;
  /** Set only by `emit activity`; M2's state machine derives the state from hook events otherwise. */
  state: AgentState | null;
  /**
   * SubagentStart/Stop: the subagent itself. Any other event: the subagent that made it (the hook's `agent_id`
   * and `agent_type`), or null for the main agent. `model` is null there; it arrives as `resolved_model`.
   */
  subagent: PixelSubagent | null;
  notification_type: string | null;
  summary: string | null;
  // Added in M2 (correction C3). Old lines read them as null.
  /** Background Bash, from PostToolUse `tool_response.backgroundTaskId`. */
  background_task_id: string | null;
  /** Its output file, with the home dir folded to `~`. */
  background_output_path: string | null;
  /** PostToolUse(Agent): `tool_response.agentId` and `resolvedModel` of the subagent it launched. */
  launched_agent_id: string | null;
  resolved_model: string | null;
  /** Stop/SubagentStop: ids of the background work still running when the turn ended. */
  background_task_ids: string[] | null;
  /** PostToolUse of a delegated command whose output reports HTTP 429 or a rate limit. */
  rate_limited: boolean | null;
  /**
   * Bash: whether the full command tests, builds or verifies, decided at hook time because `command_preview` is cut
   * at 120 characters. Null for other tools and for lines written before it existed.
   */
  is_verify: boolean | null;
}

const NULLABLE_STRINGS = [
  'session_id',
  'project',
  'cwd',
  'tool_name',
  'tool_use_id',
  'command_preview',
  'notification_type',
  'summary',
  'background_task_id',
  'background_output_path',
  'launched_agent_id',
  'resolved_model',
] as const;
const NULLABLE_BOOLEANS = ['run_in_background', 'rate_limited', 'is_verify'] as const;

/** One `events.jsonl` line. Missing optional fields read as null. */
export function parsePixelEvent(line: string): PixelEvent {
  const raw = parseJsonObject(line, 'event');
  if (raw.v !== 1) throw new FormatError('event: v must be 1');
  if (!isIsoDate(raw.ts)) throw new FormatError('event: ts is not an ISO date');
  if (!PIXEL_EVENT_SOURCES.includes(raw.source as PixelEventSource)) throw new FormatError(`event: unknown source ${String(raw.source)}`);
  if (typeof raw.event !== 'string' || raw.event === '') throw new FormatError('event: event name missing');
  const event: Json = { ...raw };
  for (const key of NULLABLE_STRINGS) {
    event[key] ??= null;
    if (event[key] !== null && typeof event[key] !== 'string') throw new FormatError(`event: ${key} must be a string`);
  }
  for (const key of NULLABLE_BOOLEANS) {
    event[key] ??= null;
    if (event[key] !== null && typeof event[key] !== 'boolean') throw new FormatError(`event: ${key} must be a boolean`);
  }
  event.background_task_ids ??= null;
  const ids = event.background_task_ids;
  if (ids !== null && !(Array.isArray(ids) && ids.every((id) => typeof id === 'string'))) {
    throw new FormatError('event: background_task_ids must be a list of strings');
  }
  event.detected_model ??= null;
  if (event.detected_model !== null && !MODEL_IDS.includes(event.detected_model as ModelId)) {
    throw new FormatError(`event: unknown detected_model ${String(event.detected_model)}`);
  }
  event.state ??= null;
  if (event.state !== null && !AGENT_STATES.includes(event.state as AgentState)) throw new FormatError(`event: unknown state ${String(event.state)}`);
  event.subagent ??= null;
  if (event.subagent !== null) {
    const s = event.subagent;
    if (!isObject(s) || typeof s.agent_id !== 'string' || s.agent_id === '') throw new FormatError('event: subagent needs agent_id');
    // agent_id keys one creature per subagent in M2, so the rest is normalized here, once.
    const sub = { agent_id: s.agent_id, agent_type: s.agent_type ?? null, model: s.model ?? null };
    if (!isNullableString(sub.agent_type) || !isNullableString(sub.model)) throw new FormatError('event: subagent agent_type and model must be strings');
    event.subagent = sub;
  }
  return event as unknown as PixelEvent;
}
