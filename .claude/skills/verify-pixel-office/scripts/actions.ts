/**
 * The driver's action language, kept free of Playwright so it can be unit tested: the `--do` splitter, the action
 * parser, the `wait-state:` condition, two tile helpers, and the named hook payloads that `emit-hook:` pipes to `emit.ts hook`.
 */
import { inflateSync } from 'node:zlib';
import { agyPreInvocation, agyPreToolUse, agyStop, runCommand } from '../../../../fixtures/agy-hook-payloads.ts';
import {
  FAKE_KEY,
  GROK_COMMAND,
  KEYED_DESCRIPTION,
  agentInput,
  agentLaunched,
  bashOutput,
  notification,
  permissionRequest,
  postToolUse,
  preToolUse,
  stop,
  subagentStart,
  subagentStop,
} from '../../../../fixtures/hook-payloads.ts';
import { MODEL_IDS, type Facing, type ModelId, type OfficeStateDump, type Tile } from '../../../../src/shared/types.ts';

export class UsageError extends Error {}
export const usage = (message: string): never => {
  throw new UsageError(message);
};

/** Names that become file or folder names in the evidence dir. */
export const SAFE_NAME = /^[\w.-]+$/;

/**
 * Splits text into words the way a shell would, without running one: whitespace separates words, quotes group them,
 * and quoted and bare pieces next to each other join into one word. Single quotes keep everything. Inside double
 * quotes `\` escapes only `"` and `\`, so a Windows path keeps its separators. An unclosed quote is an error.
 */
export function splitArgs(text: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (word !== null) words.push(word);
      word = null;
      continue;
    }
    word ??= '';
    if (ch !== '"' && ch !== "'") {
      word += ch;
      continue;
    }
    let j = i + 1;
    for (; j < text.length && text[j] !== ch; j++) {
      const escapes = ch === '"' && text[j] === '\\' && (text[j + 1] === '"' || text[j + 1] === '\\');
      word += escapes ? text[++j] : text[j];
    }
    if (j >= text.length) usage(`unclosed ${ch} in: ${text}`);
    i = j;
  }
  if (word !== null) words.push(word);
  return words;
}

// ---- wait-state conditions ---------------------------------------------------------------------

/**
 * One creature, as `creature:<selector>.` names it: a model id for a fixed creature (`opus`; `sonnet` is Melo, Sonnet
 * itself), or `subagent:<agentId>` for a subagent's own creature (M4 D6).
 */
export type CreatureSelector = ModelId | `subagent:${string}`;

/** `<path>=<value>`, where the path starts at the state root or at one creature (`creature:<selector>.`). */
export interface Condition {
  text: string;
  creature: CreatureSelector | null;
  path: string[];
  value: string;
}

const SEGMENT = /^([A-Za-z_]\w*|\d+)$/;
const SUBAGENT = /^subagent:[\w-]+$/;

/** The creature a selector names, by its instanceId, or undefined when it is not on screen. */
export const creatureIn = (state: OfficeStateDump, selector: CreatureSelector) =>
  state.creatures.find((c) => c.instanceId === (selector.startsWith('subagent:') ? selector : `model:${selector}`));

export function parseCondition(text: string): Condition {
  const at = text.indexOf('=');
  if (at < 1) return usage(`wait-state needs <path>=<value>: ${text}`);
  let path = text.slice(0, at);
  let creature: CreatureSelector | null = null;
  if (path.startsWith('creature:')) {
    const [id, ...rest] = path.slice('creature:'.length).split('.');
    if (!MODEL_IDS.includes(id as ModelId) && !SUBAGENT.test(id)) usage(`wait-state: no creature ${id} (have: ${MODEL_IDS.join(', ')}, subagent:<agentId>)`);
    if (rest.length === 0) usage(`wait-state: name a field of creature ${id}, e.g. creature:${id}.state=idle`);
    creature = id as CreatureSelector;
    path = rest.join('.');
  }
  const segments = path.split('.');
  if (!segments.every((s) => SEGMENT.test(s))) usage(`wait-state: a path is dot-separated names or indexes: ${text}`);
  return { text, creature, path: segments, value: text.slice(at + 1) };
}

/** What the condition's path holds in `state`, or undefined when the path does not exist. Own properties only. */
export function valueAt(state: OfficeStateDump, c: Condition): unknown {
  let node: unknown = c.creature === null ? state : creatureIn(state, c.creature);
  for (const key of c.path) {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, key)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** A string matches its text as written; anything else matches its JSON (`5`, `null`, `true`, `{"x":8,"y":6}`). */
export const holds = (state: OfficeStateDump, c: Condition): boolean => {
  const actual = valueAt(state, c);
  return typeof actual === 'string' ? actual === c.value : JSON.stringify(actual) === c.value;
};

// ---- Tiles -------------------------------------------------------------------------------------

/** Next to each other in one of the four directions a visitor stands. */
export const nextTo = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
/** The way to face from `from` to look at a tile next to it. */
export const facingTo = (from: Tile, to: Tile): Facing => (to.x > from.x ? 'right' : to.x < from.x ? 'left' : to.y < from.y ? 'up' : 'down');

// ---- Hook payloads for emit-hook ---------------------------------------------------------------

/** The agy call the inspect card opens on. Its command never reaches the card; its description, which also carries the key, does, masked. */
export const KEYED_AGY_COMMAND = `GEMINI_API_KEY=${FAKE_KEY} agy -p "review the diff" --model gemini-4-neon-high`;
export const VERIFY_AGENT_ID = 'agent-verify-1';
/** The plain descriptions the calls give, which the office shows as their task. */
export const AGY_DESCRIPTION = 'Neon：審查這次的 diff';
export const GROK_DESCRIPTION = 'Grok：查 Phaser 4 的社群反應';

/** Raw Claude Code hook payloads by name, built from the measured shapes in fixtures/hook-payloads.ts. */
export const HOOK_PAYLOADS = {
  'permission-bash': permissionRequest('Bash', { command: 'rm -rf build' }),
  'agy-neon': preToolUse('Bash', { command: 'agy -p "review the diff" --model gemini-4-neon-high', description: AGY_DESCRIPTION }, 'toolu_verify_agy'),
  'agy-neon-key': preToolUse('Bash', { command: KEYED_AGY_COMMAND, description: KEYED_DESCRIPTION }, 'toolu_verify_agy_key'),
  'grok-search': preToolUse('Bash', { command: 'grok -p "what do people say about Phaser 4"', description: GROK_DESCRIPTION }, 'toolu_verify_grok'),
  'subagent-start': subagentStart(VERIFY_AGENT_ID, 'Explore'),
  'subagent-launched': postToolUse('Agent', agentInput('Explore'), 'toolu_verify_agent', agentLaunched(VERIFY_AGENT_ID, 'claude-sonnet-5')),
  'subagent-stop': subagentStop(VERIFY_AGENT_ID, 'Explore'),
  'opus-stop': stop(),
  'grok-call': preToolUse('Bash', { command: GROK_COMMAND, description: GROK_DESCRIPTION }, 'toolu_verify_grok_call'),
  'grok-done': postToolUse('Bash', { command: GROK_COMMAND, description: GROK_DESCRIPTION }, 'toolu_verify_grok_call', bashOutput('people like it')),
  'idle-prompt': notification('idle_prompt'),
  // agy's own hook, from an agy the user started (emit.ts hook without --from-claude or --as-controller): it thinks, runs a test, stops.
  'agy-own-think': agyPreInvocation(0),
  'agy-own-run': agyPreToolUse(runCommand('call_verify_agy_run')),
  'agy-own-stop': agyStop(),
} as const;
export type HookName = keyof typeof HOOK_PAYLOADS;

/**
 * The records of a JSON-lines file another process appends to. Only lines that end in a newline count:
 * the file may exist empty, or end in half a line, while that process is mid-write.
 */
export function completeJsonLines(text: string): unknown[] {
  return text
    .split('\n')
    .slice(0, -1)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as unknown);
}

// ---- Actions -----------------------------------------------------------------------------------

export const WAIT_STATE_MS = 10_000;

export type Action =
  | { kind: 'press'; key: string }
  | { kind: 'hold'; key: string; ms: number }
  /** A left click on the middle of a map tile; the step waits until the click walk it starts is over. */
  | { kind: 'click'; tile: Tile }
  | { kind: 'wait'; ms: number }
  | { kind: 'state'; label: string }
  /** `clip`, a page rectangle, is for journeys only: `--do` has no syntax for it. */
  | { kind: 'shot'; label: string; clip?: { x: number; y: number; width: number; height: number } }
  | { kind: 'focus'; target: 'other' | 'office' }
  | { kind: 'emit'; args: string[] }
  | { kind: 'emit-hook'; name: HookName }
  /**
   * For journeys only, which `--do` has no syntax for: a hook payload the journey builds (a subagent's own tool call, a
   * session's cwd), piped to `emit.ts hook` like `emit-hook`. `ts` backdates the line.
   */
  | { kind: 'hook'; label: string; payload: object; ts?: string }
  | { kind: 'wait-state'; condition: Condition; timeoutMs: number };

export function parseAction(token: string): Action {
  const colon = token.indexOf(':');
  const kind = colon < 0 ? token : token.slice(0, colon);
  const rest = colon < 0 ? '' : token.slice(colon + 1);
  const [a, b] = rest.split(':');
  const ms = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : usage(`${token}: needs a time in ms`));
  if (kind === 'press' && a) return { kind, key: a };
  if (kind === 'hold' && a) return { kind, key: a, ms: ms(b) };
  if (kind === 'click') {
    const at = /^(\d+),(\d+)$/.exec(rest);
    return at ? { kind, tile: { x: Number(at[1]), y: Number(at[2]) } } : usage(`${token}: needs a map tile, e.g. click:12,12`);
  }
  if (kind === 'wait') return { kind, ms: ms(a) };
  if (kind === 'state' || kind === 'shot') {
    const label = a || kind;
    return SAFE_NAME.test(label) ? { kind, label } : usage(`${token}: a label may hold only letters, digits, '.', '_' and '-'`);
  }
  if (kind === 'focus' && (a === 'other' || a === 'office')) return { kind, target: a };
  if (kind === 'emit') {
    const args = splitArgs(rest);
    return args.length ? { kind, args } : usage(`${token}: needs emit.ts arguments, e.g. emit:"quota --model neon --remaining 5"`);
  }
  if (kind === 'emit-hook') {
    return Object.hasOwn(HOOK_PAYLOADS, rest) ? { kind, name: rest as HookName } : usage(`${token}: no hook payload ${rest} (have: ${Object.keys(HOOK_PAYLOADS).join(', ')})`);
  }
  if (kind === 'wait-state') return { kind, condition: parseCondition(rest), timeoutMs: WAIT_STATE_MS };
  return usage(`unknown action: ${token}`);
}

/** `--do` text: words split like a shell would, so an action can hold quoted spaces. */
export const parseActions = (text: string): Action[] => splitArgs(text).map(parseAction);

export function describe(a: Action): string {
  if (a.kind === 'emit') return `emit:${a.args.map((w) => (/[\s"']/.test(w) || w === '' ? JSON.stringify(w) : w)).join(' ')}`;
  if (a.kind === 'emit-hook') return `emit-hook:${a.name}`;
  if (a.kind === 'hook') return `hook:${a.label}${a.ts ? ` --ts ${a.ts}` : ''}`;
  if (a.kind === 'wait-state') return `wait-state:${a.condition.text}`;
  if (a.kind === 'click') return `click:${a.tile.x},${a.tile.y}`;
  return [a.kind, 'key' in a ? a.key : '', 'ms' in a ? a.ms : '', 'label' in a ? a.label : '', 'target' in a ? a.target : ''].filter((x) => x !== '').join(':');
}

// ---- Setup options -----------------------------------------------------------------------------

/**
 * `--idle-ms <ms>` and `--idle-seed <n>` as the app's env (M4 D5): a run idles only when it asks to, and only that
 * run's app gets the variables. The app ignores a bad value, so the driver refuses one instead: a threshold is a whole
 * number of ms of at least 1, a seed a whole number, and a seed alone would do nothing.
 */
export function idleEnv(ms: string | undefined, seed: string | undefined): Record<string, string> {
  if (ms === undefined) return seed === undefined ? {} : usage('--idle-seed needs --idle-ms: without a threshold the office never idles');
  if (!/^[1-9]\d*$/.test(ms) || !Number.isSafeInteger(Number(ms))) usage(`--idle-ms needs a whole number of ms, at least 1: ${ms}`);
  if (seed !== undefined && (!/^\d+$/.test(seed) || !Number.isSafeInteger(Number(seed)))) usage(`--idle-seed needs a whole number: ${seed}`);
  return { PIXEL_OFFICE_IDLE_MS: ms, ...(seed !== undefined && { PIXEL_OFFICE_IDLE_SEED: seed }) };
}

// ---- Screen pixels -----------------------------------------------------------------------------

/**
 * The RGB of a one-pixel PNG, as `0xRRGGBB`, from a screenshot clipped to one CSS pixel. A single row has no row
 * above and no pixel to the left, so every filter leaves its bytes as they are: the first three after the filter byte.
 */
export function onePixelRgb(png: Buffer): number {
  const data: Buffer[] = [];
  for (let at = 8; at + 8 <= png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const [, r, g, b] = inflateSync(Buffer.concat(data));
  return (r << 16) | (g << 8) | b;
}
