/**
 * Reads `events.jsonl` incrementally (plan 3.2). Hooks append whole lines; the office reads the new bytes from its
 * saved offset, holds a partial line until its newline arrives, and starts over when the file is truncated or replaced.
 *
 * Rotation renames the file first, so a hook that appends meanwhile either writes to the renamed file (read
 * from the saved offset before it is dropped) or creates a fresh `events.jsonl`. No line is lost or read twice.
 */
import { open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parsePixelEvent, type PixelEvent } from '../../shared/formats.ts';
import { errorCode, withRetry } from './file-watcher.ts';

export const ROTATE_BYTES = 2 * 1024 * 1024;
export const ROTATE_LINES = 2000;
export const KEEP_LINES = 500;

export interface TailerOptions {
  path: string;
  /** Gets the last `keepLines` lines of each rotated file. */
  prevPath: string;
  rotateBytes?: number;
  rotateLines?: number;
  keepLines?: number;
  /** After the rename, how long a hook that already opened the file has to finish its write. */
  settleMs?: number;
}

export interface EventsTailer {
  /** The events in lines completed since the last call, oldest first. Calls run one at a time. */
  read(): Promise<PixelEvent[]>;
  /** Lines skipped because they did not parse, since the tailer started. */
  readonly unparsable: number;
}

const NEWLINE = 0x0a;

export function createEventsTailer({
  path,
  prevPath,
  rotateBytes = ROTATE_BYTES,
  rotateLines = ROTATE_LINES,
  keepLines = KEEP_LINES,
  settleMs = 50,
}: TailerOptions): EventsTailer {
  /** Where a rotation in progress keeps the old file; one left by a crash is finished on the first read. */
  const rotating = `${path}.rotating`;
  // What has been read of the file being tailed.
  let offset = 0;
  let partial: Buffer = Buffer.alloc(0);
  let lines = 0;
  let ino: bigint | null = null;
  let unparsable = 0;
  /**
   * A rotation in progress: `drain` reads what is left of the renamed file, then `cleanup` keeps its tail in
   * `prevPath` and deletes it. A crash can leave a renamed file behind, so the first read starts at `drain`. A cleanup
   * that fails (a lock on Windows) is retried on the next read; the events it drained are never read again.
   */
  let rotation: 'drain' | 'cleanup' | 'none' = 'drain';

  const restart = () => {
    offset = 0;
    partial = Buffer.alloc(0);
    lines = 0;
    ino = null;
  };

  const parse = (texts: readonly string[]): PixelEvent[] =>
    texts.flatMap((raw) => {
      const line = raw.replace(/\r$/, '');
      if (line.trim() === '') return [];
      lines++;
      try {
        return [parsePixelEvent(line)];
      } catch {
        unparsable++;
        return [];
      }
    });

  /** Complete lines in `partial` + `chunk`; the tail after the last newline waits for more. */
  function takeLines(chunk: Buffer): string[] {
    const data = partial.length ? Buffer.concat([partial, chunk]) : chunk;
    const end = data.lastIndexOf(NEWLINE);
    if (end < 0) {
      partial = data;
      return [];
    }
    partial = Buffer.from(data.subarray(end + 1));
    return data.subarray(0, end).toString('utf8').split('\n');
  }

  /** New events in `file` from the saved offset. Starts over when the file is new, replaced or shorter. Returns the file size. */
  async function readNew(file: string): Promise<{ events: PixelEvent[]; size: number }> {
    let handle;
    try {
      handle = await withRetry(() => open(file, 'r'));
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      restart();
      return { events: [], size: 0 };
    }
    try {
      const s = await handle.stat({ bigint: true });
      const size = Number(s.size);
      if ((ino !== null && s.ino !== ino) || size < offset) restart();
      ino = s.ino;
      if (size === offset) return { events: [], size };
      const chunk = Buffer.alloc(size - offset);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
      offset += bytesRead;
      return { events: parse(takeLines(chunk.subarray(0, bytesRead))), size };
    } finally {
      await handle.close();
    }
  }

  /** The rest of the renamed file, from the saved offset; afterwards the tailer starts on a fresh `events.jsonl`. */
  async function drain(): Promise<PixelEvent[]> {
    const { events } = await readNew(rotating);
    // Nothing more will reach the renamed file, so an unterminated last line is complete.
    const rest = partial.length ? parse([partial.toString('utf8')]) : [];
    restart();
    rotation = 'cleanup';
    return [...events, ...rest];
  }

  /** Keeps the renamed file's tail in `prevPath` and deletes it. Throws while something holds a lock; nothing is lost. */
  async function cleanup(): Promise<void> {
    let text: string;
    try {
      text = await withRetry(() => readFile(rotating, 'utf8'));
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      rotation = 'none';
      return;
    }
    const kept = text.split('\n').filter((l) => l.trim() !== '').slice(-keepLines);
    if (kept.length) {
      const temp = `${prevPath}.tmp`;
      try {
        await writeFile(temp, `${kept.join('\n')}\n`);
        await withRetry(() => rename(temp, prevPath));
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
    }
    await withRetry(() => rm(rotating, { force: true }));
    rotation = 'none';
  }

  /** A failed cleanup waits for the next read, so new lines keep flowing meanwhile. */
  const tryCleanup = () => cleanup().catch(() => undefined);

  /**
   * Renames the full file aside; false while it is locked, so the next read tries again. From the rename on,
   * `rotation` is never 'none' while the renamed file exists, so a drain that fails is retried, not forgotten.
   */
  async function renameForRotation(): Promise<boolean> {
    try {
      await withRetry(() => rename(path, rotating));
    } catch {
      return false;
    }
    rotation = 'drain';
    return true;
  }

  /** Events already read are always returned; an error surfaces only from a read with nothing to deliver. */
  async function readOnce(): Promise<PixelEvent[]> {
    const out: PixelEvent[] = [];
    try {
      if (rotation === 'drain') out.push(...(await drain()));
      if (rotation === 'cleanup') await tryCleanup();
      const { events, size } = await readNew(path);
      out.push(...events);
      // No second rotation starts while the last one's renamed file is still there.
      if (rotation === 'none' && (size > rotateBytes || lines > rotateLines) && (await renameForRotation())) {
        await sleep(settleMs);
        out.push(...(await drain()));
        await tryCleanup();
        out.push(...(await readNew(path)).events);
      }
    } catch (error) {
      if (out.length === 0) throw error;
    }
    return out;
  }

  let queue: Promise<unknown> = Promise.resolve();
  return {
    read() {
      const next = queue.then(readOnce);
      queue = next.catch(() => {});
      return next;
    },
    get unparsable() {
      return unparsable;
    },
  };
}
