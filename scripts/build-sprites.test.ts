import { describe, expect, it } from 'vitest';
import { loadSprites } from './build-sprites.ts';

/** A 2x2 sprite whose every frame is the same two rows, feet on the bottom row. */
const rows = ['AB', 'BA'];
const frames = Object.fromEntries(['down', 'left', 'right', 'up'].flatMap((d) => ['idle', 'step_a', 'step_b'].map((s) => [`${d}_${s}`, { rows }])));
const owl = { id: 'creature_owl', name: 'Owl', license: 'CC-BY-4.0', size: [2, 2], palette: { '.': '#00000000', A: '#FF0000', B: '#00FF00' }, frames };
const source = (data: unknown, file = `${(data as { id: string }).id}.sprite.json`) => ({ file, data });

describe('loadSprites: variants (12/9 第 3 點)', () => {
  it("draws a variant with its base's frames, swapping only the colours it lists", () => {
    const mint = { id: 'creature_mint', name: 'Mint', base: 'creature_owl', palette: { A: '#00FFAA' } };
    const { sprites, errors } = loadSprites([source(owl), source(mint)]);
    expect(errors).toEqual([]);
    const [base, variant] = sprites;
    expect([variant.id, variant.name, variant.license]).toEqual(['creature_mint', 'Mint', 'CC-BY-4.0']);
    expect(variant.grid).toEqual(base.grid);
    expect(variant.palette.get('A')).toEqual([0, 255, 170, 255]);
    expect(variant.palette.get('B')).toEqual(base.palette.get('B'));
  });

  it('refuses a variant of nothing, of a variant, with frames or a size, or swapping a colour its base has not', () => {
    const bad = [
      { id: 'creature_lost', name: 'Lost', base: 'creature_none', palette: {} },
      { id: 'creature_mint', name: 'Mint', base: 'creature_owl', palette: { A: '#00FFAA' } },
      { id: 'creature_twice', name: 'Twice', base: 'creature_mint', palette: {} },
      { id: 'creature_framed', name: 'Framed', base: 'creature_owl', frames },
      { id: 'creature_sized', name: 'Sized', base: 'creature_owl', size: [2, 2] },
      { id: 'creature_new', name: 'New', base: 'creature_owl', palette: { Z: '#000000' } },
    ];
    const { sprites, errors } = loadSprites([source(owl), ...bad.map((b) => source(b))]);
    expect(sprites.map((s) => s.id)).toEqual(['creature_owl', 'creature_mint']);
    expect(errors.map((e) => [e.file, e.message])).toEqual([
      ['creature_lost.sprite.json', "base 'creature_none' is not a sprite"],
      ['creature_twice.sprite.json', "base 'creature_mint' is itself a variant"],
      ['creature_framed.sprite.json', 'a variant takes its frames and size from its base'],
      ['creature_sized.sprite.json', 'a variant takes its frames and size from its base'],
      ['creature_new.sprite.json', 'palette swaps characters its base has not: Z'],
    ]);
  });
});
