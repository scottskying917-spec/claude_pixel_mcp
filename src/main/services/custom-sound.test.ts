import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CUSTOM_SOUND_BYTES, createCustomSoundReader, readBounded } from './custom-sound.ts';

let root: string;
let dir: string;
let outside: string;
let warnings: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pixel-office-custom-sound-'));
  dir = join(root, 'data');
  outside = join(root, 'outside');
  mkdirSync(dir);
  mkdirSync(outside);
  warnings = [];
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const reader = (over: { isolated?: boolean; readBytes?: (path: string) => Buffer } = {}) =>
  createCustomSoundReader({
    dir,
    isolated: over.isolated ?? false,
    onWarn: (msg) => void warnings.push(msg),
    ...(over.readBytes && { readBytes: over.readBytes }),
  });

const assertNoPathInWarnings = () => {
  for (const w of warnings) {
    expect(w).not.toContain(root);
    expect(w).not.toContain(dir);
    expect(w).not.toContain(outside);
    expect(w).not.toMatch(/[A-Za-z]:[\\/]/);
  }
};

describe('createCustomSoundReader', () => {
  it('returns null with no warning when no custom sound file exists', () => {
    expect(reader().read()).toBeNull();
    expect(warnings).toEqual([]);
  });

  it.each([
    ['find-me-sound.wav', 'audio/wav'],
    ['find-me-sound.mp3', 'audio/mpeg'],
    ['find-me-sound.ogg', 'audio/ogg'],
  ] as const)('reads %s with MIME %s and returns only bytes and mime (no path)', (name, mime) => {
    const body = Buffer.from([1, 2, 3, 4, 5]);
    writeFileSync(join(dir, name), body);
    const result = reader().read();
    expect(result).not.toBeNull();
    expect(Object.keys(result!).sort()).toEqual(['bytes', 'mime']);
    expect(result!.mime).toBe(mime);
    expect(Buffer.from(result!.bytes).equals(body)).toBe(true);
    expect(warnings).toEqual([]);
  });

  it('prefers wav over mp3 and mp3 over ogg', () => {
    writeFileSync(join(dir, 'find-me-sound.ogg'), Buffer.from('ogg'));
    writeFileSync(join(dir, 'find-me-sound.mp3'), Buffer.from('mp3'));
    expect(reader().read()?.mime).toBe('audio/mpeg');
    writeFileSync(join(dir, 'find-me-sound.wav'), Buffer.from('wav'));
    expect(reader().read()?.mime).toBe('audio/wav');
  });

  it('accepts a file of exactly 2 MB and ignores one over 2 MB with a path-free warning', () => {
    const file = join(dir, 'find-me-sound.wav');
    writeFileSync(file, Buffer.alloc(MAX_CUSTOM_SOUND_BYTES, 1));
    const ok = reader().read();
    expect(ok?.bytes.byteLength).toBe(MAX_CUSTOM_SOUND_BYTES);
    expect(warnings).toEqual([]);

    writeFileSync(file, Buffer.alloc(MAX_CUSTOM_SOUND_BYTES + 1, 1));
    expect(reader().read()).toBeNull();
    expect(warnings).toHaveLength(1);
    assertNoPathInWarnings();
  });

  it('bounds disk reads to 2 MB + 1 and rejects a file that grows past 2 MB after stat', () => {
    const file = join(dir, 'find-me-sound.wav');
    writeFileSync(file, Buffer.alloc(1024, 2));
    const r = reader({
      readBytes: (p) => {
        writeFileSync(p, Buffer.alloc(MAX_CUSTOM_SOUND_BYTES + 4096, 3));
        return readBounded(p);
      },
    });
    expect(r.read()).toBeNull();
    expect(readBounded(file).byteLength).toBe(MAX_CUSTOM_SOUND_BYTES + 1);
    expect(warnings).toHaveLength(1);
    assertNoPathInWarnings();
  });

  it('ignores an empty file with a path-free warning', () => {
    writeFileSync(join(dir, 'find-me-sound.mp3'), Buffer.alloc(0));
    expect(reader().read()).toBeNull();
    expect(warnings).toHaveLength(1);
    assertNoPathInWarnings();
  });

  it('ignores a directory or unreadable file with a warning that never leaks the error path', () => {
    mkdirSync(join(dir, 'find-me-sound.wav'));
    expect(reader().read()).toBeNull();
    expect(warnings).toHaveLength(1);
    assertNoPathInWarnings();

    rmSync(join(dir, 'find-me-sound.wav'), { recursive: true });
    warnings = [];
    writeFileSync(join(dir, 'find-me-sound.ogg'), Buffer.from('ogg'));
    const r = reader({
      readBytes: () => {
        throw new Error(`EACCES: permission denied, open '${join(dir, 'find-me-sound.ogg')}'`);
      },
    });
    expect(r.read()).toBeNull();
    expect(warnings).toHaveLength(1);
    assertNoPathInWarnings();
    expect(warnings[0]).not.toContain('find-me-sound.ogg');
  });

  it('caches by stat signature and picks up edits, higher-priority files and removal without restart', () => {
    const file = join(dir, 'find-me-sound.mp3');
    writeFileSync(file, Buffer.from('v1'));
    let reads = 0;
    const readBytes = vi.fn((p: string) => {
      reads++;
      return Buffer.from(p.endsWith('.wav') ? 'wav-data' : `v${reads}`);
    });
    const r = reader({ readBytes });

    const first = r.read();
    const second = r.read();
    expect(reads).toBe(1);
    expect(Buffer.from(first!.bytes).toString()).toBe('v1');
    expect(Buffer.from(second!.bytes).toString()).toBe('v1');

    // Change the file content and bump mtime so the stat signature changes.
    writeFileSync(file, Buffer.from('v2-longer'));
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
    const updated = r.read();
    expect(reads).toBe(2);
    expect(Buffer.from(updated!.bytes).toString()).toBe('v2');

    // Dropping a higher-priority .wav overrides .mp3 immediately.
    writeFileSync(join(dir, 'find-me-sound.wav'), Buffer.from('wav'));
    const wav = r.read();
    expect(reads).toBe(3);
    expect(wav?.mime).toBe('audio/wav');

    // Removing both falls back to null immediately.
    rmSync(join(dir, 'find-me-sound.wav'));
    rmSync(file);
    expect(r.read()).toBeNull();
    expect(warnings).toEqual([]);
  });

  it('in isolated mode rejects a symlink or junction pointing outside dir with a path-free warning', () => {
    const secret = join(outside, 'secret.wav');
    writeFileSync(secret, Buffer.from('secret-wav'));
    const link = join(dir, 'find-me-sound.wav');
    let linked = false;
    try {
      symlinkSync(secret, link, 'file');
      linked = true;
    } catch {
      // Unprivileged Windows without Developer Mode may refuse file symlinks; try directory junction on a folder name.
      try {
        symlinkSync(outside, link, 'junction');
        linked = true;
      } catch {
        linked = false;
      }
    }
    if (!linked) return;
    expect(reader({ isolated: true }).read()).toBeNull();
    expect(warnings).toHaveLength(1);
    assertNoPathInWarnings();
  });
});
