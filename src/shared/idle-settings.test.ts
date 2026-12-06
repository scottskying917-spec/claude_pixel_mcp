import { describe, expect, it } from 'vitest';
import { IDLE_THRESHOLD_MS } from './idle.ts';
import { idleArgs, idleSettings, seededRng } from './idle-settings.ts';

/** What the renderer ends up with for an env, through main's argv and the preload. */
const roundTrip = (isolated: boolean, env: Record<string, string | undefined>) => idleSettings(isolated, ['--other', ...idleArgs(isolated, env)]);

describe('idleArgs (main)', () => {
  it('passes nothing in normal mode, whatever the env says', () => {
    expect(idleArgs(false, { PIXEL_OFFICE_IDLE_MS: '1500', PIXEL_OFFICE_IDLE_SEED: '7' })).toEqual([]);
  });

  it('passes the two variables in isolated mode, each only when set', () => {
    expect(idleArgs(true, {})).toEqual([]);
    expect(idleArgs(true, { PIXEL_OFFICE_IDLE_MS: '1500' })).toEqual(['--pixel-office-idle-ms=1500']);
    expect(idleArgs(true, { PIXEL_OFFICE_IDLE_MS: '1500', PIXEL_OFFICE_IDLE_SEED: '7' })).toEqual(['--pixel-office-idle-ms=1500', '--pixel-office-idle-seed=7']);
  });

  it('puts only a plain whole number on the command line: a bad value stays in main', () => {
    for (const bad of ['', 'abc', '0', '-5', '1.5', ' 1500', '1500\n--inspect', '9'.repeat(400)]) {
      expect(idleArgs(true, { PIXEL_OFFICE_IDLE_MS: bad }), JSON.stringify(bad)).toEqual([]);
    }
    for (const bad of ['', 'x', '-1', '7 ', '7\u0000', '9'.repeat(400)]) {
      expect(idleArgs(true, { PIXEL_OFFICE_IDLE_MS: '1500', PIXEL_OFFICE_IDLE_SEED: bad }), JSON.stringify(bad)).toEqual(['--pixel-office-idle-ms=1500']);
    }
    expect(idleArgs(true, { PIXEL_OFFICE_IDLE_SEED: '0' })).toEqual(['--pixel-office-idle-seed=0']);
  });
});

describe('idleSettings (renderer)', () => {
  it('normal mode: 20 s with Math.random, the variables ignored even if an argument slips through', () => {
    const settings = idleSettings(false, ['--pixel-office-idle-ms=1500', '--pixel-office-idle-seed=7']);
    expect(settings).toEqual({ thresholdMs: IDLE_THRESHOLD_MS, seed: null });
    expect(roundTrip(false, { PIXEL_OFFICE_IDLE_MS: '1500', PIXEL_OFFICE_IDLE_SEED: '7' })).toEqual({ thresholdMs: 20_000, seed: null });
  });

  it('isolated mode without PIXEL_OFFICE_IDLE_MS never idles, seed or not', () => {
    expect(roundTrip(true, {})).toEqual({ thresholdMs: Infinity, seed: null });
    expect(roundTrip(true, { PIXEL_OFFICE_IDLE_SEED: '7' })).toEqual({ thresholdMs: Infinity, seed: null });
  });

  it('isolated mode with PIXEL_OFFICE_IDLE_MS uses it, and the seed when one is set', () => {
    expect(roundTrip(true, { PIXEL_OFFICE_IDLE_MS: '1500' })).toEqual({ thresholdMs: 1500, seed: null });
    expect(roundTrip(true, { PIXEL_OFFICE_IDLE_MS: '1500', PIXEL_OFFICE_IDLE_SEED: '7' })).toEqual({ thresholdMs: 1500, seed: 7 });
    expect(roundTrip(true, { PIXEL_OFFICE_IDLE_MS: '1500', PIXEL_OFFICE_IDLE_SEED: '0' })).toEqual({ thresholdMs: 1500, seed: 0 });
  });

  it("a bad threshold falls back to the mode's default, and a bad seed to Math.random, without throwing", () => {
    for (const bad of ['', 'abc', '0', '-5', '1.5', '1e3', ' 1500', 'Infinity', '9'.repeat(400)]) {
      expect(roundTrip(true, { PIXEL_OFFICE_IDLE_MS: bad, PIXEL_OFFICE_IDLE_SEED: '7' }), bad).toEqual({ thresholdMs: Infinity, seed: null });
    }
    for (const bad of ['', 'x', '-1', '2.5']) {
      expect(roundTrip(true, { PIXEL_OFFICE_IDLE_MS: '1500', PIXEL_OFFICE_IDLE_SEED: bad }), bad).toEqual({ thresholdMs: 1500, seed: null });
    }
  });
});

describe('seededRng', () => {
  const take = (rng: () => number, n: number) => Array.from({ length: n }, rng);

  it('gives the same sequence for the same seed, and another for another seed', () => {
    expect(take(seededRng(7), 20)).toEqual(take(seededRng(7), 20));
    expect(take(seededRng(7), 20)).not.toEqual(take(seededRng(8), 20));
  });

  it('stays in [0, 1) and picks both halves', () => {
    const values = take(seededRng(42), 1000);
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(values.some((v) => v < 0.5) && values.some((v) => v >= 0.5)).toBe(true);
  });
});
