/**
 * The file cabinet in the main process (M3 D8): lists and reads only what `cabinetSpec` names. Read-only: there is no
 * write, delete or open API. No Electron import, so tests run on temp dirs.
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { cabinetItemId, isWithin, parseInstalledPlugins, readFrontmatter, type CabinetSpec, type InstalledPlugin } from '../../shared/cabinet.ts';
import { displayPath } from '../../shared/data-paths.ts';
import type { CabinetItem, CabinetListData, CabinetReadResult } from '../../shared/types.ts';

export const CABINET_READ_MAX_BYTES = 256 * 1024;

/** A listed item and the real path it reads from; a plugin skill has none, since it can never be opened. */
interface Found {
  item: CabinetItem;
  file: string | null;
}

class Escape extends Error {
  constructor() {
    super('leads outside its folder');
  }
}

const isMissing = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

/**
 * `path`'s real path, once `root` and `path` are both resolved and the one holds the other, so a symlink or junction
 * cannot lead out. Null when either is missing; throws `Escape` when it leads outside.
 */
function realInside(root: string, path: string): string | null {
  try {
    const real = realpathSync.native(path);
    if (!isWithin(realpathSync.native(root), real)) throw new Escape();
    return real;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** The real path of a file inside `root`; null when there is no such file. */
function fileInside(root: string, path: string): string | null {
  const real = realInside(root, path);
  return real !== null && statSync(real).isFile() ? real : null;
}

/** Entry names in `dir`, sorted; none when it is missing. */
function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

/** At most `CABINET_READ_MAX_BYTES` of `file` as UTF-8, with no byte order mark. */
function readCapped(file: string): { content: string; truncated: boolean } {
  const buffer = Buffer.alloc(CABINET_READ_MAX_BYTES + 1);
  const fd = openSync(file, 'r');
  let size = 0;
  try {
    for (let n = 1; n > 0 && size < buffer.length; size += n) n = readSync(fd, buffer, size, buffer.length - size, null);
  } finally {
    closeSync(fd);
  }
  const truncated = size > CABINET_READ_MAX_BYTES;
  const content = buffer.subarray(0, Math.min(size, CABINET_READ_MAX_BYTES)).toString('utf8').replace(/^\uFEFF/, '');
  // A cut through a multibyte character leaves a replacement mark at the end.
  return { content: truncated ? content.replace(/\uFFFD$/, '') : content, truncated };
}

const reasonOf = (error: unknown) => (error instanceof Escape ? error.message : `cannot read (${(error as NodeJS.ErrnoException).code ?? (error as Error).message})`);

/** Everything the spec names that exists and stays inside its folder. A problem becomes a warning, never a throw. */
function collect(spec: CabinetSpec, homeDir: string): { found: Found[]; warnings: string[] } {
  const found: Found[] = [];
  const warnings: string[] = [];
  const attempt = (label: string, work: () => void) => {
    try {
      work();
    } catch (error) {
      warnings.push(`${label}: ${reasonOf(error)}`);
    }
  };

  for (const { scope, root, path } of spec.files) {
    const name = relative(root, path).replaceAll('\\', '/');
    attempt(`${scope} ${name}`, () => {
      const file = fileInside(root, path);
      if (file) found.push({ file, item: { id: cabinetItemId('claude_md', path), tab: 'claude_md', scope, name, description: null, displayPath: displayPath(path, homeDir) } });
    });
  }

  const skill = (root: string, folder: string, path: string) => {
    const file = fileInside(root, path);
    return file && { file, ...readFrontmatter(readCapped(file).content), fallback: folder };
  };

  for (const { scope, root, dir } of spec.skillDirs) {
    attempt(`${scope} skills`, () => {
      // The folder may not lead out of ~/.claude or the project; each skill then stays inside the folder.
      const realDir = realInside(root, dir);
      if (realDir === null) return;
      for (const folder of namesIn(realDir)) {
        const path = join(dir, folder, 'SKILL.md');
        attempt(`${scope} skill ${folder}`, () => {
          const s = skill(realDir, folder, path);
          if (s) found.push({ file: s.file, item: { id: cabinetItemId('skills', path), tab: 'skills', scope, name: s.name ?? folder, description: s.description, displayPath: displayPath(path, homeDir) } });
        });
      }
    });
  }

  // The plugins folder may not lead out of ~/.claude, an install out of the plugins folder, nor a skill out of its
  // own install (so not into marketplaces/, which lists plugins that are not installed).
  let pluginsDir = null as string | null;
  attempt('plugins', () => {
    pluginsDir = realInside(spec.plugins.root, spec.plugins.dir);
  });
  let installs: InstalledPlugin[] = [];
  attempt('installed_plugins.json', () => {
    const index = pluginsDir && fileInside(pluginsDir, spec.plugins.index);
    if (index) installs = parseInstalledPlugins(readFileSync(index, 'utf8'), spec.plugins.dir);
  });
  for (const { plugin, installPath } of installs) {
    attempt(`plugin ${plugin}`, () => {
      const install = realInside(pluginsDir!, installPath);
      if (install === null) return;
      for (const folder of namesIn(join(install, 'skills'))) {
        const path = join(install, 'skills', folder, 'SKILL.md');
        attempt(`plugin ${plugin} skill ${folder}`, () => {
          const s = skill(install, folder, path);
          // The body was read for the frontmatter only: no path and no body leave this function.
          if (s) found.push({ file: null, item: { id: cabinetItemId('plugins', path), tab: 'plugins', plugin, name: s.name ?? folder, description: s.description } });
        });
      }
    });
  }
  return { found, warnings };
}

export function listCabinet(spec: CabinetSpec, homeDir: string): CabinetListData {
  const { found, warnings } = collect(spec, homeDir);
  return { items: found.map((f) => f.item), projectName: spec.projectName, warnings };
}

/** Reads an item by the id `listCabinet` gave it, after listing again. Anything else, and every plugin skill, is refused. */
export function readCabinetItem(spec: CabinetSpec, homeDir: string, id: unknown): CabinetReadResult {
  if (typeof id !== 'string') return { ok: false, error: 'an item id must be text' };
  const hit = collect(spec, homeDir).found.find((f) => f.item.id === id);
  if (!hit) return { ok: false, error: 'no such item' };
  if (hit.file === null) return { ok: false, error: 'a plugin skill shows only its name and description' };
  try {
    return { ok: true, id, title: hit.item.name, ...readCapped(hit.file) };
  } catch {
    return { ok: false, error: 'the file could not be read' };
  }
}
