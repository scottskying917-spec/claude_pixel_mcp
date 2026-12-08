/**
 * Just enough of the protobuf wire format to read what the user typed in an agy conversation (12/8 v2): agy keeps
 * each step as a protobuf in its own SQLite file, and a user step (`step_type` 14) holds the text at field 19 → 2
 * (19 → 3 → 1 holds it again). Measured on agy's own files, not a published format: anything odd reads as null.
 * The encoder writes the same shape for test fixtures. Pure: no Node, no DOM.
 */

/** Where agy keeps the user's text in a user step, most direct first. */
export const AGY_USER_TEXT_PATHS: readonly (readonly number[])[] = [
  [19, 2],
  [19, 3, 1],
];

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** A varint at `at`: its value (exact up to 2^53) and the next offset; null when cut off or longer than 10 bytes. */
function varint(bytes: Uint8Array, at: number): { value: number; next: number } | null {
  let value = 0;
  let scale = 1;
  for (let i = at; i < bytes.length && i < at + 10; i++) {
    value += (bytes[i] & 0x7f) * scale;
    if (bytes[i] < 0x80) return { value, next: i + 1 };
    scale *= 128;
  }
  return null;
}

/** The first length-delimited `field` at this level; null when the bytes end early or carry a wire type it cannot skip. */
function lengthDelimited(bytes: Uint8Array, field: number): Uint8Array | null {
  let at = 0;
  while (at < bytes.length) {
    const tag = varint(bytes, at);
    if (tag === null) return null;
    at = tag.next;
    const wire = tag.value % 8;
    const number = Math.floor(tag.value / 8);
    if (wire === 0) {
      const skipped = varint(bytes, at);
      if (skipped === null) return null;
      at = skipped.next;
    } else if (wire === 1 || wire === 5) {
      at += wire === 1 ? 8 : 4;
    } else if (wire === 2) {
      const length = varint(bytes, at);
      if (length === null || length.next + length.value > bytes.length) return null;
      if (number === field) return bytes.subarray(length.next, length.next + length.value);
      at = length.next + length.value;
    } else {
      return null;
    }
  }
  return null;
}

/** The UTF-8 string at `path` (field numbers, outermost first); null when absent, malformed or not UTF-8. */
export function protoString(bytes: Uint8Array, path: readonly number[]): string | null {
  let current: Uint8Array | null = bytes;
  for (const field of path) {
    current = lengthDelimited(current, field);
    if (current === null) return null;
  }
  try {
    return utf8.decode(current);
  } catch {
    return null;
  }
}

/** What the user typed in one agy user step, by the first path that holds a non-blank string; null when none does. */
export function agyUserText(payload: Uint8Array): string | null {
  for (const path of AGY_USER_TEXT_PATHS) {
    const text = protoString(payload, path);
    if (text !== null && text.trim() !== '') return text;
  }
  return null;
}

// ---- Encoding, for fixtures ----

function encodeVarint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 128) | 0x80);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
}

/** One length-delimited field. */
export const protoField = (field: number, body: Uint8Array): Uint8Array => Uint8Array.from([...encodeVarint(field * 8 + 2), ...encodeVarint(body.length), ...body]);

/** One varint field, as agy's payloads carry around the text. */
export const protoVarint = (field: number, value: number): Uint8Array => Uint8Array.from([...encodeVarint(field * 8), ...encodeVarint(value)]);

export const concatBytes = (...parts: Uint8Array[]): Uint8Array => Uint8Array.from(parts.flatMap((part) => [...part]));

/** A user step as agy writes it: the text at 19 → 2 and again at 19 → 3 → 1, among other fields. */
export function encodeAgyUserStep(text: string): Uint8Array {
  const body = new TextEncoder().encode(text);
  return concatBytes(
    protoVarint(1, 14),
    protoField(5, protoField(12, new TextEncoder().encode('00000000-0000-4000-8000-000000000000'))),
    protoField(19, concatBytes(protoField(2, body), protoField(3, protoField(1, body)))),
  );
}
