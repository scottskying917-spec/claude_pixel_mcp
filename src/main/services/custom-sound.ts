/**
 * Reads an optional user-supplied notification sound (`find-me-sound.wav|mp3|ogg`) from userData (default mode) or
 * dataDir (isolated mode), only when a Tier 1 call plays. Caches by stat signature so the user can drop in, replace or
 * remove the file without restarting. Never returns or logs any file path.
 */
import { closeSync, lstatSync, openSync, readSync, realpathSync, statSync, type Stats } from 'node:fs';
import { join, sep } from 'node:path';
import { CUSTOM_SOUND_FILES } from '../../shared/data-paths.ts';
import type { CustomSoundData } from '../../shared/types.ts';

export const MAX_CUSTOM_SOUND_BYTES = 2 * 1024 * 1024;
export const CUSTOM_SOUND_CANDIDATES = CUSTOM_SOUND_FILES;

/** Reads at most `limit + 1` bytes so a file growing after statSync can never cause unbounded allocation. */
export function readBounded(path: string, limit = MAX_CUSTOM_SOUND_BYTES): Buffer {
  const fd = openSync(path, 'r');
  try {
    const out = Buffer.allocUnsafe(limit + 1);
    let total = 0;
    while (total < out.length) {
      const n = readSync(fd, out, total, out.length - total, total);
      if (n === 0) break;
      total += n;
    }
    return out.subarray(0, total);
  } finally {
    closeSync(fd);
  }
}

export interface CustomSoundDeps {
  dir: string;
  isolated: boolean;
  onWarn(message: string): void;
  /** Test seam for injecting read failures or counting disk reads. */
  readBytes?: (path: string) => Buffer;
}

export interface CustomSoundReader {
  read(): CustomSoundData | null;
}

const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
const isInsideDir = (parentReal: string, childReal: string) => {
  const base = fold(parentReal);
  const prefix = base.endsWith(sep) ? base : base + sep;
  return fold(childReal).startsWith(prefix);
};

function existsAt(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    return true;
  }
}

export function createCustomSoundReader({ dir, isolated, onWarn, readBytes = (p) => readBounded(p) }: CustomSoundDeps): CustomSoundReader {
  let cached: { sig: string; data: CustomSoundData } | null = null;

  return {
    read(): CustomSoundData | null {
      const candidate = CUSTOM_SOUND_CANDIDATES.find((c) => existsAt(join(dir, c.name)));
      if (!candidate) {
        cached = null;
        return null;
      }
      const filePath = join(dir, candidate.name);
      let stat: Stats;
      try {
        if (isolated) {
          const dirReal = realpathSync.native(dir);
          const fileReal = realpathSync.native(filePath);
          if (!isInsideDir(dirReal, fileReal)) {
            cached = null;
            onWarn('custom sound ignored: outside isolated data dir');
            return null;
          }
        }
        stat = statSync(filePath);
      } catch {
        cached = null;
        onWarn('custom sound ignored: unreadable');
        return null;
      }
      if (!stat.isFile()) {
        cached = null;
        onWarn('custom sound ignored: unreadable');
        return null;
      }
      if (stat.size === 0) {
        cached = null;
        onWarn('custom sound ignored: empty file');
        return null;
      }
      if (stat.size > MAX_CUSTOM_SOUND_BYTES) {
        cached = null;
        onWarn('custom sound ignored: over 2 MB');
        return null;
      }
      const sig = `${candidate.name}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      if (cached?.sig === sig) return cached.data;

      let buf: Buffer;
      try {
        buf = readBytes(filePath);
      } catch {
        cached = null;
        onWarn('custom sound ignored: unreadable');
        return null;
      }
      if (buf.byteLength === 0) {
        cached = null;
        onWarn('custom sound ignored: empty file');
        return null;
      }
      if (buf.byteLength > MAX_CUSTOM_SOUND_BYTES) {
        cached = null;
        onWarn('custom sound ignored: over 2 MB');
        return null;
      }
      const data: CustomSoundData = { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), mime: candidate.mime };
      cached = { sig, data };
      return data;
    },
  };
}
