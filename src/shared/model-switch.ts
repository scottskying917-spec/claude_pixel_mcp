/**
 * The model switch menu's rules (plan correction 15, M2.5): how `agy models` lines become rows (12/9 第 2 點),
 * and which controller ids and Claude Code launches are safe to start. No Node or DOM imports: main and renderer share it.
 */
import type { LoginState } from './accounts.ts';
import { CLAUDE_MODELS, CODEX_EFFORTS, EFFORTS, type AgyModelEntry, type ClaudeLaunch, type ClaudeModel, type CodexEffort, type CodexLaunch, type ControllerId, type CreatureSnapshot, type Effort, type FindMeEntry, type ModelRowEffort, type ModelSwitchRow, type NormalizedQuota, type OfficeSnapshot } from './types.ts';

/**
 * What a new agy session is told to do. Fixed text, never user input. It holds none of `'"\`;%&|<>^$`,
 * so wt, cmd and PowerShell all pass it through as is (D6).
 */
export const HANDOFF_PROMPT = '用 UTF-8 讀 .ai/STATE.md（PowerShell 用 Get-Content -Encoding utf8），有 .ai/HANDOFF-agy.md 也讀，接續未完成的工作。';

/** The prompt before 12/10 第 6 點: conversations started with it still show as a hand-off. */
export const OLD_HANDOFF_PROMPT = '讀 .ai/STATE.md（如果有 .ai/HANDOFF-agy.md 也讀），接續未完成的工作。';

/** A `claude-*` or `gemini-*` id of lowercase letters, digits and dashes, at most 64 characters: safe on any command line. */
const AGY_MODEL_ID = /^(?:claude|gemini)-[a-z0-9-]{1,57}$/;
const AGY_PREFIX = 'agy:';
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

export const isValidAgyModelId = (id: string): boolean => AGY_MODEL_ID.test(id);

/**
 * The `claude-*` and `gemini-*` models in `agy models` output, in agy's order (D3). Only `id<TAB>name` lines count,
 * so the `Fetching available models...` line is skipped wherever it lands. A repeated id keeps its first line.
 */
export function parseAgyModels(text: string): AgyModelEntry[] {
  const models = new Map<string, AgyModelEntry>();
  for (const line of text.split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const id = line.slice(0, tab).trim();
    if (!isValidAgyModelId(id) || models.has(id)) continue;
    const name = line.slice(tab + 1).replace(CONTROL_CHARS, '').trim();
    models.set(id, { id, name: name || id });
  }
  return [...models.values()];
}

const EFFORT_SUFFIX = new RegExp(`^(.+)-(${EFFORTS.join('|')})$`);
/** agy's name for one effort of a model, e.g. 「Gemini 4 Neon (High)」: only that tail goes, never another parenthesis. */
const EFFORT_NAME = /\s*\((?:low|medium|high|xhigh|max)\)$/i;
const EFFORT_LABEL: Readonly<Record<Effort, string>> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max' };
const CLAUDE_LABEL: Readonly<Record<ClaudeModel, string>> = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable' };
/**
 * Where a Claude row's effort starts: Claude Code's own default for its 5.5 models (D4). The row still passes
 * `--model` and `--effort` on Enter, so the choice shown is the one that runs, whatever the user's own settings say.
 */
const CLAUDE_START: Effort = 'medium';
const AGY_START: Effort = 'high';
/** Codex's own default reasoning effort. */
const CODEX_START: CodexEffort = 'medium';

export const effortLabel = (effort: Effort): string => EFFORT_LABEL[effort];

const isEffort = (value: unknown): value is Effort => (EFFORTS as readonly unknown[]).includes(value);
const isClaudeModel = (value: unknown): value is ClaudeModel => (CLAUDE_MODELS as readonly unknown[]).includes(value);

const isCodexEffort = (value: unknown): value is CodexEffort => (CODEX_EFFORTS as readonly unknown[]).includes(value);

/** A whitelisted Codex effort from outside (the renderer, `controller.json`); null for anything else. */
export function parseCodexLaunch(raw: unknown): CodexLaunch | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { effort } = raw as { effort?: unknown };
  return isCodexEffort(effort) ? { effort } : null;
}

/** A whitelisted Claude Code model and effort from outside (the renderer, `controller.json`); null for anything else. */
export function parseClaudeLaunch(raw: unknown): ClaudeLaunch | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { model, effort } = raw as { model?: unknown; effort?: unknown };
  return isClaudeModel(model) && isEffort(effort) ? { model, effort } : null;
}

/** What the menu marks current and starts on: the controller, and for Claude Code and Codex the launch each last started with. */
export interface CurrentModel {
  controller: ControllerId;
  /** Null when Claude Code last started without one (before 12/9): its own default, Opus at Medium. */
  claude: ClaudeLaunch | null;
  /** Null when Codex never started from the menu: it starts on Medium. */
  codex: CodexLaunch | null;
}

/** What the menu knows of Codex: whether it is on PATH, and its login as last checked (第 4 點). */
export interface CodexAccount {
  installed: boolean;
  login: LoginState;
}

export const CODEX_LOGIN_FIRST = 'ChatGPT（Codex）還沒登入：先選下面的「串接模型」登入';

/** The effort to start on: `wanted` when the row has it, else the row's first. */
const startAt = (efforts: readonly ModelRowEffort[], wanted: (e: ModelRowEffort) => boolean) => Math.max(0, efforts.findIndex(wanted));

function claudeRow(model: ClaudeModel, current: CurrentModel): ModelSwitchRow {
  const saved = current.controller === 'claude' ? (current.claude ?? { model: 'opus', effort: CLAUDE_START }) : null;
  const isCurrent = saved?.model === model;
  const efforts = EFFORTS.map((effort): ModelRowEffort => ({ effort, controller: 'claude', claude: { model, effort }, codex: null }));
  const effort = isCurrent ? saved.effort : CLAUDE_START;
  return { key: `claude:${model}`, label: `Claude Code · ${CLAUDE_LABEL[model]}`, note: '', efforts, start: startAt(efforts, (e) => e.effort === effort), current: isCurrent, blocked: null };
}

/**
 * Codex's row (第 4 點): its own default model at each effort, on the effort it last started with. Marked and blocked
 * while its last check said it is logged out.
 */
function codexRow(current: CurrentModel, account: CodexAccount): ModelSwitchRow {
  const efforts = CODEX_EFFORTS.map((effort): ModelRowEffort => ({ effort, controller: 'codex', claude: null, codex: { effort } }));
  const effort = current.codex?.effort ?? CODEX_START;
  const loggedOut = account.login === 'logged_out';
  return {
    key: 'codex',
    label: 'ChatGPT · Codex',
    note: `（預設模型）${loggedOut ? '（未登入）' : ''}`,
    efforts,
    start: startAt(efforts, (e) => e.effort === effort),
    current: current.controller === 'codex',
    blocked: loggedOut ? CODEX_LOGIN_FIRST : null,
  };
}

/**
 * The switch menu's rows (D2): Claude Code's four aliases, each at every effort; Codex once it is installed (第 4 點);
 * then agy's models, one row per id minus its effort suffix, named as agy names it less the trailing 「 (High)」:
 * `claude-*` ones, `gemini-*` ones, then those listed without an effort (the Orchestrators), each group in agy's order
 * and its efforts lowest first.
 */
export function buildModelRows(agyModels: readonly AgyModelEntry[], current: CurrentModel, codex: CodexAccount = { installed: false, login: 'unknown' }): ModelSwitchRow[] {
  const grouped = new Map<string, { name: string; efforts: (ModelRowEffort & { effort: Effort })[] }>();
  const plain: ModelSwitchRow[] = [];
  const row = (key: string, name: string, efforts: ModelRowEffort[]): ModelSwitchRow => {
    const now = efforts.findIndex((e) => e.controller === current.controller);
    return { key: `agy:${key}`, label: `agy · ${name}`, note: '', efforts, start: now >= 0 ? now : startAt(efforts, (e) => e.effort === AGY_START), current: now >= 0, blocked: null };
  };
  for (const { id, name } of agyModels) {
    const controller: ControllerId = `${AGY_PREFIX}${id}`;
    const match = EFFORT_SUFFIX.exec(id);
    if (match === null) {
      plain.push(row(id, name, [{ effort: null, controller, claude: null, codex: null }]));
      continue;
    }
    const group = grouped.get(match[1]) ?? { name: name.replace(EFFORT_NAME, '') || name, efforts: [] };
    group.efforts.push({ effort: match[2] as Effort, controller, claude: null, codex: null });
    grouped.set(match[1], group);
  }
  const effortRows = [...grouped].map(([base, { name, efforts }]) =>
    row(base, name, efforts.sort((a, b) => EFFORTS.indexOf(a.effort) - EFFORTS.indexOf(b.effort))),
  );
  // A stable sort keeps agy's order within each part.
  const claudeFirst = effortRows.sort((a, b) => Number(!a.key.startsWith('agy:claude-')) - Number(!b.key.startsWith('agy:claude-')));
  return [...CLAUDE_MODELS.map((model) => claudeRow(model, current)), ...(codex.installed ? [codexRow(current, codex)] : []), ...claudeFirst, ...plain];
}

/** `claude`, `codex`, or `agy:` plus a whitelisted model id; null for anything else. */
export function parseControllerId(value: unknown): ControllerId | null {
  if (value === 'claude' || value === 'codex') return value;
  if (typeof value !== 'string' || !value.startsWith(AGY_PREFIX)) return null;
  return isValidAgyModelId(value.slice(AGY_PREFIX.length)) ? (value as ControllerId) : null;
}

/** The agy model a controller runs, or null for Claude Code and Codex. */
export const agyModelOf = (controller: ControllerId): string | null => (controller.startsWith(AGY_PREFIX) ? controller.slice(AGY_PREFIX.length) : null);

/** A menu choice from the renderer: a valid controller id whose agy model is one agy listed. */
export function validateControllerSelection(raw: unknown, allowedModelIds: ReadonlySet<string>): ControllerId | null {
  const controller = parseControllerId(raw);
  if (controller === null) return null;
  const model = agyModelOf(controller);
  return model === null || allowedModelIds.has(model) ? controller : null;
}

/** Opus's quota running out is the one call whose toast or banner opens the model switch menu (M5). */
export const opensModelMenu = (entry: Pick<FindMeEntry, 'reason'>): boolean => entry.reason === 'opus_exhausted';

/** What the menu needs from the office: the controller and each creature's quota status. */
export type QuotaView = Pick<OfficeSnapshot, 'controller'> & { creatures: readonly (Pick<CreatureSnapshot, 'instanceId'> & { quota: Pick<NormalizedQuota, 'status'> })[] };

/** Whether the menu should start on agy's Opus: Opus has run out while Claude Code is still the controller (M5). */
export function prefersAgyOpus(view: QuotaView): boolean {
  return view.controller === 'claude' && view.creatures.some((c) => c.instanceId === 'model:opus' && c.quota.status === 'exhausted');
}
