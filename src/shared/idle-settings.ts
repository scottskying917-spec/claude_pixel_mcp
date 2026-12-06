/**
 * When idle creatures start to doze or wander (M4 D5), and with what dice. Normal mode: 20 s with `Math.random`.
 * Isolated mode never idles unless a test sets `PIXEL_OFFICE_IDLE_MS`, and `PIXEL_OFFICE_IDLE_SEED` fixes the dice.
 * Main reads the env and hands the raw values to the preload as arguments; the renderer parses them here.
 */
import { IDLE_THRESHOLD_MS } from './idle.ts';

export interface IdleSettings {
  /** `Infinity` never idles. */
  thresholdMs: number;
  /** Null rolls with `Math.random`. */
  seed: number | null;
}

/** The preload forwards every argument that starts `--pixel-office-idle-` to the renderer. */
const MS_ARG = '--pixel-office-idle-ms=';
const SEED_ARG = '--pixel-office-idle-seed=';

/**
 * Main: the variables as preload arguments, in isolated mode only. Only a plain whole number reaches the renderer's
 * command line; `idleSettings` checks again on the other side.
 */
export function idleArgs(isolated: boolean, env: Readonly<Record<string, string | undefined>>): string[] {
  if (!isolated) return [];
  const ms = wholeNumber(env.PIXEL_OFFICE_IDLE_MS, 1);
  const seed = wholeNumber(env.PIXEL_OFFICE_IDLE_SEED, 0);
  return [...(ms === null ? [] : [MS_ARG + ms]), ...(seed === null ? [] : [SEED_ARG + seed])];
}

/** A whole number written plainly, at least `min`; null for anything else. */
function wholeNumber(value: string | undefined, min: number): number | null {
  if (value === undefined || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min ? n : null;
}

/**
 * Renderer: the settings from the preload's arguments. Normal mode ignores them. In isolated mode a bad threshold
 * never idles, and the seed counts only with a threshold.
 */
export function idleSettings(isolated: boolean, argv: readonly string[]): IdleSettings {
  if (!isolated) return { thresholdMs: IDLE_THRESHOLD_MS, seed: null };
  const value = (prefix: string) => argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
  const thresholdMs = wholeNumber(value(MS_ARG), 1);
  if (thresholdMs === null) return { thresholdMs: Infinity, seed: null };
  return { thresholdMs, seed: wholeNumber(value(SEED_ARG), 0) };
}

/** mulberry32: a tiny PRNG in [0, 1), the same sequence for the same seed. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The dice for `settings`. */
export const idleRng = ({ seed }: IdleSettings): (() => number) => (seed === null ? Math.random : seededRng(seed));
