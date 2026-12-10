/**
 * The file cabinet's pure core (M3 D8): which files it may list, how a skill names itself, and the path checks.
 * Main does the reading; nothing here touches the disk.
 */
import { createHash } from 'node:crypto';
import { basename, isAbsolute, join, win32 } from 'node:path';
import type { DataPathsInput } from './data-paths.ts';
import { FormatError, parseJsonObject } from './formats.ts';
import type { CabinetTab } from './types.ts';

// ---- Frontmatter ----

export interface Frontmatter {
  name: string | null;
  description: string | null;
}

const BLOCK_SCALAR = /^[>|][+-]?$/;

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replaceAll('\\"', '"');
  return value;
}

/**
 * The top-level `name` and `description` of a `---` frontmatter block, each null when absent. Without a closed
 * block both are null, and nothing after the block is ever read.
 */
export function readFrontmatter(text: string): Frontmatter {
  const found: Frontmatter = { name: null, description: null };
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
  if (lines[0]?.trim() !== '---' || end < 0) return found;
  for (let i = 1; i < end; i++) {
    const field = /^(name|description)\s*:\s*(.*)$/.exec(lines[i]);
    if (!field) continue;
    let value = field[2].trim();
    if (BLOCK_SCALAR.test(value)) {
      // The block runs until the next line at column 0; blank lines inside it separate paragraphs.
      const parts: string[] = [];
      while (i + 1 < end && /^(\s|$)/.test(lines[i + 1])) parts.push(lines[++i].trim());
      while (parts[0] === '') parts.shift();
      while (parts.at(-1) === '') parts.pop();
      value = value.startsWith('|') ? parts.join('\n') : parts.filter(Boolean).join(' ');
    } else value = unquote(value);
    found[field[1] as keyof Frontmatter] = value || null;
  }
  return found;
}

// ---- What the cabinet may list ----

export interface CabinetSpec {
  /** Single CLAUDE.md files. Each must stay inside its `root` once real paths are resolved. */
  files: { tab: 'claude_md'; scope: 'global' | 'project'; root: string; path: string }[];
  /**
   * Folders whose `<name>/SKILL.md` files are listed. Once real paths are resolved, `dir` must stay inside `root`
   * (`~/.claude` or the project) and each skill inside `dir`, so neither the folder nor a skill can lead out.
   */
  skillDirs: { scope: 'global' | 'project'; root: string; dir: string }[];
  /**
   * Installed plugins: their skills show a name and a description, never a path or a body. `dir` must stay inside
   * `root`, each install inside `dir`, and each plugin skill inside its own install.
   */
  plugins: { root: string; dir: string; index: string };
  /** The project folder's name; null when no project is bound. */
  projectName: string | null;
}

/**
 * The whitelist. Isolated mode keeps the same layout under `<dataDir>/cabinet/`, with the project at `project/`, and
 * never points outside it. Default mode reads `~/.claude` and the bound project, if any.
 */
export function cabinetSpec({
  dataDir,
  homeDir,
  projectDir,
  projectLabel = null,
}: Pick<DataPathsInput, 'dataDir' | 'homeDir' | 'projectDir'> & {
  /** The current room's name as its tab shows it (優化第 4 點); the isolated layout's own folder keeps its name. */
  projectLabel?: string | null;
}): CabinetSpec {
  const globalRoot = dataDir ? join(dataDir, 'cabinet') : join(homeDir, '.claude');
  const project = dataDir ? join(globalRoot, 'project') : (projectDir ?? null);
  const spec: CabinetSpec = {
    files: [{ tab: 'claude_md', scope: 'global', root: globalRoot, path: join(globalRoot, 'CLAUDE.md') }],
    skillDirs: [{ scope: 'global', root: globalRoot, dir: join(globalRoot, 'skills') }],
    plugins: { root: globalRoot, dir: join(globalRoot, 'plugins'), index: join(globalRoot, 'plugins', 'installed_plugins.json') },
    projectName: project ? ((dataDir ? null : projectLabel) ?? (basename(project) || project)) : null,
  };
  if (project) {
    spec.files.push(
      { tab: 'claude_md', scope: 'project', root: project, path: join(project, 'CLAUDE.md') },
      { tab: 'claude_md', scope: 'project', root: project, path: join(project, '.claude', 'CLAUDE.md') },
    );
    spec.skillDirs.push({ scope: 'project', root: project, dir: join(project, '.claude', 'skills') });
  }
  return spec;
}

/** An item's id: stable for one file on one tab, and shows nothing of its path. */
export const cabinetItemId = (tab: CabinetTab, path: string): string => createHash('sha256').update(`${tab}\0${path}`).digest('hex').slice(0, 24);

// ---- Installed plugins ----

export interface InstalledPlugin {
  /** The name before `@<marketplace>`. */
  plugin: string;
  /** Absolute. Not yet checked against the plugins folder: the reader does that on the real path. */
  installPath: string;
}

/**
 * `installed_plugins.json`: `{ version, plugins: { "<name>@<marketplace>": [{ installPath, … }] } }`. A relative
 * `installPath` (the fixture's) resolves from the plugins folder; an absolute one (the real file's) is kept. An
 * install without a path is skipped.
 */
export function parseInstalledPlugins(text: string, pluginsRoot: string): InstalledPlugin[] {
  const raw = parseJsonObject(text, 'installed_plugins');
  const plugins = raw.plugins;
  if (typeof plugins !== 'object' || plugins === null || Array.isArray(plugins)) throw new FormatError('installed_plugins: plugins must be an object');
  const found: InstalledPlugin[] = [];
  for (const [key, installs] of Object.entries(plugins)) {
    if (!Array.isArray(installs)) throw new FormatError(`installed_plugins: ${key} must list its installs`);
    for (const install of installs) {
      const path: unknown = install?.installPath;
      if (typeof path !== 'string' || path === '') continue;
      found.push({ plugin: key.split('@')[0], installPath: isAbsolute(path) ? path : join(pluginsRoot, path) });
    }
  }
  return found;
}

// ---- Containment ----

const folded = (path: string) => win32.resolve(path).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

/** `target` is `root` or inside it, Windows style: any case, either separator, `..` resolved, and `C:\a` never holds `C:\ab`. */
export function isWithin(root: string, target: string): boolean {
  const r = folded(root);
  const t = folded(target);
  return t === r || t.startsWith(`${r}/`);
}
