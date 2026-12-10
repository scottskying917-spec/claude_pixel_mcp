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

async function tail(file: string): Promise<{ text: string; mtimeMs: number } | null> {
  try {
    const handle = await open(file, 'r');
    try {
      const { size, mtimeMs } = await handle.stat();
      const length = Math.min(size, TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      return { text: buffer.toString('utf8'), mtimeMs };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** The newest reading among the newest files, by when each file last changed. */
export async function readCodexUsage(sessionsDir: string): Promise<CodexUsage | null> {
  const files = await newestFiles(sessionsDir);
  const dated = await Promise.all(files.map(async (file) => ({ file, mtimeMs: (await stat(file).catch(() => null))?.mtimeMs ?? 0 })));
  for (const { file } of dated.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_FILES)) {
    const read = await tail(file);
    const usage = read && latestCodexUsage(read.text, read.mtimeMs);
    if (usage) return usage;
  }
  return null;
}
