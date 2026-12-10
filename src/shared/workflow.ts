/**
 * The workflow board (M8): which model takes each role of the multi-model workflow, the options each role offers with
 * 「（推薦）」 on its default, the built-in and saved templates, `workflow.json`, the rules file the office writes for
 * Claude Code, and the quota notices (a weekly reset, a temporary workflow running out). Pure: main and renderer share it.
 */
import type { LoginState } from './accounts.ts';
import { codexLongWindow, type CodexUsage } from './codex-usage.ts';
import { findAgyGroup, isIsoDate, type QuotaLine } from './formats.ts';
import { lookOfModel } from './looks.ts';
import { geminiCreatureOf } from './model-detector.ts';
import { agyModelOf, isValidAgyModelId } from './model-switch.ts';
import { AGY_STALE_MS, CODEX_STALE_MS, LOW_QUOTA_PCT, STATUSLINE_STALE_MS, normalizeAgyClaudeQuota, normalizeClaudeQuota, normalizeCodexQuota, normalizeGeminiQuota, type QuotaInputs } from './quota-normalizer.ts';
import { MODEL_IDS, type ControllerId, type FindMeCall, type ModelId } from './types.ts';

// ---- Roles, runners and options ----

export const WORKFLOW_ROLES = ['analysis', 'review', 'risky_review', 'google', 'x', 'bulk_read'] as const;
export type WorkflowRole = (typeof WORKFLOW_ROLES)[number];

export const ROLE_NAMES: Readonly<Record<WorkflowRole, string>> = {
  analysis: '階段 1 分析',
  review: '一般審查',
  risky_review: '高風險審查',
  google: 'Google 研究',
  x: 'X 研究',
  bulk_read: '大量讀檔、log',
};

export const CLAUDE_MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const;
export type ClaudeModel = (typeof CLAUDE_MODELS)[number];
export type SubagentEffort = 'medium' | 'high';

/** Who does a role's work. */
export type Runner =
  | { kind: 'controller' }
  | { kind: 'websearch' }
  | { kind: 'subagent'; model: ClaudeModel; effort: SubagentEffort }
  | { kind: 'agy'; model: string }
  | { kind: 'grok' }
  /** `codex exec -s read-only` (12/9 第 4 點): reads, never writes. */
  | { kind: 'codex' };

/** An option's id is its runner's: the same runner has the same id in every role. */
export type OptionId = 'controller' | 'websearch' | 'grok' | 'codex' | `agy:${string}` | `sub:${ClaudeModel}-${SubagentEffort}`;

export const runnerId = (r: Runner): OptionId =>
  r.kind === 'agy' ? `agy:${r.model}` : r.kind === 'subagent' ? `sub:${r.model}-${r.effort}` : r.kind;

export interface RoleOption {
  id: OptionId;
  runner: Runner;
  /** Plain text, without 「（推薦）」. */
  label: string;
  /** The role's default, the standard workflow in CLAUDE.md: the first option. */
  recommended: boolean;
}

const MODEL_NAMES: Readonly<Record<ClaudeModel, string>> = { fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
const NEON = 'gemini-4-neon-high';
const agy = (model: string, label: string) => ({ runner: { kind: 'agy', model } as Runner, label });
const sub = (model: ClaudeModel, effort: SubagentEffort) => ({ runner: { kind: 'subagent', model, effort } as Runner, label: `${MODEL_NAMES[model]} 子代理 ${effort}` });
const CONTROLLER = { runner: { kind: 'controller' } as Runner, label: '主控自己做' };
const WEBSEARCH = { runner: { kind: 'websearch' } as Runner, label: '主控直接用 WebSearch' };
const NEON_HIGH = agy(NEON, 'Neon High');
const CARBON_HIGH = agy('gemini-4-carbon-high', 'Carbon High');
const HYDROGEN_HIGH = agy('gemini-4-hydrogen-high', 'Hydrogen High');
const CODEX = { runner: { kind: 'codex' } as Runner, label: 'Codex（唯讀）' };

const options = (...list: { runner: Runner; label: string }[]): readonly RoleOption[] => list.map((o, i) => ({ id: runnerId(o.runner), ...o, recommended: i === 0 }));

/**
 * Each role's options (plan D3), the recommended one first. Grok appears only under X research: no code work uses Grok.
 * Codex (第 4 點) only where reading is the work: analysis, the reviews and bulk reading, never research.
 */
export const ROLE_OPTIONS: Readonly<Record<WorkflowRole, readonly RoleOption[]>> = {
  analysis: options(NEON_HIGH, CARBON_HIGH, HYDROGEN_HIGH, CONTROLLER, sub('fable', 'medium'), sub('sonnet', 'high'), CODEX),
  review: options(NEON_HIGH, CARBON_HIGH, HYDROGEN_HIGH, sub('fable', 'medium'), sub('opus', 'medium'), sub('sonnet', 'high'), sub('sonnet', 'medium'), CODEX),
  risky_review: options(NEON_HIGH, agy('gemini-4-neon-xhigh', 'Neon XHigh'), CARBON_HIGH, sub('fable', 'medium'), sub('opus', 'high'), sub('sonnet', 'high'), CODEX),
  // Google research is the controller's own WebSearch by default, side by side with X research (12/10).
  google: options(WEBSEARCH, NEON_HIGH, HYDROGEN_HIGH, sub('sonnet', 'medium')),
  x: options({ runner: { kind: 'grok' }, label: 'Grok' }, agy(NEON, 'Neon（限定 site:x.com）'), WEBSEARCH),
  bulk_read: options(NEON_HIGH, HYDROGEN_HIGH, sub('haiku', 'medium'), sub('sonnet', 'medium'), CODEX),
};

export const optionOf = (role: WorkflowRole, id: string): RoleOption | undefined => ROLE_OPTIONS[role].find((o) => o.id === id);

/** An option's text as the board shows it: 「（推薦）」 after the default. */
export const optionLabel = (o: RoleOption): string => (o.recommended ? `${o.label}（推薦）` : o.label);

/** The agy model an option runs, or null. */
export const agyModelOfOption = (o: RoleOption): string | null => (o.runner.kind === 'agy' ? o.runner.model : null);

/** The runner's short name for the board's flow line. */
export function shortName(r: Runner): string {
  switch (r.kind) {
    case 'controller':
      return '主控';
    case 'websearch':
      return '主控 WebSearch';
    case 'subagent':
      return MODEL_NAMES[r.model];
    case 'grok':
      return 'Grok';
    case 'codex':
      return 'Codex';
    case 'agy': {
      const family = agyFamily(r.model);
      return family === null ? r.model : family[0].toUpperCase() + family.slice(1);
    }
  }
}

const AGY_FAMILIES = ['neon', 'carbon', 'hydrogen', 'opus', 'sonnet'] as const;
const agyFamily = (model: string): string | null => AGY_FAMILIES.find((f) => model.split('-').includes(f)) ?? null;

// ---- Assignments and templates ----

/** Which option each role uses. */
export type Assignment = Readonly<Record<WorkflowRole, OptionId>>;

export const STANDARD_ASSIGNMENT: Assignment = Object.freeze(Object.fromEntries(WORKFLOW_ROLES.map((role) => [role, ROLE_OPTIONS[role][0].id])) as Record<WorkflowRole, OptionId>);

/** An assignment from outside (the renderer, `workflow.json`): every role, each with one of its own options; nothing else. */
export function parseAssignment(raw: unknown): Assignment | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const entries = Object.entries(raw);
  if (entries.length !== WORKFLOW_ROLES.length) return null;
  const out: Partial<Record<WorkflowRole, OptionId>> = {};
  for (const role of WORKFLOW_ROLES) {
    const id = (raw as Record<string, unknown>)[role];
    if (typeof id !== 'string' || !Object.hasOwn(raw, role)) return null;
    const option = optionOf(role, id);
    if (!option) return null;
    out[role] = option.id;
  }
  return out as Assignment;
}

export const sameAssignment = (a: Assignment, b: Assignment): boolean => WORKFLOW_ROLES.every((role) => a[role] === b[role]);

export type BuiltInTemplateId = 'standard' | 'claude-only' | 'save-quota';
export type TemplateId = BuiltInTemplateId | `custom-${number}`;

export interface WorkflowTemplate {
  id: TemplateId;
  /** Plain text. A custom template's is 「自訂 N」; `templateLabel` adds its date. */
  name: string;
  builtIn: boolean;
  assignment: Assignment;
  /** ISO 8601; null for a built-in template. */
  savedAt: string | null;
}

const builtIn = (id: BuiltInTemplateId, name: string, assignment: Assignment): WorkflowTemplate => ({ id, name, builtIn: true, assignment, savedAt: null });

/** Plan D4. They can be neither deleted nor overwritten. */
export const BUILT_IN_TEMPLATES: readonly WorkflowTemplate[] = [
  builtIn('standard', '標準分工（推薦）', STANDARD_ASSIGNMENT),
  // Gemini running low: the temporary workflow of 12/8.
  builtIn('claude-only', '只用 Claude', { analysis: 'controller', review: 'sub:sonnet-high', risky_review: 'sub:fable-medium', google: 'websearch', x: 'grok', bulk_read: 'sub:haiku-medium' }),
  // Claude and Gemini both tight: no Fable, no Gemini.
  builtIn('save-quota', '省額度', { analysis: 'controller', review: 'sub:sonnet-medium', risky_review: 'sub:sonnet-high', google: 'websearch', x: 'grok', bulk_read: 'sub:haiku-medium' }),
];

export const MAX_CUSTOM_TEMPLATES = 9;
const CUSTOM_ID = /^custom-([1-9][0-9]?)$/;
const customName = (n: string) => `自訂 ${n}`;

/** `MM/DD HH:mm` in local time. */
export function shortTime(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** A template as the board lists it: a custom one with the date it was saved. */
export const templateLabel = (t: WorkflowTemplate): string => (t.savedAt === null ? t.name : `${t.name}（${shortTime(Date.parse(t.savedAt)).slice(0, 5)}）`);

/** The first template whose assignment is `a`, built-in ones first. */
export const matchTemplate = (a: Assignment, templates: readonly WorkflowTemplate[]): WorkflowTemplate | null => templates.find((t) => sameAssignment(t.assignment, a)) ?? null;

/** 「自訂 N」 with the smallest N not in use, saved at `now`; null once there are `MAX_CUSTOM_TEMPLATES`. */
export function newCustomTemplate(custom: readonly WorkflowTemplate[], assignment: Assignment, now: Date): WorkflowTemplate | null {
  if (custom.length >= MAX_CUSTOM_TEMPLATES) return null;
  const used = new Set(custom.map((t) => t.id));
  let n = 1;
  while (used.has(`custom-${n}`)) n++;
  return { id: `custom-${n}`, name: customName(String(n)), builtIn: false, assignment, savedAt: now.toISOString() };
}

// ---- Desk labels (12/9 第 3 點) ----

/** A role as a desk's label names it. */
export const ROLE_SHORT_NAMES: Readonly<Record<WorkflowRole, string>> = { analysis: '分析', review: '審查', risky_review: '高風險', google: 'Google', x: 'X', bulk_read: '讀檔' };

/**
 * The desk a runner's work lands on, as the office routes events: the controller's for the controller and its
 * WebSearch, Sonnet's for every Claude subagent, the Gemini creature an agy model runs as, and Grok's. Codex has no
 * desk of its own: its roles are listed at Sonnet's, beside the other helpers (第 4 點).
 */
export function deskOf(r: Runner): ModelId {
  switch (r.kind) {
    case 'controller':
    case 'websearch':
      return 'opus';
    case 'subagent':
    case 'codex':
      return 'sonnet';
    case 'grok':
      return 'grok';
    case 'agy':
      return geminiCreatureOf(r.model) ?? 'neon';
  }
}

/**
 * The line under each fixed desk: the roles it covers in `a`, in role order. The controller's desk says 主控 first;
 * Sonnet's desk holds the subagents' roles, each with its model; a role whose agy model looks unlike its desk names it
 * (Carbon at Neon's). Codex's roles get a line of their own at Sonnet's, first so a crowded one-line label still shows
 * it (「Codex：審查」). Empty for a desk with no role but the controller's.
 */
export function deskLabels(a: Assignment): Readonly<Record<ModelId, string>> {
  const roles = Object.fromEntries(MODEL_IDS.map((id) => [id, [] as string[]])) as Record<ModelId, string[]>;
  const codex: string[] = [];
  for (const role of WORKFLOW_ROLES) {
    const { runner } = optionOf(role, a[role])!;
    if (runner.kind === 'codex') {
      codex.push(ROLE_SHORT_NAMES[role]);
      continue;
    }
    const desk = deskOf(runner);
    const model = runner.kind === 'subagent' ? MODEL_NAMES[runner.model] : runner.kind === 'agy' && lookOfModel(runner.model) !== desk ? shortName(runner) : null;
    // Half-width brackets: the label has two short lines under the desk.
    roles[desk].push(model === null ? ROLE_SHORT_NAMES[role] : `${ROLE_SHORT_NAMES[role]}(${model})`);
  }
  return Object.fromEntries(
    MODEL_IDS.map((id) => {
      const list = roles[id].join('、');
      if (id === 'sonnet' && codex.length > 0) return [id, [`Codex：${codex.join('、')}`, ...(list === '' ? [] : [list])].join('\n')];
      if (id !== 'opus') return [id, list];
      return [id, list === '' ? '主控' : `主控：${list}`];
    }),
  ) as Record<ModelId, string>;
}

// ---- How long a workflow lasts (D6) ----

/** The groups whose long reset can end a temporary workflow: agy's weekly ones, and Codex's weekly or monthly one. */
export const RESET_GROUPS = ['gemini', 'agy-claude', 'codex'] as const;
export type ResetGroup = (typeof RESET_GROUPS)[number];
export const EXPIRY_CHOICES = ['none', ...RESET_GROUPS] as const;
export type ExpiryChoice = (typeof EXPIRY_CHOICES)[number];

export type Expiry = { kind: 'none' } | { kind: 'until-reset'; group: ResetGroup; atMs: number };

export const expiryChoiceOf = (e: Expiry): ExpiryChoice => (e.kind === 'none' ? 'none' : e.group);

export const EXPIRY_NAMES: Readonly<Record<ExpiryChoice, string>> = { none: '一直用', gemini: '到 Gemini 每週額度重置', 'agy-claude': '到 agy Claude 每週額度重置', codex: '到 Codex 額度重置' };

/** The reset a temporary workflow waits for, as the rules file names it. */
const EXPIRY_RESET: Readonly<Record<ResetGroup, string>> = { gemini: 'Gemini 每週額度重置', 'agy-claude': 'agy 的 Claude 群組每週額度重置', codex: 'Codex 額度重置' };

/** The expiry as the board's title shows it: nothing, or 「（到 12/13 06:23）」. */
export const expiryNote = (e: Expiry): string => (e.kind === 'none' ? '' : `（到 ${shortTime(e.atMs)}）`);

// ---- workflow.json ----

/** The groups whose weekly reset the office announces (D8; Codex since 第 4 點). */
export const WATCHED_GROUPS = ['claude-code', 'gemini', 'agy-claude', 'codex'] as const;
export type WatchedGroup = (typeof WATCHED_GROUPS)[number];

/** How long a group's long window runs: a week, or a month (Codex's free plan, 12/10 第 6 點). */
export type LongSpan = 'week' | 'month';

/** A group's long window while it is out or low: what a later reset is measured against. */
export interface LowQuota {
  remainingPct: number;
  resetsAtMs: number;
  /** Monthly only for Codex's free plan; a file saved before 12/10 第 6 點 has none, and reads as weekly. */
  span: LongSpan;
}
export type LowQuotas = Readonly<Partial<Record<WatchedGroup, LowQuota>>>;

/** The workflow last written to the rules file. */
export interface ActiveWorkflow {
  assignment: Assignment;
  /** The template it matched when written; null for a mix of options. */
  templateId: TemplateId | null;
  expiry: Expiry;
  appliedAtMs: number;
}

export interface WorkflowFile {
  v: 1;
  /** Null until the user first writes from the board: until then no rules file is written. */
  active: ActiveWorkflow | null;
  custom: WorkflowTemplate[];
  /** The expiry notice for `active` went out; a new write clears it. */
  expiryNoticeSent: boolean;
  /** Kept on disk, so a reset that happened while the office was closed is still announced. */
  lowQuotas: LowQuotas;
}

export const EMPTY_WORKFLOW: WorkflowFile = Object.freeze({ v: 1, active: null, custom: [], expiryNoticeSent: false, lowQuotas: {} });

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isTemplateId = (v: unknown): v is TemplateId => typeof v === 'string' && (BUILT_IN_TEMPLATES.some((t) => t.id === v) || CUSTOM_ID.test(v));

function parseExpiry(raw: unknown): Expiry | null {
  if (!isObject(raw)) return null;
  if (raw.kind === 'none') return { kind: 'none' };
  return raw.kind === 'until-reset' && RESET_GROUPS.includes(raw.group as ResetGroup) && isTime(raw.atMs) ? { kind: 'until-reset', group: raw.group as ResetGroup, atMs: raw.atMs } : null;
}

function parseActive(raw: unknown): ActiveWorkflow | null {
  if (!isObject(raw)) return null;
  const assignment = parseAssignment(raw.assignment);
  const expiry = parseExpiry(raw.expiry);
  if (!assignment || !expiry || !isTime(raw.appliedAtMs) || !(raw.templateId === null || isTemplateId(raw.templateId))) return null;
  return { assignment, templateId: raw.templateId, expiry, appliedAtMs: raw.appliedAtMs };
}

/** A saved template. Its name comes from its id, never from the file: no free text reaches the board or the rules file. */
function parseCustom(raw: unknown): WorkflowTemplate | null {
  const n = isObject(raw) && typeof raw.id === 'string' ? CUSTOM_ID.exec(raw.id)?.[1] : undefined;
  if (n === undefined || !isObject(raw) || !isIsoDate(raw.savedAt)) return null;
  const assignment = parseAssignment(raw.assignment);
  return assignment && { id: `custom-${Number(n)}`, name: customName(n), builtIn: false, assignment, savedAt: raw.savedAt };
}

function parseLowQuotas(raw: unknown): LowQuotas {
  if (!isObject(raw)) return {};
  const out: Partial<Record<WatchedGroup, LowQuota>> = {};
  for (const group of WATCHED_GROUPS) {
    const v = raw[group];
    if (isObject(v) && typeof v.remainingPct === 'number' && v.remainingPct >= 0 && v.remainingPct <= 100 && isTime(v.resetsAtMs)) {
      out[group] = { remainingPct: v.remainingPct, resetsAtMs: v.resetsAtMs, span: v.span === 'month' ? 'month' : 'week' };
    }
  }
  return out;
}

export const WORKFLOW_FILE_BROKEN = '分工設定檔（workflow.json）讀不懂，已略過';
export const WORKFLOW_PART_DROPPED = '分工設定檔裡有讀不懂的項目，已略過';

/**
 * `workflow.json` at the boundary. No file is the empty workflow. A file that is not a v1 object falls back to it with a
 * warning; a bad active workflow or custom template is dropped alone, with a warning.
 */
export function parseWorkflowFile(text: string | null): { file: WorkflowFile; warning: string | null } {
  if (text === null) return { file: EMPTY_WORKFLOW, warning: null };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { file: EMPTY_WORKFLOW, warning: WORKFLOW_FILE_BROKEN };
  }
  if (!isObject(raw) || raw.v !== 1) return { file: EMPTY_WORKFLOW, warning: WORKFLOW_FILE_BROKEN };
  const active = raw.active === null || raw.active === undefined ? null : parseActive(raw.active);
  const rawCustom = Array.isArray(raw.custom) ? raw.custom : [];
  const seen = new Set<string>();
  const custom = rawCustom.map(parseCustom).filter((t): t is WorkflowTemplate => t !== null && !seen.has(t.id) && Boolean(seen.add(t.id))).slice(0, MAX_CUSTOM_TEMPLATES);
  const dropped = (raw.active != null && active === null) || custom.length !== rawCustom.length || (raw.custom !== undefined && !Array.isArray(raw.custom));
  return {
    file: { v: 1, active, custom, expiryNoticeSent: raw.expiryNoticeSent === true, lowQuotas: parseLowQuotas(raw.lowQuotas) },
    warning: dropped ? WORKFLOW_PART_DROPPED : null,
  };
}

export const formatWorkflowFile = (file: WorkflowFile): string => `${JSON.stringify(file, null, 2)}\n`;

// ---- Quota beside each option (D7) ----

export const QUOTA_GROUPS = ['claude-code', 'gemini', 'agy-claude', 'grok', 'codex'] as const;
export type QuotaGroup = (typeof QUOTA_GROUPS)[number];
export const QUOTA_GROUP_NAMES: Readonly<Record<QuotaGroup, string>> = { 'claude-code': 'Claude Code', gemini: 'Gemini', 'agy-claude': 'agy Claude', grok: 'Grok', codex: 'Codex' };

/** The quota a controller spends: Claude Code's, Codex's, or the agy group its model runs on. */
function controllerGroup(controller: ControllerId): QuotaGroup {
  if (controller === 'codex') return 'codex';
  const model = agyModelOf(controller);
  return model === null ? 'claude-code' : model.startsWith('gemini-') ? 'gemini' : 'agy-claude';
}

/** Which quota a runner spends. Subagents are Claude Code's: the rules file only reaches Claude Code (D13). */
export function quotaGroupOf(r: Runner, controller: ControllerId): QuotaGroup {
  switch (r.kind) {
    case 'controller':
    case 'websearch':
      return controllerGroup(controller);
    case 'subagent':
      return 'claude-code';
    case 'grok':
      return 'grok';
    case 'codex':
      return 'codex';
    case 'agy':
      return r.model.startsWith('gemini-') ? 'gemini' : 'agy-claude';
  }
}

/** What the board needs of the quota sources: the office's inputs, with the current room's own STATE.md lines. */
export interface WorkflowQuotaInputs {
  statusline: QuotaInputs['statusline'];
  agyUsage: QuotaInputs['agyUsage'];
  /** The current room's STATE.md 額度 lines (12/10 第 11 點); null without a readable file. */
  roomQuota: QuotaLine[] | null;
  codexUsage: CodexUsage | null;
}

export interface GroupQuota {
  /** 0..100, the long window's share left; null when unknown or unmeasured. */
  longPct: number | null;
  /** How long that window runs: a week, or a month for Codex's free plan. A week when nothing reads. */
  span: LongSpan;
  /** When an exhausted window of the group resets; null while it is not out. */
  pausedUntilMs: number | null;
}

/** A 1970 reset means agy has never used that window: no data. */
const neverUsed = (ms: number) => new Date(ms).getUTCFullYear() === 1970;
const clampPct = (n: number) => Math.min(100, Math.max(0, n));
const AGY_GROUP_MODEL: Readonly<Record<'gemini' | 'agy-claude', string>> = { gemini: 'Gemini 4 Neon', 'agy-claude': 'Claude Opus' };

/** The only conversion from a Codex window's span to a long one. */
const longSpanOf = (span: '7d' | 'month'): LongSpan => (span === 'month' ? 'month' : 'week');

/**
 * A group's long window, whatever its age: a reset is measured against the last reading. Null without one. Weekly for
 * every group but Codex, whose long window is weekly or monthly by its plan (12/10 第 6 點).
 */
export function longReading(inputs: Pick<WorkflowQuotaInputs, 'statusline' | 'agyUsage' | 'codexUsage'>, group: WatchedGroup): LowQuota | null {
  if (group === 'codex') {
    const long = codexLongWindow(inputs.codexUsage);
    if (long === null || long.window.resetsAtMs === null) return null;
    return { remainingPct: clampPct(100 - long.window.usedPercent), resetsAtMs: long.window.resetsAtMs, span: longSpanOf(long.span) };
  }
  if (group === 'claude-code') {
    const week = inputs.statusline?.rate_limits.seven_day;
    return week ? { remainingPct: clampPct(100 - week.used_percentage), resetsAtMs: week.resets_at * 1000, span: 'week' } : null;
  }
  const usage = inputs.agyUsage?.data;
  const bucket = usage && findAgyGroup(usage, AGY_GROUP_MODEL[group])?.buckets.find((b) => b.window === 'weekly');
  if (!bucket) return null;
  const resetsAtMs = Date.parse(bucket.reset_time);
  return neverUsed(resetsAtMs) ? null : { remainingPct: clampPct(bucket.remaining_fraction * 100), resetsAtMs, span: 'week' };
}

/** Each group's long share left (fresh readings only) and whether it is out, as the creatures' colors read it. */
export function groupQuotas(inputs: WorkflowQuotaInputs, nowMs: number): Readonly<Record<QuotaGroup, GroupQuota>> {
  const fresh = {
    'claude-code': inputs.statusline !== null && nowMs - Date.parse(inputs.statusline.updated_at) <= STATUSLINE_STALE_MS,
    gemini: inputs.agyUsage !== null && nowMs - inputs.agyUsage.fetchedAtMs <= AGY_STALE_MS,
    'agy-claude': inputs.agyUsage !== null && nowMs - inputs.agyUsage.fetchedAtMs <= AGY_STALE_MS,
    codex: inputs.codexUsage !== null && nowMs - inputs.codexUsage.atMs <= CODEX_STALE_MS,
  };
  const normalized = {
    'claude-code': normalizeClaudeQuota(inputs.statusline, nowMs),
    gemini: normalizeGeminiQuota(inputs.agyUsage, nowMs),
    'agy-claude': normalizeAgyClaudeQuota(inputs.agyUsage, nowMs),
    codex: normalizeCodexQuota(inputs.codexUsage, nowMs),
  };
  const of = (group: WatchedGroup): GroupQuota => {
    const q = normalized[group];
    const long = longReading(inputs, group);
    return {
      longPct: fresh[group] ? (long?.remainingPct ?? null) : null,
      span: long?.span ?? 'week',
      pausedUntilMs: q.status === 'exhausted' && q.resetsAtEpochMs !== null && q.resetsAtEpochMs > nowMs ? q.resetsAtEpochMs : null,
    };
  };
  return { 'claude-code': of('claude-code'), gemini: of('gemini'), 'agy-claude': of('agy-claude'), codex: of('codex'), grok: { longPct: null, span: 'week', pausedUntilMs: null } };
}

/** The model name a STATE.md 額度 line must hold, as a dash-separated word, to pause a runner; null: none can. */
function familyOf(r: Runner): string | null {
  if (r.kind === 'subagent') return r.model;
  if (r.kind === 'grok' || r.kind === 'codex') return r.kind;
  return r.kind === 'agy' ? agyFamily(r.model) : null;
}

export interface OptionQuota {
  group: QuotaGroup;
  longPct: number | null;
  span: LongSpan;
  /** Grayed until then (D7): its group is out, or the current room's STATE.md pauses its model. Still selectable. */
  pausedUntilMs: number | null;
}

/** An option's quota line and pause, read from its group and the current room's STATE.md. */
export function optionQuota(r: Runner, controller: ControllerId, groups: Readonly<Record<QuotaGroup, GroupQuota>>, roomQuota: readonly QuotaLine[] | null, nowMs: number): OptionQuota {
  const group = quotaGroupOf(r, controller);
  const family = familyOf(r);
  const stateResets = (roomQuota ?? [])
    .filter((line) => family !== null && line.modelId.toLowerCase().split(/[-_.]/).includes(family))
    .map((line) => Date.parse(line.resetsAt))
    .filter((ms) => ms > nowMs);
  const until = [groups[group].pausedUntilMs, ...stateResets].filter((ms): ms is number => ms !== null);
  return { group, longPct: groups[group].longPct, span: groups[group].span, pausedUntilMs: until.length === 0 ? null : Math.max(...until) };
}

const SPAN_NAMES: Readonly<Record<LongSpan, string>> = { week: '每週', month: '每月' };

/** 「Gemini 每週 7%」, 「Codex 每月 100%」, 「Grok 未量測」 or 「Claude Code 每週 --」 when unknown. */
export function quotaText(q: Pick<OptionQuota, 'group' | 'longPct' | 'span'>): string {
  if (q.group === 'grok') return 'Grok 未量測';
  return `${QUOTA_GROUP_NAMES[q.group]} ${SPAN_NAMES[q.span]} ${q.longPct === null ? '--' : `${Math.round(q.longPct)}%`}`;
}

export const pausedText = (untilMs: number): string => `（額度用完，${shortTime(untilMs)} 恢復）`;

/** When a temporary workflow tied to `group` would end: its long window's reset, if one is ahead. */
export function resetTimeOf(inputs: Pick<WorkflowQuotaInputs, 'statusline' | 'agyUsage' | 'codexUsage'>, group: ResetGroup, nowMs: number): number | null {
  const reading = longReading(inputs, group);
  return reading !== null && reading.resetsAtMs > nowMs ? reading.resetsAtMs : null;
}

// ---- pstack seats (D2) ----

/** A model of another vendor than the controller's (Claude): agy's Gemini models, and Codex (OpenAI). */
const otherVendor = (r: Runner) => r.kind === 'codex' || (r.kind === 'agy' && r.model.startsWith('gemini-'));

/**
 * The pstack seats that follow 「一般審查」: interrogate's third reviewer always; arena's second judge only when the
 * reviewer is another vendor's, since a judge must not share the controller's vendor (null: the seat stays empty).
 */
export function pstackSeats(a: Assignment): { interrogate: RoleOption; arenaJudge: RoleOption | null } {
  const review = optionOf('review', a.review)!;
  return { interrogate: review, arenaJudge: otherVendor(review.runner) ? review : null };
}

// ---- Notices (D6, D8) ----

const RESET_SUMMARY: Readonly<Record<WatchedGroup, string>> = {
  'claude-code': 'Claude Code 每週額度恢復了',
  gemini: 'Gemini 每週額度恢復了',
  'agy-claude': 'agy 的 Claude 每週額度恢復了',
  codex: 'Codex 每週額度恢復了',
};
/** Only Codex has a monthly window (its free plan). */
const MONTHLY_RESET_SUMMARY = 'Codex 每月額度恢復了';
export const EXPIRY_SUMMARY = '暫行分工到期，點這裡改回標準分工';

const caller = (model: ModelId, reason: FindMeCall['reason'], id: string, atMs: number, summary: string): FindMeCall => ({
  id: `${reason}:${id}`,
  ts: new Date(atMs).toISOString(),
  model,
  look: model,
  instanceId: `model:${model}`,
  tier: 1,
  reason,
  project: null,
  summary,
});

/** Neon brings the news of a Gemini reset, Opus of Claude Code's, agy's Claude group's or Codex's. */
export const quotaResetCall = (group: WatchedGroup, low: LowQuota, atMs: number): FindMeCall =>
  caller(group === 'gemini' ? 'neon' : 'opus', 'quota_reset', `${group}:${low.resetsAtMs}`, atMs, low.span === 'month' ? MONTHLY_RESET_SUMMARY : RESET_SUMMARY[group]);

export const workflowExpiredCall = (active: ActiveWorkflow, atMs: number): FindMeCall =>
  caller('opus', 'workflow_expired', `${active.appliedAtMs}:${active.expiry.kind === 'none' ? 0 : active.expiry.atMs}`, atMs, EXPIRY_SUMMARY);

/** A temporary workflow whose time has come, and whose notice has not gone out. */
export const expiryDue = (file: WorkflowFile, nowMs: number): boolean =>
  !file.expiryNoticeSent && file.active !== null && file.active.expiry.kind === 'until-reset' && nowMs >= file.active.expiry.atMs;

/**
 * One reading of each group against the low ones remembered (D8). A group out or under 10%, in a window that has not
 * reset yet, is remembered with its reset time. Once that time has passed the reset is announced and forgotten, whatever
 * the readings say: the time comes from the provider, while Claude Code's reading only moves when Claude Code runs and an
 * old reading may still show the last window. A reading whose window already reset is ignored; a group back at 10% or
 * more before its reset is forgotten without a word.
 */
export function trackQuotaResets(low: LowQuotas, readings: Readonly<Partial<Record<WatchedGroup, LowQuota | null>>>, nowMs: number): { low: LowQuotas; resets: WatchedGroup[] } {
  const next: Partial<Record<WatchedGroup, LowQuota>> = {};
  const resets: WatchedGroup[] = [];
  for (const group of WATCHED_GROUPS) {
    const before = low[group];
    const reading = readings[group] ?? null;
    const current = reading !== null && reading.resetsAtMs > nowMs ? reading : null;
    const currentLow = current !== null && current.remainingPct < LOW_QUOTA_PCT ? current : null;
    if (before && nowMs >= before.resetsAtMs) {
      resets.push(group);
      if (currentLow) next[group] = currentLow;
    } else if (current === null) {
      if (before) next[group] = before;
    } else if (currentLow) {
      next[group] = currentLow;
    }
  }
  return { low: next, resets };
}

export const sameLowQuotas = (a: LowQuotas, b: LowQuotas): boolean => JSON.stringify(WATCHED_GROUPS.map((g) => a[g] ?? null)) === JSON.stringify(WATCHED_GROUPS.map((g) => b[g] ?? null));

// ---- The rules file (D1) ----

export const RULES_FILE_NAME = 'pixel-office-workflow.md';

/** `YYYY-MM-DD HH:mm +08:00` at `utcOffsetMin` minutes ahead of UTC. */
export function stampAt(ms: number, utcOffsetMin: number): string {
  const d = new Date(ms + utcOffsetMin * 60_000);
  const two = (n: number) => String(n).padStart(2, '0');
  const sign = utcOffsetMin < 0 ? '-' : '+';
  const off = Math.abs(utcOffsetMin);
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} ${sign}${two(Math.floor(off / 60))}:${two(off % 60)}`;
}

const REVIEW_TEMPLATE = '用 gemini-neon 的程式碼審查範本（review.schema.json）';
const SUBAGENT_RULE = '全新 context、只讀';
const CODEX_CALL = 'Codex：`codex exec -s read-only "<prompt>"`，材料放 `.ai/`，只讀';

/** How the controller calls a role's runner, in the rules file's words. */
function howTo(role: WorkflowRole, r: Runner): string {
  switch (r.kind) {
    case 'controller':
      return role === 'analysis' ? '主控自己做，不開子代理；STATE.md 記「分析：主控」，沒有 conversation_id' : '主控自己做，不開子代理';
    case 'websearch':
      return role === 'x' ? '主控直接用 WebSearch，回報時說明 X 的覆蓋率會變差' : '主控直接用 WebSearch，和 X 研究同時進行；要比對很多來源時才派 Sonnet 子代理（effort medium）';
    case 'grok':
      return '透過 grok-x，用背景執行；只搜 X，X 貼文標成「社群訊號」';
    case 'codex':
      if (role === 'analysis') return `${CODEX_CALL}；它不改檔，主控把結果寫進 .ai/plan.md`;
      return role === 'review' || role === 'risky_review' ? `${CODEX_CALL}；審查格式照 review.schema.json` : CODEX_CALL;
    case 'subagent': {
      const kind = role === 'bulk_read' ? 'Explore 子代理，只讀' : `Claude 子代理，${SUBAGENT_RULE}`;
      return `${kind}；model ${r.model}、effort ${r.effort}`;
    }
    case 'agy': {
      const call = `透過 gemini-neon（agy -p），模型 ${r.model}`;
      if (role === 'analysis') return `${call}；結果存到 .ai/plan.md，conversation_id 記到 STATE.md`;
      if (role === 'review' || role === 'risky_review') return `${call}；${REVIEW_TEMPLATE}，有分析階段的 conversation_id 時用 -r 延續`;
      if (role === 'x') return `${call}，Google 搜尋限定 site:x.com；回報時說明 X 的覆蓋率會變差`;
      return call;
    }
  }
}

const ROLE_WORK: Readonly<Record<WorkflowRole, string>> = {
  analysis: '三階段的階段 1 分析（寫 `.ai/plan.md`）',
  review: '階段 3 程式碼審查（一般）',
  risky_review: '階段 3 程式碼審查（高風險）',
  google: 'Google 研究',
  x: 'X 研究、社群反應',
  bulk_read: '大量檔案／log 唯讀分析',
};

/** The seat's runner, in the rules file's words: who, and how. */
const cell = (role: WorkflowRole, o: RoleOption) => `| ${ROLE_WORK[role]} | ${o.label} | ${howTo(role, o.runner)} |`;

export interface RulesInput {
  active: ActiveWorkflow;
  /** The matched built-in template's name; null for a saved template or a mix of options, which the file calls 「自訂分工」. */
  templateName: string | null;
  utcOffsetMin: number;
}

/**
 * The rules file Claude Code loads in every new session (D1): who takes each role, the pstack seats that follow, how
 * long it lasts, and the standing rules of the reviewers. Plain Markdown, built only from the fixed tables above.
 */
export function renderWorkflowRules({ active, templateName, utcOffsetMin }: RulesInput): string {
  const { assignment, expiry } = active;
  const option = (role: WorkflowRole) => optionOf(role, assignment[role])!;
  const seats = pstackSeats(assignment);
  const seatHow = (o: RoleOption) => (o.runner.kind === 'agy' ? `${o.label}：${REVIEW_TEMPLATE}` : `${o.label}：${howTo('review', o.runner)}`);
  const judgeHow = (o: RoleOption) => (o.runner.kind === 'codex' ? `${CODEX_CALL}；讀它的回覆當評審意見` : '用 gemini-neon 的唯讀分析範本（讀 `.response`）');
  const until =
    expiry.kind === 'none'
      ? '期限：一直用，直到使用者在分工板改掉。'
      : `期限：到 ${stampAt(expiry.atMs, utcOffsetMin)}（${EXPIRY_RESET[expiry.group]}）。過了這個時間，在 session 開始時提醒使用者到像素辦公室的分工板改回標準分工；使用者改回之前，仍照這份分工做。`;
  return [
    '# 多模型分工（像素辦公室產生）',
    '',
    '> 這個檔案由像素辦公室的分工板產生，請在辦公室修改，不要手動編輯：下次寫入會整個覆蓋。',
    '> 它優先於 `~/.claude/CLAUDE.md` 的「多模型分工」和「暫行分工」。',
    '',
    `- 模板：${templateName ?? '自訂分工'}`,
    `- 寫入時間：${stampAt(active.appliedAtMs, utcOffsetMin)}`,
    `- ${until}`,
    '',
    '| 工作 | 由誰做 | 怎麼做 |',
    '|---|---|---|',
    '| 主控、規劃、寫程式、跑測試、最終判斷 | 主控 | 只有主控會改檔 |',
    ...WORKFLOW_ROLES.map((role) => cell(role, option(role))),
    `| pstack interrogate 審查席的 inherit-parent 席 | ${seats.interrogate.label} | ${seatHow(seats.interrogate)} |`,
    seats.arenaJudge === null
      ? '| pstack arena 評審席的 inherit-parent 席 | 空著 | 評審不能和主控同一家；回報時註明，盡量不用 arena |'
      : `| pstack arena 評審席的 inherit-parent 席 | ${seats.arenaJudge.label} | ${judgeHow(seats.arenaJudge)} |`,
    '',
    '- 高風險指：發布前、安裝與自動更新、設定檔與 hook、隱私與上傳、大型重構。',
    '- 審查子代理只拿 `.ai/plan.md`、`.ai/diff.patch` 和 diff 碰到的檔案，不給主控的推論。審查重點照 gemini-neon 的範本：邏輯與邊界情況、和計畫及既有程式是否一致、安全、命名與架構；回報格式照 review.schema.json。修正、重審（最多兩輪）、最後回報的規則和 CLAUDE.md 一樣，回報時寫實際的審查模型。',
    '- Grok 只做 X 研究，任何和程式碼有關的工作都不用 Grok。',
    '- 研究要查 Google 和 X 兩邊時同時進行：先用背景執行開始 X 研究，接著馬上做 Google 研究，不要等 X 研究跑完；兩邊都好了再彙整。',
    ...(WORKFLOW_ROLES.some((role) => option(role).runner.kind === 'codex') || seats.arenaJudge?.runner.kind === 'codex'
      ? [
          // CLAUDE.md's review order has no Codex in it, so there is no "next" after Codex (審查第 9 點).
          `- Codex 只讀、不改檔。Codex 回報額度用完（quota）或重試後仍逾時時，${
            WORKFLOW_ROLES.some((role) => option(role).runner.kind === 'agy') ? '從 CLAUDE.md「額度備援」程式碼審查順序的第一順位開始。' : '這份分工沒用 Gemini，直接用 Claude 子代理（Sonnet）。'
          }`,
        ]
      : []),
    '- 呼叫任何模型前，仍先看 `.ai/STATE.md` 的「額度」區塊；某個席位的模型額度用完時，照 CLAUDE.md 的「額度備援」換下一順位。',
    // A workflow with no Gemini seat exists to spare that quota: the fallbacks must not reach for it either.
    ...(WORKFLOW_ROLES.some((role) => option(role).runner.kind === 'agy')
      ? []
      : [
          '- 這份分工沒有用到 Gemini：額度備援時跳過 Neon、Carbon、Hydrogen，直接用 Claude；X 研究在 Grok 之後直接用主控 WebSearch。只有 Claude Code 的額度用完時，才照 CLAUDE.md 請使用者改用 agy 接手。',
          '- 省 Claude 額度：主控能直接做的就不開子代理；子代理預設 Sonnet，Fable 只用在高風險審查；不跑 Workflow、ultra 審查這類多代理流程。',
        ]),
    '- 這份檔案只在 Claude Code 生效。agy 或 Codex 當主控時不讀 `~/.claude/rules`，照 `.ai/STATE.md` 做。',
    '',
  ].join('\n');
}

/** Agy model ids in an assignment, for main to check against `agy models`. */
export const agyModelsIn = (a: Assignment): string[] => [...new Set(WORKFLOW_ROLES.map((role) => agyModelOfOption(optionOf(role, a[role])!)).filter((m): m is string => m !== null && isValidAgyModelId(m)))];

// ---- What main gives the board, and what the board and the dump report ----

export interface OptionView {
  id: OptionId;
  /** With 「（推薦）」 on the default. */
  label: string;
  /** Its agy model is listed by `agy models` (always true for a runner that is not agy's): only these can be written. */
  available: boolean;
  quota: OptionQuota;
  /** Why it may not run now: Codex not installed or logged out (第 4 點). Grayed like a paused one, still selectable. */
  note: string | null;
}

/** A Codex option's note, from what the office knows of Codex; null for any other runner or a Codex that may run. */
export function runnerNote(r: Runner, codex: { installed: boolean; login: LoginState }): string | null {
  if (r.kind !== 'codex') return null;
  if (!codex.installed) return '（Codex 沒有安裝）';
  return codex.login === 'logged_out' ? '（Codex 沒有登入）' : null;
}

/** What main gives the renderer to draw the board. */
export interface WorkflowBoardData {
  /** Who has taken over the work, as plain text: the board shows it, read only. */
  controllerLabel: string;
  /** Every role in `WORKFLOW_ROLES` order, each with all its options in `ROLE_OPTIONS` order. */
  roles: { role: WorkflowRole; options: OptionView[] }[];
  /** Null until the first write. */
  active: ActiveWorkflow | null;
  /** The built-in templates, then the custom ones. */
  templates: { id: TemplateId; label: string; builtIn: boolean; assignment: Assignment }[];
  /** Each expiry choice and when it would end: null when the reset time cannot be read (that choice is refused). */
  expiries: { choice: ExpiryChoice; atMs: number | null }[];
  /** The rules file, with `~` for the home folder. */
  rulesPath: string;
  /** The rules file exists: it can be there with nothing recorded as written (a lost workflow.json), or be gone with a workflow recorded. */
  rulesOnDisk: boolean;
  /** A short note (a broken workflow.json, no agy list); null otherwise. */
  warning: string | null;
}

export type WorkflowResult = { ok: true; data: WorkflowBoardData } | { ok: false; error: string };

/** The workflow last written, as the dump reports it (D11); `templateName` null for a mix of options or none written. */
export interface WorkflowStatus {
  active: ActiveWorkflow | null;
  templateName: string | null;
}

export const statusOf = (file: WorkflowFile): WorkflowStatus => {
  const id = file.active?.templateId ?? null;
  const template = id === null ? undefined : [...BUILT_IN_TEMPLATES, ...file.custom].find((t) => t.id === id);
  return { active: file.active, templateName: template ? templateLabel(template) : null };
};

/** The board as `window.__pixelOffice.state()` reports it (D11). */
export interface WorkflowBoardDump {
  loading: boolean;
  /** The row under the cursor: a role, the template row, the expiry row or the row that turns the rules file off. */
  row: WorkflowRole | 'template' | 'expiry' | 'off' | null;
  draft: Assignment | null;
  expiry: ExpiryChoice | null;
  /** The template under the template row's cursor. */
  template: TemplateId | null;
  /** The template the draft equals, if any. */
  draftTemplate: TemplateId | null;
  /** The draft differs from what is written. */
  dirty: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
}

/** The expiry notice's banner and toast open the board with the standard workflow ready to write (D6). */
export const opensWorkflowBoard = (entry: Pick<FindMeCall, 'reason'>): boolean => entry.reason === 'workflow_expired';
