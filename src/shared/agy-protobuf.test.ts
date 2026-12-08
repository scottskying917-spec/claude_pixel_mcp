import { describe, expect, it } from 'vitest';
import { agyUserText, concatBytes, encodeAgyUserStep, protoField, protoString, protoVarint } from './agy-protobuf.ts';

const text = (s: string) => new TextEncoder().encode(s);

describe('protoString', () => {
  it('reads a nested UTF-8 string past varint, 64-bit and 32-bit fields', () => {
    const fixed64 = Uint8Array.from([0x11, 1, 2, 3, 4, 5, 6, 7, 8]);
    const fixed32 = Uint8Array.from([0x1d, 1, 2, 3, 4]);
    const bytes = concatBytes(protoVarint(1, 300), fixed64, fixed32, protoField(19, concatBytes(protoVarint(1, 7), protoField(2, text('中文訊息 ok')))));
    expect(protoString(bytes, [19, 2])).toBe('中文訊息 ok');
  });

  it('takes the first matching field and skips earlier different ones', () => {
    const bytes = concatBytes(protoField(4, text('no')), protoField(19, protoField(2, text('first'))), protoField(19, protoField(2, text('second'))));
    expect(protoString(bytes, [19, 2])).toBe('first');
  });

  it('reads a varint wider than 32 bits without overflow', () => {
    const bytes = concatBytes(protoVarint(1, 2 ** 40 + 5), protoField(2, text('after')));
    expect(protoString(bytes, [2])).toBe('after');
  });

  it('is null for an absent field, cut-off bytes, a bad wire type, invalid UTF-8 and nothing', () => {
    const good = protoField(19, protoField(2, text('hello')));
    expect(protoString(good, [19, 9])).toBeNull();
    expect(protoString(good.subarray(0, good.length - 2), [19, 2])).toBeNull();
    expect(protoString(Uint8Array.from([0x0b, 1, 2]), [19, 2])).toBeNull();
    expect(protoString(protoField(2, Uint8Array.from([0xff, 0xfe])), [2])).toBeNull();
    expect(protoString(new Uint8Array(0), [19, 2])).toBeNull();
    expect(protoString(Uint8Array.from([0x80, 0x80, 0x80]), [1])).toBeNull();
  });
});

describe('agyUserText', () => {
  it('reads what encodeAgyUserStep wrote', () => {
    expect(agyUserText(encodeAgyUserStep('把切換選單改成中文'))).toBe('把切換選單改成中文');
  });

  it('falls back to 19 → 3 → 1 when 19 → 2 is missing', () => {
    expect(agyUserText(protoField(19, protoField(3, protoField(1, text('備援')))))).toBe('備援');
  });

  it('falls back when 19 → 2 is there but blank (Neon review v2)', () => {
    const blank = protoField(19, concatBytes(protoField(2, text(' ')), protoField(3, protoField(1, text('備援')))));
    expect(agyUserText(blank)).toBe('備援');
  });

  it('is null when neither path holds a non-blank string', () => {
    expect(agyUserText(protoVarint(1, 14))).toBeNull();
    expect(agyUserText(protoField(19, protoField(2, text(''))))).toBeNull();
  });
});
