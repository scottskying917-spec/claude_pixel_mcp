/**
 * The STATE.md files the office reads Grok's quota from (M4 D7): the bound project's, and `<cwd>/.ai/STATE.md` for
 * each project an event comes from. Only the 額度 block is parsed, by `parseStateQuota`; nothing else in a file is kept.
 * Polled: `refresh` stats each file and re-reads only one that changed, so no watch handle is opened per project.
 */
import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isWithin } from '../../shared/cabinet.ts';
import { parseStateQuota, type QuotaLine } from '../../shared/formats.ts';
import { normalizeGrokQuota } from '../../shared/quota-normalizer.ts';
import { folderName } from '../../shared/redact.ts';
import { readTextOrNull } from '../watchers/file-watcher.ts';

/** STATE.md files read at once, the bound project's included. */
export const MAX_WATCHED_PROJECTS = 16;
/** A project with no event for this long is no longer read. */
export const PROJECT_IDLE_MS = 60 * 60_000;

export interface ProjectQuotasOptions {
  homeDir: string;
  /** The bound project's folder name and STATE.md (data-paths `sources.state`); read for as long as the office runs. */
  bound: { name: string | null; file: string | null };
  /** Isolated mode: the data dir every cwd and every file read must really lie in, so a junction cannot lead out. */
  confineTo: string | null;
}

export interface ProjectQuotas {
  /** An event from `cwd` at `atMs`, its own time: starts reading the project's STATE.md, or keeps it read. */
  touch(cwd: string, name: string | null, atMs: number): void;
  /** Lets go of projects idle for an hour and re-reads the files that changed. Resolves whether any 額度 lines changed. */
  refresh(nowMs: number): Promise<boolean>;
  /** Every file's 額度 lines together; null when no file could be read. */
  merged(): QuotaLine[] | null;
  /** The bound project's own 額度 lines (the workflow board's pauses, M8 D7); null without one, or when it could not be read. */
  boundLines(): QuotaLine[] | null;
  /** The projects whose own files say Grok is out at `nowMs`. */
  grokOut(nowMs: number): Set<string>;
}

interface Watched {
  name: string | null;
  file: string;
  /** Null for the bound project's file, which is never let go. */
  lastActiveMs: number | null;
  /** The file as last read; null when there was none to read. */
  signature: string | null;
  lines: QuotaLine[] | null;
}

const fold = (path: string) => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));

const realOrNull = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

export function createProjectQuotas({ homeDir, bound, confineTo }: ProjectQuotasOptions): ProjectQuotas {
  const watched = new Map<string, Watched>();
  if (bound.file !== null) watched.set(fold(bound.file), { name: bound.name, file: bound.file, lastActiveMs: null, signature: null, lines: null });
  const root = confineTo === null ? null : realOrNull(confineTo);
  /** Whether a real path may be read: anywhere in default mode, inside the data dir in isolated mode. */
  const allowed = (real: string) => confineTo === null || (root !== null && isWithin(root, real));

  /** The real file and its identity, when it exists and may be read. */
  async function look(file: string): Promise<{ real: string; signature: string } | null> {
    try {
      // The same realpath as the data dir and each cwd, as cabinet-reader uses: one OS API normalizes them all.
      const real = realOrNull(file);
      if (real === null || !allowed(real)) return null;
      const s = await stat(real);
      return s.isFile() ? { real, signature: `${s.ino}:${s.size}:${s.mtimeMs}` } : null;
    } catch {
      return null;
    }
  }

  /** The 額度 lines; null when the file is gone or does not parse. */
  async function read(real: string): Promise<QuotaLine[] | null> {
    try {
      const file = await readTextOrNull(real);
      return file && parseStateQuota(file.text);
    } catch {
      return null;
    }
  }

  return {
    touch(cwd, name, atMs) {
      const file = join(cwd, '.ai', 'STATE.md');
      const known = watched.get(fold(file));
      if (known) {
        if (known.lastActiveMs !== null) known.lastActiveMs = Math.max(known.lastActiveMs, atMs);
        return;
      }
      const real = confineTo === null ? cwd : realOrNull(cwd);
      if (real === null || !allowed(real)) return;
      if (watched.size >= MAX_WATCHED_PROJECTS) {
        const idlest = [...watched].filter(([, w]) => w.lastActiveMs !== null).reduce((a, b) => (b[1].lastActiveMs! < a[1].lastActiveMs! ? b : a));
        // A stale event never pushes out a project more recently active.
        if (atMs <= idlest[1].lastActiveMs!) return;
        watched.delete(idlest[0]);
      }
      watched.set(fold(file), { name: name ?? folderName(cwd, homeDir), file, lastActiveMs: atMs, signature: null, lines: null });
    },

    async refresh(nowMs) {
      let changed = false;
      for (const [key, w] of watched) {
        if (w.lastActiveMs !== null && w.lastActiveMs + PROJECT_IDLE_MS <= nowMs) {
          watched.delete(key);
          changed ||= w.lines !== null;
          continue;
        }
        const seen = await look(w.file);
        if ((seen?.signature ?? null) === w.signature) continue;
        const lines = seen && (await read(seen.real));
        w.signature = seen?.signature ?? null;
        changed ||= JSON.stringify(lines) !== JSON.stringify(w.lines);
        w.lines = lines;
      }
      return changed;
    },

    merged() {
      const read = [...watched.values()].filter((w) => w.lines !== null);
      return read.length === 0 ? null : read.flatMap((w) => w.lines!);
    },

    boundLines() {
      return [...watched.values()].find((w) => w.lastActiveMs === null)?.lines ?? null;
    },

    grokOut(nowMs) {
      const byName = new Map<string, QuotaLine[]>();
      for (const { name, lines } of watched.values()) if (name !== null && lines !== null) byName.set(name, [...(byName.get(name) ?? []), ...lines]);
      return new Set([...byName].filter(([, lines]) => normalizeGrokQuota(lines, nowMs).status === 'exhausted').map(([name]) => name));
    },
  };
}
