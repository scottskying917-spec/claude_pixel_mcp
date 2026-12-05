/**
 * The AI 找我 log (M3 D3, D4): one JSON line per call, in `find-me.jsonl`. Pure: main reads and writes the file.
 * A line holds the allowed fields only, so no command, cwd or tool input can reach it, and every summary passes
 * `redactText` on the way in and again on the way out.
 */
import { FormatError, isIsoDate, parseJsonObject } from './formats.ts';
import { redactHome, redactText } from './redact.ts';
import { FIND_ME_REASONS, MODEL_IDS, type FindMeCall, type FindMeEntry, type FindMeReason, type ModelId } from './types.ts';

/** Past this many lines the log is rewritten with only its newest `FIND_ME_LOG_KEEP`. */
export const FIND_ME_LOG_MAX_LINES = 400;
export const FIND_ME_LOG_KEEP = 200;
/** How many calls the log window lists. */
export const FIND_ME_LIST_MAX = 100;

/**
 * A folder name only: the last part of a path, read after folding the home dir (so the home folder itself is `~`,
 * never its account name), and masked like any shown text.
 */
const folderName = (project: string | null, homeDir: string) =>
  project === null ? null : redactText(redactHome(project, homeDir).split(/[\\/]/).filter(Boolean).at(-1) ?? '', homeDir) || null;

/** The entry built field by field, so anything else on `call` stays behind. */
const entryOf = (call: FindMeCall, homeDir: string): FindMeEntry => ({
  v: 1,
  id: call.id,
  ts: call.ts,
  model: call.model,
  instanceId: call.instanceId,
  tier: call.tier,
  reason: call.reason,
  project: folderName(call.project, homeDir),
  summary: redactText(call.summary, homeDir),
});

/** One log line, without its newline. */
export const formatFindMeLine = (call: FindMeCall, homeDir: string): string => JSON.stringify(entryOf(call, homeDir));

/** One log line back as an entry. Throws FormatError for any version but 1 or a field that is missing or wrong. */
export function parseFindMeLine(line: string, homeDir: string): FindMeEntry {
  const raw = parseJsonObject(line, 'find-me');
  if (raw.v !== 1) throw new FormatError('find-me: v must be 1');
  const text = (key: string) => {
    if (typeof raw[key] !== 'string' || raw[key] === '') throw new FormatError(`find-me: ${key} must be text`);
    return raw[key];
  };
  if (!isIsoDate(raw.ts)) throw new FormatError('find-me: ts is not an ISO date');
  if (!MODEL_IDS.includes(raw.model as ModelId)) throw new FormatError('find-me: unknown model');
  if (raw.tier !== 1 && raw.tier !== 2) throw new FormatError('find-me: tier must be 1 or 2');
  if (!FIND_ME_REASONS.includes(raw.reason as FindMeReason)) throw new FormatError('find-me: unknown reason');
  if (raw.project !== null && typeof raw.project !== 'string') throw new FormatError('find-me: project must be text or null');
  if (typeof raw.summary !== 'string') throw new FormatError('find-me: summary must be text');
  const call = { id: text('id'), ts: raw.ts, model: raw.model, instanceId: text('instanceId'), tier: raw.tier, reason: raw.reason, project: raw.project, summary: raw.summary };
  return entryOf(call as FindMeCall, homeDir);
}

const linesOf = (text: string) => text.split(/\r?\n/).filter((line) => line.trim() !== '');

/** The log to write back when it has grown past `FIND_ME_LOG_MAX_LINES`, or null when it may stay as it is. */
export function trimFindMeLog(text: string): string | null {
  const lines = linesOf(text);
  return lines.length > FIND_ME_LOG_MAX_LINES ? `${lines.slice(-FIND_ME_LOG_KEEP).join('\n')}\n` : null;
}

/** The newest `FIND_ME_LIST_MAX` entries, newest first. A line that does not parse is skipped. */
export function listFindMeLog(text: string, homeDir: string): FindMeEntry[] {
  const entries: FindMeEntry[] = [];
  for (const line of linesOf(text).reverse()) {
    if (entries.length === FIND_ME_LIST_MAX) break;
    try {
      entries.push(parseFindMeLine(line, homeDir));
    } catch (error) {
      if (!(error instanceof FormatError)) throw error;
    }
  }
  return entries;
}
