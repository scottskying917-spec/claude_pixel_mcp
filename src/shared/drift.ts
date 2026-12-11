/**
 * What a CLI sent that the office could not read (12/11): the hook and the status line leave one line for each in
 * `drift.jsonl`, and `--doctor` reads them back. A line states what this office met and dropped, never a guess at what
 * the CLI changed. It names fields and events: of a payload's values it keeps only the event's own name and a plain
 * `version`, each held to a short pattern, so no path, prompt, command, key or id can reach the file. Pure; the writing
 * is src/hook/drift-log.ts.
 */
import { AGY_HOOK_EVENTS, CODEX_HOOK_EVENTS, HOOK_EVENTS } from './hook-snippet.ts';

/** Whose input it was. `hook`: a hook's stdin that names no CLI (not JSON, or no event name). */
export type DriftSource = 'claude' | 'agy' | 'codex' | 'statusline' | 'hook';

/**
 * - `unreadable`: the input is not a JSON object.
 * - `stdin-timeout`: the hook gave up waiting for its stdin, and what had come was not a whole payload: the event is lost.
 * - `stdin-open`: the hook gave up waiting for a stdin its caller never closed; the payload had come whole and was kept.
 *   Nothing is lost, and every such event costs its caller the hook's whole wait.
 * - `no-event-name`: a JSON object with neither `hook_event_name` nor `hookEventName`.
 * - `unknown-event`: an event the office does not read; it registers none, so a known one may have been respelled.
 * - `missing-field`: an event the office reads, without the field named in `field`.
 */
export type DriftKind = 'unreadable' | 'stdin-timeout' | 'stdin-open' | 'no-event-name' | 'unknown-event' | 'missing-field';
const KINDS: readonly DriftKind[] = ['unreadable', 'stdin-timeout', 'stdin-open', 'no-event-name', 'unknown-event', 'missing-field'];
const SOURCES: readonly DriftSource[] = ['claude', 'agy', 'codex', 'statusline', 'hook'];

export interface DriftFinding {
  source: DriftSource;
  kind: DriftKind;
  /** The payload's event name, `?` when it is not a plain name, null when there is none. */
  event: string | null;
  /** The field the office looked for, from the office's own list. */
  field: string | null;
  /** The payload's top-level field names, sorted: a renamed field shows up here. Never what a field holds. */
  keys: string[];
  /** The payload's own `version`, when it carries a plain one (Claude Code's status line does). */
  version: string | null;
}

export interface DriftRecord extends DriftFinding {
  v: 1;
  ts: string;
}

/**
 * `drift.jsonl` at this size is set aside as `drift.old.jsonl` (replacing the last one) before the next line, and takes
 * no line while that cannot be done: the two stay under twice this, plus one run's lines.
 */
export const DRIFT_MAX_BYTES = 64 * 1024;
/**
 * The same finding (`driftKey`) is written once in this long: a field gone from every tool call, or from every status
 * line refresh, would otherwise fill both files in minutes and push every other finding out of them.
 */
export const DRIFT_REPEAT_MS = 60 * 60 * 1000;
/** How far back `--doctor` looks: an older line is about a CLI or an office since updated. */
export const DRIFT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const DRIFT_MAX_KEYS = 30;

/** The file `path` is renamed to once it is full. */
export const oldDriftPath = (path: string): string => path.replace(/\.jsonl$/, '.old.jsonl');

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** A field or event name as a CLI writes one: an identifier. Anything else could be someone's text, and is not kept. */
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,23}$/;
const eventName = (event: string): string => (NAME.test(event) ? event : '?');
const keyNames = (raw: Json): string[] => Object.keys(raw).filter((key) => NAME.test(key)).sort().slice(0, DRIFT_MAX_KEYS);
const versionOf = (raw: Json): string | null => (typeof raw.version === 'string' && VERSION.test(raw.version) ? raw.version : null);

const bare = (source: DriftSource, kind: DriftKind): DriftFinding => ({ source, kind, event: null, field: null, keys: [], version: null });

/** The events whose payload names a tool, and those that name a subagent (Claude Code and Codex alike). */
const TOOL_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse', 'PermissionRequest']);
const SUBAGENT_EVENTS: ReadonlySet<string> = new Set(['SubagentStart', 'SubagentStop']);
/** agy's other events (.ai/agy-hook-measurement.md): the office registers neither, and a hand-made hooks.json may. */
const AGY_UNREAD_EVENTS: ReadonlySet<string> = new Set(['SessionStart', 'PostInvocation']);
const AGY_TOOL_EVENTS: ReadonlySet<string> = new Set(['PreToolUse', 'PostToolUse']);

/**
 * The fields of a Claude Code or Codex event the office looks for, by the names both use. The event is recorded
 * without them, and then belongs to no session, room, tool or subagent.
 */
function missingSnake(event: string, raw: Json): string[] {
  const missing: string[] = [];
  if (str(raw.session_id) === null) missing.push('session_id');
  if (str(raw.cwd) === null) missing.push('cwd');
  if (TOOL_EVENTS.has(event) && str(raw.tool_name) === null) missing.push('tool_name');
  if (SUBAGENT_EVENTS.has(event) && str(raw.agent_id) === null) missing.push('agent_id');
  return missing;
}

/**
 * The same for an agy event the office registers (src/shared/agy-hook.ts). Without `cwd` the event is still kept, for
 * no room; without any of the others it is dropped, or never counts as the start or the end of work.
 */
function missingAgy(event: string, raw: Json): string[] {
  const missing: string[] = [];
  if (str(raw.conversationId) === null) missing.push('conversationId');
  if (str(raw.modelName) === null) missing.push('modelName');
  if (str(raw.cwd) === null) missing.push('cwd');
  if (AGY_TOOL_EVENTS.has(event) && !(isObject(raw.toolCall) && str(raw.toolCall.name) !== null)) missing.push('toolCall.name');
  if (event === 'Stop' && typeof raw.fullyIdle !== 'boolean') missing.push('fullyIdle');
  if (event === 'PreInvocation' && typeof raw.invocationNum !== 'number') missing.push('invocationNum');
  return missing;
}

/**
 * Whose payload it is and the event it names, as the hook's own decoders tell (src/hook/record-hook.ts): Codex's with
 * `--codex`, else Claude Code's by `hook_event_name`, else agy's by `hookEventName`. No name: nobody's in particular.
 */
function origin(raw: Json, codex: boolean): { source: DriftSource; name: string | null } {
  const snake = str(raw.hook_event_name);
  if (codex) return { source: 'codex', name: snake };
  if (snake !== null) return { source: 'claude', name: snake };
  const camel = str(raw.hookEventName);
  return camel === null ? { source: 'hook', name: null } : { source: 'agy', name: camel };
}

/**
 * What one parsed hook payload lacks, as the hook's own decoders read it. Empty for a payload read whole, which is
 * every payload until a CLI changes.
 */
export function hookDrift(raw: unknown, codex: boolean): DriftFinding[] {
  if (!isObject(raw)) return [bare(codex ? 'codex' : 'hook', 'unreadable')];
  const shape = { keys: keyNames(raw), version: versionOf(raw) };
  const { source, name } = origin(raw, codex);
  if (name === null) return [{ source, kind: 'no-event-name', event: null, field: null, ...shape }];
  const event = eventName(name);
  const read: readonly string[] = source === 'codex' ? CODEX_HOOK_EVENTS : source === 'claude' ? HOOK_EVENTS : AGY_HOOK_EVENTS;
  if (!read.includes(name)) {
    return source === 'agy' && AGY_UNREAD_EVENTS.has(name) ? [] : [{ source, kind: 'unknown-event', event, field: null, ...shape }];
  }
  const missing = source === 'agy' ? missingAgy(name, raw) : missingSnake(name, raw);
  return missing.map((field) => ({ source, kind: 'missing-field', event, field, ...shape }));
}

/** A hook's stdin that is not JSON: `timedOut` when the hook stopped waiting for the rest of it. */
export const stdinDrift = (codex: boolean, timedOut: boolean): DriftFinding => bare(codex ? 'codex' : 'hook', timedOut ? 'stdin-timeout' : 'unreadable');

/** A whole payload from a stdin its caller never closed: whose it is, and the event it names. */
export function openStdinDrift(raw: unknown, codex: boolean): DriftFinding {
  if (!isObject(raw)) return bare(codex ? 'codex' : 'hook', 'stdin-open');
  const { source, name } = origin(raw, codex);
  return { source, kind: 'stdin-open', event: name === null ? null : eventName(name), field: null, keys: keyNames(raw), version: versionOf(raw) };
}

/** A quota window as src/shared/statusline.ts reads one. */
const isWindow = (raw: unknown): boolean => isObject(raw) && Number.isFinite(raw.used_percentage) && Number.isFinite(raw.resets_at);

/**
 * What Claude Code's status line input lacks. No `rate_limits` at all is an API-key account, or the time before the
 * first reply: nothing to report. A window that is there and cannot be read is.
 */
export function statuslineDrift(input: unknown): DriftFinding[] {
  if (!isObject(input)) return [bare('statusline', 'unreadable')];
  const shape = { keys: keyNames(input), version: versionOf(input) };
  const missing: string[] = [];
  const limits = input.rate_limits;
  if (limits !== undefined && limits !== null) {
    if (!isObject(limits)) missing.push('rate_limits');
    else for (const window of ['five_hour', 'seven_day']) if (limits[window] !== undefined && limits[window] !== null && !isWindow(limits[window])) missing.push(`rate_limits.${window}`);
  }
  const model = input.model;
  if (model !== undefined && model !== null && !(isObject(model) && str(model.display_name) !== null)) missing.push('model.display_name');
  return missing.map((field) => ({ source: 'statusline', kind: 'missing-field', event: null, field, ...shape }));
}

/** One `drift.jsonl` line. */
export const driftLine = (finding: DriftFinding, now: Date): string => `${JSON.stringify({ v: 1, ts: now.toISOString(), ...finding } satisfies DriftRecord)}\n`;

const nameOrNull = (v: unknown, test: RegExp): v is string | null => v === null || (typeof v === 'string' && (test.test(v) || v === '?'));
/** A field the office names: its own words, dots between them. */
const FIELD = /^[A-Za-z][A-Za-z0-9_.]{0,59}$/;
/** A time as `driftLine` writes it. The doctor prints it as it is, so nothing looser is read. */
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function parseRecord(line: string): DriftRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(raw) || raw.v !== 1 || typeof raw.ts !== 'string' || !TIME.test(raw.ts) || Number.isNaN(Date.parse(raw.ts))) return null;
  if (!SOURCES.includes(raw.source as DriftSource) || !KINDS.includes(raw.kind as DriftKind)) return null;
  if (!nameOrNull(raw.event, NAME) || !nameOrNull(raw.field, FIELD) || !nameOrNull(raw.version, VERSION)) return null;
  if (!Array.isArray(raw.keys) || !raw.keys.every((key) => typeof key === 'string' && NAME.test(key))) return null;
  return { v: 1, ts: raw.ts, source: raw.source as DriftSource, kind: raw.kind as DriftKind, event: raw.event, field: raw.field, keys: raw.keys.slice(0, DRIFT_MAX_KEYS) as string[], version: raw.version };
}

/** Every line of a drift file that is one of the office's; a torn or foreign line is skipped, since the doctor only reads. */
export const parseDriftLog = (text: string): DriftRecord[] => text.split('\n').flatMap((line) => parseRecord(line) ?? []);

/** The same thing met again and again: since when, and how it last looked. */
export interface DriftGroup extends DriftFinding {
  /** The lines written for it: one for each hour it was met in (`DRIFT_REPEAT_MS`), not one for each time. */
  count: number;
  first: string;
  last: string;
}

/** What makes two findings the same one: whose input, what was wrong with it, on which event, for which field. */
export const driftKey = (finding: Pick<DriftFinding, 'source' | 'kind' | 'event' | 'field'>): string => [finding.source, finding.kind, finding.event, finding.field].join('\n');

/** The findings already written within `DRIFT_REPEAT_MS` of `now` (a line dated later counts: the clock was set back). */
export function recentDriftKeys(records: readonly DriftRecord[], now: Date): Set<string> {
  const since = now.getTime() - DRIFT_REPEAT_MS;
  return new Set(records.filter((record) => Date.parse(record.ts) > since).map(driftKey));
}

/** The records of the last `windowMs`, one group per finding (`driftKey`), the latest first. */
export function summarizeDrift(records: readonly DriftRecord[], now: Date, windowMs = DRIFT_WINDOW_MS): DriftGroup[] {
  const since = now.getTime() - windowMs;
  const groups = new Map<string, DriftGroup>();
  for (const record of records) {
    const at = Date.parse(record.ts);
    if (at < since) continue;
    const { v: _v, ts, ...finding } = record;
    const key = driftKey(finding);
    const group = groups.get(key);
    if (!group) groups.set(key, { ...finding, count: 1, first: ts, last: ts });
    else {
      group.count++;
      if (at < Date.parse(group.first)) group.first = ts;
      if (at >= Date.parse(group.last)) Object.assign(group, finding, { last: ts });
    }
  }
  return [...groups.values()].sort((a, b) => Date.parse(b.last) - Date.parse(a.last));
}

const SOURCE_NAME: Readonly<Record<DriftSource, string>> = { claude: 'Claude Code hook', agy: 'agy hook', codex: 'Codex hook', statusline: 'Claude Code status line', hook: 'hook' };

/** One line for the doctor: what was met, and nothing of what it held. */
export function describeDrift(group: DriftGroup): string {
  const on = group.event === null ? '' : ` ${group.event}`;
  const what: Readonly<Record<DriftKind, string>> = {
    unreadable: 'input that is not a JSON object',
    'stdin-timeout': 'input that never finished arriving, and was given up',
    'stdin-open': `${group.event ?? 'a payload'} kept, on a stdin its caller never closed: the hook waited its whole time`,
    'no-event-name': 'a payload with no event name',
    'unknown-event': `an event the office does not read:${on}`,
    'missing-field': `${group.event === null ? 'input' : group.event} without ${group.field ?? '?'}`,
  };
  const when = group.count === 1 ? `noted once, ${group.last}` : `noted ${group.count} times, ${group.first} to ${group.last}`;
  const keys = group.keys.length ? `; fields: ${group.keys.join(', ')}` : '';
  return `${SOURCE_NAME[group.source]}: ${what[group.kind]} (${when}${group.version ? `; version ${group.version}` : ''}${keys})`;
}
