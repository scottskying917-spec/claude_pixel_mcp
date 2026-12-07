import { describe, expect, it } from 'vitest';
import { ICON_SIZE, renderIcon } from './build-icon.ts';

const sprite = {
  palette: { '.': '#00000000', A: '#FF0000', B: '#00FF0080' },
  frames: { down_idle: { rows: ['A.', '.B'] } },
};
const pixel = (buf: Buffer, size: number, x: number, y: number) => [...buf.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];

describe('renderIcon', () => {
  it('scales the frame by the largest whole factor, centred, with hard pixel edges and transparent margins', () => {
    const out = renderIcon(sprite, 'down_idle', 10);
    expect(out.length).toBe(10 * 10 * 4);
    // 2x2 at scale 5 fills 10x10 exactly: A top-left, B (with its alpha) bottom-right.
    expect(pixel(out, 10, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(out, 10, 4, 4)).toEqual([255, 0, 0, 255]);
    expect(pixel(out, 10, 5, 0)).toEqual([0, 0, 0, 0]);
    expect(pixel(out, 10, 9, 9)).toEqual([0, 255, 0, 128]);
  });

  it('centres a frame that does not fill the square, the odd pixel of margin going right and down', () => {
    const out = renderIcon(sprite, 'down_idle', 12 + 2);
    // Scale 7 fills 14 exactly; at 13 the scale is 6 and the 1-pixel margin splits 0 left, 1 right.
    expect(pixel(out, 14, 0, 0)).toEqual([255, 0, 0, 255]);
    const odd = renderIcon(sprite, 'down_idle', 13);
    expect(pixel(odd, 13, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(odd, 13, 12, 12)).toEqual([0, 0, 0, 0]);
    expect(pixel(odd, 13, 11, 11)).toEqual([0, 255, 0, 128]);
    const wide = renderIcon({ ...sprite, frames: { down_idle: { rows: ['A'] } } }, 'down_idle', 5);
    expect([pixel(wide, 5, 0, 0), pixel(wide, 5, 2, 2)]).toEqual([[255, 0, 0, 255], [255, 0, 0, 255]]);
    expect(ICON_SIZE).toBe(256);
  });
});
