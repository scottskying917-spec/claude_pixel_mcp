/**
 * Windows-safe file watching (plan-m2 risk 6). `fs.watch` misses events on Windows and loses a file that is
 * replaced by rename, so the parent folder is watched by name, a `stat` poll backs it up, and bursts collapse
 * into one call.
 */
import { watch, type FSWatcher } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Windows reports a file another process holds open as EBUSY, EPERM or EACCES for a moment. */
const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES']);

export const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;

/** Runs `fn`, retrying a few times while the file is locked. Any other error, or the last one, is thrown. */
export async function withRetry<T>(fn: () => Promise<T>, { attempts = 4, delayMs = 50 } = {}): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= attempts || !LOCKED.has(errorCode(error) ?? '')) throw error;
      await sleep(delayMs);
    }
  }
}

/** The file's text and mtime, or null when it does not exist. */
export async function readTextOrNull(path: string): Promise<{ text: string; mtimeMs: number } | null> {
  try {
    return await withRetry(async () => {
      const { mtimeMs } = await stat(path);
      return { text: await readFile(path, 'utf8'), mtimeMs };
    });
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

export interface WatchOptions {
  /** Changes within this window make one call. */
  debounceMs?: number;
  /** The fallback `stat` poll. */
  pollMs?: number;
}

export interface Watcher {
  close(): void;
}

const signature = async (path: string) => {
  try {
    const s = await stat(path);
    return `${s.ino}:${s.size}:${s.mtimeMs}`;
  } catch {
    return 'missing';
  }
};

/** Calls `onChange` after `path` is created, changed, replaced or deleted. The file may not exist yet. */
export function watchFile(path: string, onChange: () => void, { debounceMs = 200, pollMs = 1000 }: WatchOptions = {}): Watcher {
  const name = basename(path);
  const sameName = process.platform === 'win32' ? (n: string) => n.toLowerCase() === name.toLowerCase() : (n: string) => n === name;
  let closed = false;
  let debounce: NodeJS.Timeout | undefined;
  const changed = () => {
    if (closed) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => !closed && onChange(), debounceMs);
  };

  let watcher: FSWatcher | undefined;
  try {
    // A null filename means the platform could not say which file changed, so it might be this one.
    watcher = watch(dirname(path), (_event, filename) => (filename === null || sameName(filename.toString())) && changed());
    watcher.on('error', () => watcher?.close()); // the folder went away; the poll still sees the file come back
  } catch {
    // No folder yet: the poll alone notices the file.
  }

  let last: string | undefined;
  void signature(path).then((s) => (last ??= s));
  const poll = setInterval(() => {
    void signature(path).then((s) => {
      if (last !== undefined && s !== last) changed();
      last = s;
    });
  }, pollMs);

  return {
    close() {
      closed = true;
      clearTimeout(debounce);
      clearInterval(poll);
      watcher?.close();
    },
  };
}
