/**
 * Build the AI 找我 sound (M3 D7): about 480 ms of three rising 8-bit square-wave notes (C6, E6, G6 — a C-major
 * arpeggio with short silent gaps and a longer final note), as a 16-bit PCM mono WAV.
 * Pure Node and deterministic, so the committed file can be checked against a fresh build.
 *
 * Usage:
 *   node scripts/build-sfx.ts                 write assets/sfx/find-me.wav
 *   node scripts/build-sfx.ts --check         compare a fresh build with the committed file, write nothing
 *   --out FILE                                another file to write or check
 *
 * Exit code 1 if the check finds the file missing or different.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const FIND_ME_WAV = join(ROOT, 'assets', 'sfx', 'find-me.wav');

const SAMPLE_RATE = 22_050;
/** Three rising notes of a C-major arpeggio (C6, E6, G6), with short silent gaps (`gapMs`) and a longer final ding. */
const NOTES = [
  { hz: 1046.5, ms: 110, gapMs: 35 },
  { hz: 1318.51, ms: 110, gapMs: 35 },
  { hz: 1567.98, ms: 190, gapMs: 0 },
] as const;
const VOLUME = 0.3;
const ATTACK_MS = 4;
const RELEASE_MS = 55;

/** One square-wave note whose envelope rises from 0 and falls back to 0 on its last sample, so notes join without a click. */
function note(hz: number, ms: number): number[] {
  const n = Math.round((SAMPLE_RATE * ms) / 1000);
  const attack = (SAMPLE_RATE * ATTACK_MS) / 1000;
  const release = (SAMPLE_RATE * RELEASE_MS) / 1000;
  return Array.from({ length: n }, (_, i) => {
    const square = (i * hz) / SAMPLE_RATE % 1 < 0.5 ? 1 : -1;
    const envelope = Math.min(1, i / attack, (n - 1 - i) / release);
    return Math.round(square * envelope * VOLUME * 32767);
  });
}

const silence = (ms: number): number[] => new Array<number>(Math.round((SAMPLE_RATE * ms) / 1000)).fill(0);

export function buildFindMeWav(): Buffer {
  const samples = NOTES.flatMap(({ hz, ms, gapMs }) => [...note(hz, ms), ...(gapMs > 0 ? silence(gapMs) : [])]);
  const dataSize = samples.length * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataSize, 40);
  samples.forEach((s, i) => wav.writeInt16LE(s, 44 + i * 2));
  return wav;
}

function readOrNull(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

export function main(argv: string[]): number {
  const outIndex = argv.indexOf('--out');
  const outArg = outIndex >= 0 ? argv[outIndex + 1] : FIND_ME_WAV;
  if (outArg === undefined || outArg.startsWith('--')) {
    console.error('usage: node scripts/build-sfx.ts [--check] [--out <file.wav>]');
    return 2;
  }
  const out = resolve(outArg);
  const wav = buildFindMeWav();
  if (argv.includes('--check')) {
    const committed = readOrNull(out);
    if (committed?.equals(wav)) {
      console.log(`ok    ${out}`);
      return 0;
    }
    console.error(`FAIL  ${out}: ${committed ? 'differs from a fresh build' : 'missing'}; run node scripts/build-sfx.ts`);
    return 1;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, wav);
  console.log(`wrote ${out}`);
  return 0;
}

if (resolve(process.argv[1] ?? '').toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) process.exitCode = main(process.argv.slice(2));
