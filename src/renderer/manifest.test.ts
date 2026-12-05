import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseManifest } from './manifest.ts';

const good = { id: 'creature_neon', name: 'Prizu', file: 'creature_neon.png', frameWidth: 16, frameHeight: 16 };
const withEntry = (entry: unknown) => ({ sprites: [good, entry] });

describe('parseManifest', () => {
  it('accepts the manifest that build-sprites writes', () => {
    const url = new URL('../../assets/sprites/manifest.json', import.meta.url);
    const sheets = parseManifest(JSON.parse(readFileSync(url, 'utf8')));
    expect(sheets.map((s) => s.id)).toContain('player');
  });

  it('rejects a manifest without a sprites array', () => {
    for (const data of [null, {}, { sprites: 'x' }]) expect(() => parseManifest(data)).toThrow(/no sprites array/);
  });

  it.each([
    ['null entry', null],
    ['non-object entry', 7],
    ['empty id', { ...good, id: '' }],
    ['no name', { ...good, name: undefined }],
    ['zero frame width', { ...good, frameWidth: 0 }],
    ['negative frame height', { ...good, frameHeight: -16 }],
    ['fractional frame size', { ...good, frameWidth: 15.5 }],
    ['path in file', { ...good, file: '../secret.png' }],
    ['subfolder in file', { ...good, file: 'a/b.png' }],
    ['backslash in file', { ...good, file: 'a\\b.png' }],
    ['not a png', { ...good, file: 'creature_neon.json' }],
  ])('rejects an entry with %s', (_name, entry) => {
    expect(() => parseManifest(withEntry(entry))).toThrow(/entry 1 is malformed/);
  });
});
