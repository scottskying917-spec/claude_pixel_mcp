import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIND_ME_WAV, buildFindMeWav, main } from './build-sfx.ts';

/** The fields of a canonical 44-byte PCM WAV header, and the samples after it. */
function readWav(wav: Buffer) {
  return {
    riff: wav.toString('ascii', 0, 4),
    riffSize: wav.readUInt32LE(4),
    wave: wav.toString('ascii', 8, 12),
    fmt: wav.toString('ascii', 12, 16),
    format: wav.readUInt16LE(20),
    channels: wav.readUInt16LE(22),
    sampleRate: wav.readUInt32LE(24),
    byteRate: wav.readUInt32LE(28),
    blockAlign: wav.readUInt16LE(32),
    bits: wav.readUInt16LE(34),
    data: wav.toString('ascii', 36, 40),
    dataSize: wav.readUInt32LE(40),
    samples: Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + i * 2)),
  };
}

/** Sign changes per second over a stretch of samples: twice the tone's pitch for a square wave. */
const crossingsPerSecond = (samples: number[], rate: number) => {
  let n = 0;
  for (let i = 1; i < samples.length; i++) if (Math.sign(samples[i]) !== Math.sign(samples[i - 1]) && samples[i] !== 0 && samples[i - 1] !== 0) n++;
  return (n * rate) / samples.length;
};

describe('buildFindMeWav', () => {
  const wav = readWav(buildFindMeWav());

  it('is a 16-bit PCM mono WAV with a consistent header', () => {
    expect(wav).toMatchObject({ riff: 'RIFF', wave: 'WAVE', fmt: 'fmt ', format: 1, channels: 1, bits: 16, data: 'data' });
    expect(wav.byteRate).toBe(wav.sampleRate * 2);
    expect(wav.blockAlign).toBe(2);
    expect(wav.dataSize).toBe(wav.samples.length * 2);
    expect(wav.riffSize).toBe(36 + wav.dataSize);
  });

  it('lasts about 250 ms, starts and ends silent, and never clips', () => {
    expect((wav.samples.length / wav.sampleRate) * 1000).toBeCloseTo(250, -1);
    expect([wav.samples[0], wav.samples.at(-1)]).toEqual([0, 0]);
    expect(Math.max(...wav.samples.map(Math.abs))).toBeLessThan(32767);
    expect(Math.max(...wav.samples.map(Math.abs))).toBeGreaterThan(3000);
  });

  it('plays two tones, the second higher', () => {
    const half = wav.samples.length / 2;
    const [low, high] = [wav.samples.slice(half * 0.1, half * 0.8), wav.samples.slice(half * 1.2, half * 1.8)].map((s) => crossingsPerSecond(s, wav.sampleRate));
    expect(high).toBeGreaterThan(low * 1.2);
  });

  it('is the same every time', () => {
    expect(buildFindMeWav().equals(buildFindMeWav())).toBe(true);
  });
});

describe('build-sfx --check', () => {
  const dirs: string[] = [];
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'pixel-sfx-'));
    dirs.push(dir);
    return join(dir, 'find-me.wav');
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });
  const quiet = () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  };

  it('passes on the committed wav', () => {
    quiet();
    expect(main(['--check'])).toBe(0);
    expect(readFileSync(FIND_ME_WAV).equals(buildFindMeWav())).toBe(true);
  });

  it('writes the wav, then passes on it', () => {
    quiet();
    const out = temp();
    expect(main(['--out', out])).toBe(0);
    expect(main(['--check', '--out', out])).toBe(0);
  });

  it('fails on a changed or missing wav, and writes nothing', () => {
    quiet();
    const out = temp();
    const changed = buildFindMeWav();
    changed[100] ^= 0xff;
    writeFileSync(out, changed);
    expect(main(['--check', '--out', out])).toBe(1);
    expect(readFileSync(out).equals(changed)).toBe(true);
    expect(main(['--check', '--out', `${out}.missing`])).toBe(1);
  });

  it('--out without a path is a usage error, not a crash', () => {
    quiet();
    expect(main(['--out'])).toBe(2);
    expect(main(['--out', '--check'])).toBe(2);
  });
});
