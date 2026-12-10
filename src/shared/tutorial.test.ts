import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TUTORIAL_IMAGE, TUTORIAL_PAGES, TUTORIAL_PAGE_IDS, tutorialImage } from './tutorial.ts';

/** Vite's `publicDir`: what the app serves next to its page. */
const ASSETS = new URL('../../assets/', import.meta.url);
const PNG_SIGNATURE = '89504e470d0a1a0a';

/** A PNG's size from its IHDR chunk. */
function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(0, 8).toString('hex')).toBe(PNG_SIGNATURE);
  expect(bytes.subarray(12, 16).toString('latin1')).toBe('IHDR');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('the tutorial pages (12/10 第 7 點)', () => {
  it('has every page once, in order', () => {
    expect(TUTORIAL_PAGES.map((p) => p.id)).toEqual([...TUTORIAL_PAGE_IDS]);
  });

  it('names each picture by its page number and id', () => {
    expect(TUTORIAL_PAGE_IDS.map(tutorialImage)).toEqual([
      'tutorial/01-welcome.png',
      'tutorial/02-walking.png',
      'tutorial/03-status.png',
      'tutorial/04-find-me.png',
      'tutorial/05-rooms.png',
      'tutorial/06-switch.png',
      'tutorial/07-quota.png',
      'tutorial/08-board.png',
      'tutorial/09-console.png',
    ]);
  });

  // `npm run tutorial-shots` takes them again when the office changes: an old picture is no failure, a missing one is.
  it('ships every picture at 480×300, nothing else in its folder, about 1 MB in all', () => {
    let total = 0;
    for (const id of TUTORIAL_PAGE_IDS) {
      const bytes = readFileSync(new URL(tutorialImage(id), ASSETS));
      expect(pngSize(bytes), id).toEqual(TUTORIAL_IMAGE);
      total += bytes.length;
    }
    expect(readdirSync(new URL('tutorial/', ASSETS)).sort()).toEqual(TUTORIAL_PAGE_IDS.map((id) => tutorialImage(id).slice('tutorial/'.length)));
    expect(total).toBeLessThanOrEqual(1024 * 1024);
  });
});
