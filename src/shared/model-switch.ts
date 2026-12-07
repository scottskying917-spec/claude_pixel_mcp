/**
 * The model switch menu's rules (plan correction 15, M2.5): which `agy models` lines become options,
 * and which controller ids are safe to launch. No Node or DOM imports: main and renderer share it.
 */
import type { AgyModelEntry, ControllerId, CreatureSnapshot, FindMeEntry, ModelSwitchOption, NormalizedQuota, OfficeSnapshot } from './types.ts';

/**
 * What a new agy session is told to do. Fixed text, never user input. It holds none of `'"\`;%&|<>^$`,
 * so wt, cmd and PowerShell all pass it through as is (D6).
 */
export const HANDOFF_PROMPT = '讀 .ai/STATE.md（如果有 .ai/HANDOFF-agy.md 也讀），接續未完成的工作。';

/** A `claude-*` or `gemini-*` id of lowercase letters, digits and dashes, at most 64 characters: safe on any command line. */
const AGY_MODEL_ID = /^(?:claude|gemini)-[a-z0-9-]{1,57}$/;
/** The menu's models (12/8): Opus and Sonnet of any version, Neon and Carbon of any generation, at Medium or High. */
const MENU_MODEL = /^(?:claude-(opus|sonnet)-[0-9]+(?:-[0-9]+)*|gemini-[0-9]+(?:-[0-9]+)*-(neon|carbon))-(medium|high)$/;
const MENU_FAMILIES = ['opus', 'sonnet', 'neon', 'carbon'];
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

/**
 * The models the switch menu offers (12/8): Opus, Sonnet, Neon, then Carbon, each Medium before High. No Low,
 * XHigh, Hydrogen or orchestrator. Two versions of one model both stay, in agy's order, so a rename never empties it.
 */
export function menuModels(models: readonly AgyModelEntry[]): AgyModelEntry[] {
  const rank = (id: string) => {
    const match = MENU_MODEL.exec(id);
    return match ? MENU_FAMILIES.indexOf(match[1] ?? match[2]) * 2 + (match[3] === 'high' ? 1 : 0) : -1;
  };
  return models
    .map((model) => ({ model, rank: rank(model.id) }))
    .filter((m) => m.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((m) => m.model);
}

/** Claude Code first, then one option per agy model. */
export function buildModelOptions(agyModels: readonly AgyModelEntry[]): ModelSwitchOption[] {
  return [{ controller: 'claude', label: 'Claude Code (claude)' }, ...agyModels.map((m) => ({ controller: `${AGY_PREFIX}${m.id}` as const, label: `agy · ${m.name}` }))];
}

/** `claude`, or `agy:` plus a whitelisted model id; null for anything else. */
export function parseControllerId(value: unknown): ControllerId | null {
  if (value === 'claude') return value;
  if (typeof value !== 'string' || !value.startsWith(AGY_PREFIX)) return null;
  return isValidAgyModelId(value.slice(AGY_PREFIX.length)) ? (value as ControllerId) : null;
}

/** The agy model a controller runs, or null for Claude Code. */
export const agyModelOf = (controller: ControllerId): string | null => (controller === 'claude' ? null : controller.slice(AGY_PREFIX.length));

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
