/**
 * On-disk formats the office reads, copied from docs/data-sources.md section 1, plus the
 * `events.jsonl` line format. Parsers check only what a reader relies on and throw FormatError.
 */
import { AGENT_STATES, MODEL_IDS, type AgentState, type ModelId, type TaskOutcome } from './types.ts';

export class FormatError extends Error {}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** ISO 8601 date-time with a zone (`Z` or `+08:00`); seconds optional, as STATE.md lines omit them. `Date.parse` alone takes '1' or 'May 1'. */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
export const isIsoDate = (v: unknown): v is string => typeof v === 'string' && ISO_DATE_TIME.test(v) && !Number.isNaN(Date.parse(v));
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === 'string';

export function parseJsonObject(text: string, what: string): Json {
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
  /** `pixel-office` when the office's own status line wrote the file; absent from the user's own. */
  writer?: string;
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
    // agy marks a window that does not apply now `disabled` (the 5h one while the weekly one is out) and gives it no
    // reset_time. It limits nothing, so it is dropped here and the rest of the office never sees it.
    const disabled = (bucket: unknown) => isObject(bucket) && bucket.disabled === true;
    group.buckets.forEach((bucket: unknown, b) => {
      if (disabled(bucket)) return;
      const ok =
        isObject(bucket) &&
        typeof bucket.window === 'string' &&
        isFiniteNumber(bucket.remaining_fraction) &&
        isIsoDate(bucket.reset_time);
      if (!ok) throw new FormatError(`agy usage: group ${g} bucket ${b} needs window, remaining_fraction and reset_time`);
    });
    group.buckets = group.buckets.filter((bucket: unknown) => !disabled(bucket));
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

// ---- events.jsonl: one PixelEvent per line (plan 4.2, with correction 5's `cwd`) ----

export const PIXEL_EVENT_SOURCES = ['hook', 'emit'] as const;
export type PixelEventSource = (typeof PIXEL_EVENT_SOURCES)[number];

export interface PixelSubagent {
  /** One creature per live subagent; M2 keys its instance on this (plan correction 10). */
  agent_id: string;
  agent_type: string | null;
  /** The model the subagent really runs, shown on its info card. */
  model: string | null;
}

/**
 * 1: up to M2.5, with a `command_preview` and a raw English `summary` that the office no longer shows.
 * 2: from M2.6, no command preview, and a `summary` in plain Traditional Chinese.
 */
export const PIXEL_EVENT_VERSIONS = [1, 2] as const;

/** How an agy run ended, read from its Stop. */
export const AGY_OUTCOMES = ['done', 'interrupted', 'rate_limited'] as const satisfies readonly TaskOutcome[];

/** An event from agy's own hook (.ai/agy-hook-measurement.md), not Claude Code's. */
export interface PixelAgy {
  /** agy's `modelName`, for example `gemini-4-neon-low`; null when it is not a plain model id (letters, digits, `_.:-`). */
  model: string | null;
  /** The hook ran with `CLAUDECODE=1`: Claude Code's Bash tool started this agy, so Claude's events own the work. */
  from_claude: boolean;
  /**
   * The hook ran with `PIXEL_OFFICE_AGY_ROLE=controller`: the office's model switch started this agy as the controller.
   * Wins over `from_claude`. Lines written before it existed read it as false.
   */
  controller: boolean;
  /** Stop only: how the run ended. Null on every other event. */
  outcome: (typeof AGY_OUTCOMES)[number] | null;
}

/** An event from Codex's own hook (`--hook --codex`, 12/10 第 6 點), not Claude Code's. */
export interface PixelCodex {
  /** Codex's `model`, for example `gpt-5.5`; null when it is not a plain model id (letters, digits, `_.:-`). */
  model: string | null;
}

export interface PixelEvent {
  v: (typeof PIXEL_EVENT_VERSIONS)[number];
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
  /**
   * The creature doing the work. On an agy line, the Gemini creature its model runs as (Hydrogen or Neon), or null
   * when Claude started a model with none; the state machine then decides who works, with `agy` and the controller.
   */
  detected_model: ModelId | null;
  /**
   * The `--model` a Claude `agy -p` names, when it is a plain model id: the look of the work (Carbon at Neon's desk,
   * 12/9 第 3 點). Null otherwise, and on lines written before it existed.
   */
  delegate_model: string | null;
  /** Set only by `emit activity`; M2's state machine derives the state from hook events otherwise. */
  state: AgentState | null;
  /**
   * SubagentStart/Stop: the subagent itself. Any other event: the subagent that made it (the hook's `agent_id`
   * and `agent_type`), or null for the main agent. `model` is null there; it arrives as `resolved_model`.
   */
  subagent: PixelSubagent | null;
  notification_type: string | null;
  /** v2: what the card says, sanitized plain text. v1: never shown; the office rebuilds it from the fields above. */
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
   * Whether the call tests, builds or verifies, decided at hook time: Bash from its full command, Skill from its name
   * (v2 only). Null for other tools and for lines written before it existed.
   */
  is_verify: boolean | null;
  /** Added for agy's hook (agy is the Antigravity CLI): set on its events, null on Claude Code's and on older lines. */
  antigravity: PixelAgy | null;
  /** Added for Codex's hook (12/10 第 6 點): set on its events, null on Claude Code's, agy's and older lines. */
  codex: PixelCodex | null;
}

function nullableField<T>(raw: Json, key: string, is: (v: unknown) => v is T, what: string): T | null {
  const value = raw[key] ?? null;
  if (value !== null && !is(value)) throw new FormatError(`event: ${key} must be ${what}`);
  return value;
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isBoolean = (v: unknown): v is boolean => typeof v === 'boolean';
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString);

function parseSubagent(s: unknown): PixelSubagent | null {
  if (s === undefined || s === null) return null;
  if (!isObject(s) || typeof s.agent_id !== 'string' || s.agent_id === '') throw new FormatError('event: subagent needs agent_id');
  // agent_id keys one creature per subagent in M2, so the rest is normalized here, once.
  const agentType = s.agent_type ?? null;
  const model = s.model ?? null;
  if (!isNullableString(agentType) || !isNullableString(model)) throw new FormatError('event: subagent agent_type and model must be strings');
  return { agent_id: s.agent_id, agent_type: agentType, model };
}

function parseAgy(a: unknown): PixelAgy | null {
  if (a === undefined || a === null) return null;
  if (!isObject(a)) throw new FormatError('event: antigravity must be an object');
  const model = a.model ?? null;
  const controller = a.controller ?? false;
  if (model === '' || !isNullableString(model) || typeof a.from_claude !== 'boolean' || typeof controller !== 'boolean') {
    throw new FormatError('event: antigravity needs from_claude, and model and controller of their types');
  }
  const outcome = a.outcome ?? null;
  if (outcome !== null && !AGY_OUTCOMES.includes(outcome as (typeof AGY_OUTCOMES)[number])) throw new FormatError('event: antigravity outcome is unknown');
  return { model, from_claude: a.from_claude, controller, outcome: outcome as PixelAgy['outcome'] };
}

function parseCodex(c: unknown): PixelCodex | null {
  if (c === undefined || c === null) return null;
  if (!isObject(c)) throw new FormatError('event: codex must be an object');
  const model = c.model ?? null;
  if (model === '' || !isNullableString(model)) throw new FormatError('event: codex model must be a string or null');
  return { model };
}

/**
 * One `events.jsonl` line, v1 or v2. Missing optional fields read as null. The event is built from its named fields
 * only, so anything else on the line (a v1 `command_preview`) is dropped here.
 */
export function parsePixelEvent(line: string): PixelEvent {
  const raw = parseJsonObject(line, 'event');
  const v = PIXEL_EVENT_VERSIONS.find((version) => version === raw.v);
  if (v === undefined) throw new FormatError('event: v must be 1 or 2');
  if (!isIsoDate(raw.ts)) throw new FormatError('event: ts is not an ISO date');
  if (!PIXEL_EVENT_SOURCES.includes(raw.source as PixelEventSource)) throw new FormatError(`event: unknown source ${String(raw.source)}`);
  if (typeof raw.event !== 'string' || raw.event === '') throw new FormatError('event: event name missing');
  const text = (key: string) => nullableField(raw, key, isString, 'a string');
  const flag = (key: string) => nullableField(raw, key, isBoolean, 'a boolean');
  return {
    v,
    ts: raw.ts,
    source: raw.source as PixelEventSource,
    event: raw.event,
    session_id: text('session_id'),
    project: text('project'),
    cwd: text('cwd'),
    tool_name: text('tool_name'),
    tool_use_id: text('tool_use_id'),
    run_in_background: flag('run_in_background'),
    detected_model: nullableField(raw, 'detected_model', (m): m is ModelId => MODEL_IDS.includes(m as ModelId), 'a known model'),
    delegate_model: text('delegate_model'),
    state: nullableField(raw, 'state', (s): s is AgentState => AGENT_STATES.includes(s as AgentState), 'a known state'),
    subagent: parseSubagent(raw.subagent),
    notification_type: text('notification_type'),
    summary: text('summary'),
    background_task_id: text('background_task_id'),
    background_output_path: text('background_output_path'),
    launched_agent_id: text('launched_agent_id'),
    resolved_model: text('resolved_model'),
    background_task_ids: nullableField(raw, 'background_task_ids', isStringList, 'a list of strings'),
    rate_limited: flag('rate_limited'),
    is_verify: flag('is_verify'),
    antigravity: parseAgy(raw.antigravity),
    codex: parseCodex(raw.codex),
  };
}
