/**
 * `controller.json` in userData: who took over the work last, so a restart keeps Opus's quota source, and since 12/9 the
 * model and effort Claude Code last started with from the menu, kept while another is the controller; since 第 4 點
 * Codex's effort the same way.
 */
import { readFileSync } from 'node:fs';
import { writeTextAtomic } from '../../shared/launcher.ts';
import { parseClaudeLaunch, parseCodexLaunch, parseControllerId, type CurrentModel } from '../../shared/model-switch.ts';

/** What a start finds: the saved choice, and whether there was a file at all (none: a first start, L4). */
export interface SavedController extends CurrentModel {
  found: boolean;
}

/**
 * The saved controller; a missing, corrupt or invalid file means Claude Code. A file from before 12/9, or an invalid
 * `claude` or `codex`, has no launch for it.
 */
export function loadController(file: string): SavedController {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { controller: 'claude', claude: null, codex: null, found: false };
  }
  try {
    const saved = JSON.parse(text) as { controller?: unknown; claude?: unknown; codex?: unknown } | null;
    return { controller: parseControllerId(saved?.controller) ?? 'claude', claude: parseClaudeLaunch(saved?.claude), codex: parseCodexLaunch(saved?.codex), found: true };
  } catch {
    return { controller: 'claude', claude: null, codex: null, found: true };
  }
}

export const saveController = (file: string, { controller, claude, codex }: CurrentModel): void =>
  writeTextAtomic(file, `${JSON.stringify({ controller, ...(claude === null ? {} : { claude }), ...(codex === null ? {} : { codex }) }, null, 2)}\n`);
