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

/** A `claude-*` id of lowercase letters, digits and dashes, at most 64 characters: safe on any command line. */
const AGY_MODEL_ID = /^claude-[a-z0-9-]{1,57}$/;
const AGY_PREFIX = 'agy:';
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

export const isValidAgyModelId = (id: string): boolean => AGY_MODEL_ID.test(id);

/**
 * The `claude-*` models in `agy models` output, in agy's order (D3). Only `id<TAB>name` lines count,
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
