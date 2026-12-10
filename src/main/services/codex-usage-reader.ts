/**
 * Finds Codex's newest quota reading (12/9 第 4 點 L7) in its session logs: `<sessions>/YYYY/MM/DD/rollout-*.jsonl`,
 * newest day first, each file read from its end. Read only; a missing folder or a file that does not read is no
 * reading. Isolated mode passes the data dir's `codex-sessions`, never `~/.codex`.
 */
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { latestCodexUsage, type CodexUsage } from '../../shared/codex-usage.ts';

/** The newest files looked at: a `codex exec` run writes no limits, so the reading may sit a few sessions back. */
const MAX_FILES = 8;
/** How much of a file's end is read: a token_count event comes after every turn. */
const TAIL_BYTES = 512 * 1024;
const ROLLOUT = /^rollout-.*\.jsonl$/;

const listDesc = async (dir: string, pattern: RegExp): Promise<string[]> => {
  try {
    return (await readdir(dir)).filter((name) => pattern.test(name)).sort().reverse();
  } catch {
    return [];
  }
};

/** The rollout files of the newest days, newest day first, until there are enough. */
async function newestFiles(root: string): Promise<string[]> {
  const files = (await listDesc(root, ROLLOUT)).map((name) => join(root, name));
  for (const year of await listDesc(root, /^\d{4}$/)) {
    for (const month of await listDesc(join(root, year), /^\d{2}$/)) {
      for (const day of await listDesc(join(root, year, month), /^\d{2}$/)) {
        const dir = join(root, year, month, day);
        files.push(...(await listDesc(dir, ROLLOUT)).map((name) => join(dir, name)));
        if (files.length >= MAX_FILES) return files;
      }
    }
  }
  return files;
}

async function tail(file: string): Promise<string | null> {
  try {
    const handle = await open(file, 'r');
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      return buffer.toString('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** A file's reading, kept while its size and mtime stay the same. */
interface Remembered {
  size: number;
  mtimeMs: number;
  usage: CodexUsage | null;
}

/**
 * What each file looked at last time read (12/10 第 6 點 C2): a file that has not changed is not read again. In memory
 * only, and only the files the last call looked at.
 */
let remembered = new Map<string, Remembered>();

/** The newest reading among the newest files, by when each file last changed. */
export async function readCodexUsage(sessionsDir: string): Promise<CodexUsage | null> {
  const files = await newestFiles(sessionsDir);
  const dated = await Promise.all(files.map(async (file) => ({ file, stats: await stat(file).catch(() => null) })));
  const newest = dated.sort((a, b) => (b.stats?.mtimeMs ?? 0) - (a.stats?.mtimeMs ?? 0)).slice(0, MAX_FILES);
  const kept = new Map<string, Remembered>();
  let found: CodexUsage | null = null;
  for (const { file, stats } of newest) {
    if (stats === null) continue;
    const before = remembered.get(file);
    let usage: CodexUsage | null;
    if (before && before.size === stats.size && before.mtimeMs === stats.mtimeMs) usage = before.usage;
    else {
      const text = await tail(file);
      usage = text === null ? null : latestCodexUsage(text, stats.mtimeMs);
    }
    kept.set(file, { size: stats.size, mtimeMs: stats.mtimeMs, usage });
    if (usage) {
      found = usage;
      break;
    }
  }
  remembered = kept;
  return found;
}
