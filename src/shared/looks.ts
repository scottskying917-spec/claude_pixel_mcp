/**
 * What each creature looks like (12/9 第 3 點): the model it runs now. Desks stay where the events land, by model; the
 * look follows the model in use, so the controller's desk is an owl under Claude Code and a snake under agy's Gemini.
 */
import { LOOKS, type ClaudeLaunch, type ControllerId, type Look } from './types.ts';

/**
 * The look of a model id, from the family it names (`claude-fable-5-2`, `gemini-4-carbon-high`, a bare `sonnet`): any
 * other Gemini, an Orchestrator included, looks like Neon. Null when it names none.
 */
export function lookOfModel(model: string): Look | null {
  const words = model.toLowerCase().split(/[^a-z0-9]+/);
  return LOOKS.find((look) => words.includes(look)) ?? (words.includes('gemini') ? 'neon' : null);
}

/** The controller's desk: Claude Code's model as last started from the menu (Opus with none), Codex, or agy's model. */
export function controllerLook(controller: ControllerId, claude: ClaudeLaunch | null): Look {
  if (controller === 'claude') return claude?.model ?? 'opus';
  if (controller === 'codex') return 'codex';
  return lookOfModel(controller.slice('agy:'.length)) ?? 'neon';
}

/** The sprite sheet a look is drawn with; its manifest entry names the creature. */
export const spriteKey = (look: Look): string => `creature_${look}`;
