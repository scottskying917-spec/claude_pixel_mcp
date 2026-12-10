/**
 * `controller.json` in userData: who took over the work last, so a restart keeps Opus's quota source, and since 12/9 the
 * model and effort Claude Code last started with from the menu, kept while another is the controller; since 第 4 點
 * Codex's effort the same way. Since 12/10 (第 11 點) each project's room keeps its own under `projects`, by its
 * folder's key (the room's, 優化第 4 點; by folder name before, which still counts for a folder with none of its own);
 * the top-level choice, all a file from before 第 11 點 holds, stays every other room's.
 */
import { readFileSync } from 'node:fs';
import { writeTextAtomic } from '../../shared/launcher.ts';
import { parseClaudeLaunch, parseCodexLaunch, parseControllerId, type CurrentModel } from '../../shared/model-switch.ts';
import type { ProjectOf } from '../../shared/rooms.ts';

/** What a start finds: the saved choices, and whether there was a file at all (none: a first start, L4). */
export interface SavedControllers {
  found: boolean;
  /** The top-level choice: every room's that has none of its own, and the room's with no project. */
  fallback: CurrentModel;
  /** Each project's own, by folder key (or by folder name, from a file before 優化第 4 點). */
  projects: Readonly<Record<string, CurrentModel>>;
}

const CLAUDE_CODE: CurrentModel = { controller: 'claude', claude: null, codex: null };

/** One saved choice; an invalid controller means Claude Code, and an invalid `claude` or `codex` no launch for it. */
function parseModel(raw: unknown): CurrentModel {
  const saved = raw as { controller?: unknown; claude?: unknown; codex?: unknown } | null;
  return { controller: parseControllerId(saved?.controller) ?? 'claude', claude: parseClaudeLaunch(saved?.claude), codex: parseCodexLaunch(saved?.codex) };
}

/** The saved choices; a missing, corrupt or invalid file means Claude Code everywhere. */
export function loadControllers(file: string): SavedControllers {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { found: false, fallback: CLAUDE_CODE, projects: {} };
  }
  try {
    const saved: unknown = JSON.parse(text);
    const raw = (saved as { projects?: unknown } | null)?.projects;
    const projects = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).map(([name, model]) => [name, parseModel(model)])) : {};
    return { found: true, fallback: parseModel(saved), projects };
  } catch {
    return { found: true, fallback: CLAUDE_CODE, projects: {} };
  }
}

/** `project`'s own choice, by its folder, else by its folder's name; null when it has none and takes the top-level one. */
export function ownController(saved: SavedControllers, { key, name }: ProjectOf): CurrentModel | null {
  for (const id of [key, name]) if (id !== null && Object.hasOwn(saved.projects, id)) return saved.projects[id];
  return null;
}

/** The room of `project`'s choice: its own, else the top-level one (the room with no project's too). */
export const controllerFor = (saved: SavedControllers, project: ProjectOf): CurrentModel => ownController(saved, project) ?? saved.fallback;

/** `saved` with `model` as the room of `project`'s choice, by its folder; the room with no project's is the top-level one. */
export const withController = (saved: SavedControllers, { key }: ProjectOf, model: CurrentModel): SavedControllers =>
  key === null ? { ...saved, found: true, fallback: model } : { ...saved, found: true, projects: { ...saved.projects, [key]: model } };

const entry = ({ controller, claude, codex }: CurrentModel) => ({ controller, ...(claude === null ? {} : { claude }), ...(codex === null ? {} : { codex }) });

export function saveControllers(file: string, { fallback, projects }: SavedControllers): void {
  const byProject = Object.entries(projects);
  const json = { ...entry(fallback), ...(byProject.length === 0 ? {} : { projects: Object.fromEntries(byProject.map(([name, model]) => [name, entry(model)])) }) };
  writeTextAtomic(file, `${JSON.stringify(json, null, 2)}\n`);
}
