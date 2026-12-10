/**
 * `controller.json` in userData: who took over the work last, so a restart keeps Opus's quota source, and since 12/9 the
 * model and effort Claude Code last started with from the menu, kept while agy is the controller.
 */
import { readFileSync } from 'node:fs';
import { writeTextAtomic } from '../../shared/launcher.ts';
import { parseClaudeLaunch, parseControllerId, type CurrentModel } from '../../shared/model-switch.ts';

/**
 * The saved controller; a missing, corrupt or invalid file means Claude Code. A file from before 12/9, or an invalid
 * `claude`, has no Claude Code launch.
 */
export function loadController(file: string): CurrentModel {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { controller?: unknown; claude?: unknown } | null;
    return { controller: parseControllerId(saved?.controller) ?? 'claude', claude: parseClaudeLaunch(saved?.claude) };
  } catch {
    return { controller: 'claude', claude: null };
  }
}

export const saveController = (file: string, { controller, claude }: CurrentModel): void =>
  writeTextAtomic(file, `${JSON.stringify(claude === null ? { controller } : { controller, claude }, null, 2)}\n`);
