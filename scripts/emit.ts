/**
 * Injects quota and activity into an isolated data dir, so tests and verify runs never need real quota.
 * Usage: PIXEL_OFFICE_DATA_DIR=<dir> node scripts/emit.ts <quota|activity|subagent|notify|hook> ...
 * Refuses without PIXEL_OFFICE_DATA_DIR, so it can never touch the user's real files.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  QUOTA_HEADING,
  findAgyGroup,
  findQuotaBlock,
  formatQuotaLine,
  isIsoDate,
  parseAgyUsage,
  parseStatusline,
  type AgyUsage,
  type PixelEvent,
  type StatuslineState,
} from '../src/shared/formats.ts';
import { hookEvent } from '../src/hook/record-hook.ts';
import { AGY_CONTROLLER_ROLE, AGY_ROLE_ENV } from '../src/shared/agy-hook.ts';
import { plainPhrase } from '../src/shared/plain-text.ts';
import { redactText } from '../src/shared/redact.ts';
import { AGENT_STATES, MODEL_IDS, type ModelId } from '../src/shared/types.ts';

const USAGE = `usage: PIXEL_OFFICE_DATA_DIR=<dir> node scripts/emit.ts <command> ...
  quota    --model opus|neon|hydrogen|agy-claude|grok (--used N | --remaining N) [--resets-at ISO] [--window 5h|week] [--stale]
           --window week: the weekly window (opus: seven_day; the agy models: the group's weekly bucket); 5h by default
           agy-claude: agy's Claude group, which Opus reads while an agy model has taken over
           --stale: written an hour ago (opus: updated_at, the agy models: the file's mtime), so it reads as unknown
  activity --model <${MODEL_IDS.join('|')}> --state <${AGENT_STATES.join('|')}> --task "..." [--ts ISO]
  subagent --start|--stop --agent-id X [--agent-type T] [--model M]
  notify   --model <${MODEL_IDS.join('|')}> --summary "..."
  hook     [--ts ISO] [--from-claude] [--as-controller] < payload.json   (a raw Claude Code or agy hook payload,
           converted and redacted like the real hook; --from-claude: an agy payload as if Claude Code started that
           agy, which the real hook reads from CLAUDECODE=1; --as-controller: as if the office's model switch started
           it as the controller, which the real hook reads from PIXEL_OFFICE_AGY_ROLE=controller)`;

const QUOTA_MODELS = ['opus', 'neon', 'hydrogen', 'agy-claude', 'grok'] as const;
const QUOTA_WINDOWS = ['5h', 'week'] as const;
type QuotaWindowArg = (typeof QUOTA_WINDOWS)[number];
type QuotaModel = (typeof QUOTA_MODELS)[number];
const HOUR_MS = 3_600_000;

class UsageError extends Error {}

const fail = (message: string): never => {
  throw new UsageError(message);
};

function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[]): T {
  if (value === undefined) return fail(`--${name} is required`);
  return allowed.includes(value as T) ? (value as T) : fail(`--${name} must be one of ${allowed.join(', ')}`);
}

function required(name: string, value: string | undefined): string {
  return value === undefined || value === '' ? fail(`--${name} is required`) : value;
}

function percent(name: string, value: string): number {
  const n = Number(value);
  return value.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 100 ? n : fail(`--${name} must be a number from 0 to 100`);
}

function isoTime(name: string, value: string | undefined, fallback: Date): Date {
  if (value === undefined) return fallback;
  return isIsoDate(value) ? new Date(value) : fail(`--${name} must be an ISO 8601 time with a zone, e.g. 2026-12-04T05:00:00Z`);
}

/** agy's own format: ISO UTC without milliseconds. */
const agyIso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Temp file, then rename: a reader never sees half a file. */
function writeAtomic(path: string, text: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  try {
    renameSync(temp, path);
  } catch (error) {
    // Windows refuses the rename while another process holds the target; leave no temp file behind.
    rmSync(temp, { force: true });
    throw error;
  }
}

function emitQuota(dataDir: string, values: Record<string, string | boolean | undefined>, now: Date): string {
  const model = oneOf('model', values.model as string | undefined, QUOTA_MODELS);
  if ((values.used === undefined) === (values.remaining === undefined)) fail('give exactly one of --used and --remaining');
  const remaining = values.remaining !== undefined ? percent('remaining', values.remaining as string) : 100 - percent('used', values.used as string);
  const resetsAt = isoTime('resets-at', values['resets-at'] as string | undefined, new Date(now.getTime() + HOUR_MS));
  if (values.stale && model === 'grok') fail('--stale applies to opus and the agy models; Grok has no reading to go stale');
  const window = values.window === undefined ? '5h' : oneOf('window', values.window as string, QUOTA_WINDOWS);
  if (window === 'week' && model === 'grok') fail('--window applies to opus and the agy models; Grok has no window');
  const writtenAt = values.stale ? new Date(now.getTime() - HOUR_MS) : now;
  const path = WRITE_QUOTA[model](dataDir, remaining, resetsAt, writtenAt, window);
  // agy-usage.json has no timestamp of its own: the office takes its mtime as the time agy was asked.
  if (values.stale) utimesSync(path, writtenAt, writtenAt);
  return path;
}

const WRITE_QUOTA: Readonly<Record<QuotaModel, (dataDir: string, remaining: number, resetsAt: Date, now: Date, window: QuotaWindowArg) => string>> = {
  /** Claude statusline: used %, Unix-second reset, on the 5h or the 7d window. */
  opus(dataDir, remaining, resetsAt, now, window) {
    const path = join(dataDir, 'statusline-state.json');
    const state: StatuslineState = existsSync(path) ? parseStatusline(readFileSync(path, 'utf8')) : { updated_at: '', rate_limits: {} };
    state.updated_at = now.toISOString();
    state.rate_limits[window === 'week' ? 'seven_day' : 'five_hour'] = { used_percentage: 100 - remaining, resets_at: Math.floor(resetsAt.getTime() / 1000) };
    writeAtomic(path, `${JSON.stringify(state, null, 2)}\n`);
    return path;
  },
  /** Neon and Hydrogen share one agy group, so either name moves both. */
  neon: (dataDir, remaining, resetsAt, _now, window) => writeAgyGroup(dataDir, GEMINI_GROUP, remaining, resetsAt, window),
  hydrogen: (dataDir, remaining, resetsAt, _now, window) => writeAgyGroup(dataDir, GEMINI_GROUP, remaining, resetsAt, window),
  'agy-claude': (dataDir, remaining, resetsAt, _now, window) => writeAgyGroup(dataDir, CLAUDE_GROUP, remaining, resetsAt, window),
  /** Grok has no usage API: exhausted means a line in STATE.md's 額度 block, anything else means no line. */
  grok(dataDir, remaining, resetsAt, now) {
    const path = join(dataDir, 'STATE.md');
    const lines = existsSync(path) ? readFileSync(path, 'utf8').replace(/\r?\n$/, '').split(/\r?\n/) : ['# STATE'];
    let block = findQuotaBlock(lines);
    if (!block) {
      lines.push('', QUOTA_HEADING);
      block = { start: lines.length, end: lines.length };
    }
    const body = lines.slice(block.start, block.end).filter((l) => !/^- grok\S* exhausted_at=/.test(l));
    if (remaining <= 0) body.unshift(formatQuotaLine({ modelId: 'grok', exhaustedAt: now.toISOString(), resetsAt: resetsAt.toISOString() }));
    lines.splice(block.start, block.end - block.start, ...body);
    writeAtomic(path, `${lines.join('\n')}\n`);
    return path;
  },
};

/** One group of `agy usage`, found by a model it lists, as agy names and describes it. */
interface AgyGroupSpec {
  model: string;
  name: string;
  description: string;
  bucketId: string;
}
const GEMINI_GROUP: AgyGroupSpec = { model: 'Gemini 4 Neon', name: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen', bucketId: 'gemini-5h' };
const CLAUDE_GROUP: AgyGroupSpec = { model: 'Claude Opus', name: 'Claude and GPT models', description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5, GPT-6', bucketId: 'claude-gpt-5h' };

/** Sets the 5h or weekly bucket of one agy group, adding the group or the bucket if missing; other groups stay as they are. */
function writeAgyGroup(dataDir: string, spec: AgyGroupSpec, remaining: number, resetsAt: Date, window: QuotaWindowArg): string {
  const path = join(dataDir, 'agy-usage.json');
  const usage: AgyUsage = existsSync(path)
    ? parseAgyUsage(readFileSync(path, 'utf8'))
    : { status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } };
  let group = findAgyGroup(usage, spec.model);
  if (!group) {
    group = { name: spec.name, description: spec.description, buckets: [] };
    usage.command.data.groups.push(group);
  }
  const agyWindow = window === 'week' ? 'weekly' : '5h';
  const bucket = { id: spec.bucketId.replace('5h', agyWindow), window: agyWindow, remaining_fraction: remaining / 100, reset_time: agyIso(resetsAt) };
  const at = group.buckets.findIndex((b) => b.window === agyWindow);
  if (at < 0) group.buckets.push(bucket);
  else group.buckets[at] = { ...group.buckets[at], remaining_fraction: bucket.remaining_fraction, reset_time: bucket.reset_time };
  writeAtomic(path, `${JSON.stringify(usage, null, 2)}\n`);
  return path;
}

/** Text for the card, sanitized like the hook's; null when nothing visible is left, so the office shows a phrase. */
const cardText = (name: string, value: string | undefined) => redactText(required(name, value), homedir()) || null;

function pixelEvent(now: Date, fields: Pick<PixelEvent, 'event' | 'detected_model'> & Partial<PixelEvent>): PixelEvent {
  return {
    v: 2,
    ts: now.toISOString(),
    source: 'emit',
    session_id: null,
    project: null,
    cwd: null,
    tool_name: null,
    tool_use_id: null,
    run_in_background: null,
    delegate_model: null,
    state: null,
    subagent: null,
    notification_type: null,
    summary: null,
    background_task_id: null,
    background_output_path: null,
    launched_agent_id: null,
    resolved_model: null,
    background_task_ids: null,
    rate_limited: null,
    is_verify: null,
    antigravity: null,
    codex: null,
    ...fields,
  };
}

const EVENTS: Readonly<Record<'activity' | 'subagent' | 'notify' | 'hook', (values: Record<string, string | boolean | undefined>, now: Date, readStdin: () => string) => PixelEvent>> = {
  /** `--ts` backdates the line, so a replay can prove a timeout without waiting for it. */
  activity: (v, now) =>
    pixelEvent(isoTime('ts', v.ts as string | undefined, now), {
      event: 'Activity',
      detected_model: oneOf('model', v.model as string | undefined, MODEL_IDS),
      state: oneOf('state', v.state as string | undefined, AGENT_STATES),
      summary: cardText('task', v.task as string | undefined),
    }),
  subagent(v, now) {
    if (Boolean(v.start) === Boolean(v.stop)) fail('give exactly one of --start and --stop');
    const agentId = required('agent-id', v['agent-id'] as string | undefined);
    const agentType = (v['agent-type'] as string | undefined) ?? null;
    const event = v.start ? 'SubagentStart' : 'SubagentStop';
    return pixelEvent(now, {
      event,
      // Every Claude subagent counts on Sonnet's seat (plan correction 6); `--model` gives its look (12/9 第 3 點).
      detected_model: 'sonnet' satisfies ModelId,
      subagent: { agent_id: agentId, agent_type: agentType, model: (v.model as string | undefined) ?? null },
      summary: plainPhrase({ event, tool_name: null, notification_type: null, is_verify: null, state: null }),
    });
  },
  notify: (v, now) =>
    pixelEvent(now, {
      event: 'Notification',
      detected_model: oneOf('model', v.model as string | undefined, MODEL_IDS),
      notification_type: 'ai_calls_you',
      summary: cardText('summary', v.summary as string | undefined),
    }),
  hook(v, now, readStdin) {
    let payload: unknown;
    try {
      payload = JSON.parse(readStdin());
    } catch {
      return fail('hook needs a JSON hook payload on stdin');
    }
    // Flags, not this process's own environment: emit itself often runs under Claude Code.
    const env = { CLAUDECODE: v['from-claude'] ? '1' : undefined, [AGY_ROLE_ENV]: v['as-controller'] ? AGY_CONTROLLER_ROLE : undefined };
    const ctx = { env, homeDir: homedir(), now: isoTime('ts', v.ts as string | undefined, now) };
    return hookEvent(payload, ctx) ?? fail('stdin is not a hook payload the office keeps (Claude Code hook_event_name, or agy hookEventName)');
  },
};

const text = { type: 'string' } as const;
const flag = { type: 'boolean' } as const;

/** Each command accepts only its own options, so a flag meant for another command is an error, not ignored. */
const COMMAND_OPTIONS = {
  quota: { model: text, used: text, remaining: text, 'resets-at': text, window: text, stale: flag },
  activity: { model: text, state: text, task: text, ts: text },
  subagent: { start: flag, stop: flag, 'agent-id': text, 'agent-type': text, model: text },
  notify: { model: text, summary: text },
  hook: { ts: text, 'from-claude': flag, 'as-controller': flag },
} as const;
type Command = keyof typeof COMMAND_OPTIONS;

function main(argv: string[], env: NodeJS.ProcessEnv, now: Date, readStdin: () => string): string {
  const raw = env.PIXEL_OFFICE_DATA_DIR;
  if (!raw) fail('PIXEL_OFFICE_DATA_DIR is not set; emit only writes to an isolated data dir');
  const dataDir = resolve(raw!);
  if (!existsSync(dataDir) || !statSync(dataDir).isDirectory()) fail(`PIXEL_OFFICE_DATA_DIR is not a directory: ${raw}`);

  const [command, ...rest] = argv;
  if (command === undefined || command.startsWith('-')) return fail('missing command');
  if (!Object.hasOwn(COMMAND_OPTIONS, command)) return fail(`unknown command: ${command}`);
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: COMMAND_OPTIONS[command as Command], allowPositionals: true, strict: true });
  } catch (error) {
    return fail((error as Error).message);
  }
  if (parsed.positionals.length) fail(`unexpected argument: ${parsed.positionals[0]}`);
  const values = parsed.values as Record<string, string | boolean | undefined>;
  if (command === 'quota') return `wrote ${basename(emitQuota(dataDir, values, now))}`;
  const event = EVENTS[command as Exclude<Command, 'quota'>](values, now, readStdin);
  appendFileSync(join(dataDir, 'events.jsonl'), `${JSON.stringify(event)}\n`);
  return `appended ${event.event} to events.jsonl`;
}

try {
  console.log(main(process.argv.slice(2), process.env, new Date(), () => readFileSync(0, 'utf8')));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(`emit: ${error.message}\n${USAGE}`);
  process.exitCode = 2;
}
