/**
 * The app icon for the Windows package (M6 D7): Koru's `down_idle` frame, scaled up with hard pixel edges and
 * centred on a transparent 256x256 square, written to build-resources/icon.png for electron-builder.
 * Koru is this project's own art (CC BY 4.0, assets/LICENSE); nothing here is drawn from anything else.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng } from './build-sprites.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ICON_SIZE = 256;
const SOURCE = join(ROOT, 'assets', 'art-src', 'creature_opus.sprite.json');
const OUT = join(ROOT, 'build-resources', 'icon.png');

interface SpriteSource {
  palette: Record<string, string>;
  frames: Record<string, { rows: string[] }>;
}

/** `#RRGGBB` or `#RRGGBBAA` as four bytes. */
function rgba(hex: string): [number, number, number, number] {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return [n(1), n(3), n(5), hex.length > 7 ? n(7) : 255];
}

/** The frame at the largest whole scale that fits `size`, centred; RGBA, row by row. */
export function renderIcon(sprite: SpriteSource, frame = 'down_idle', size = ICON_SIZE): Buffer {
  const rows = sprite.frames[frame].rows;
  const scale = Math.floor(size / Math.max(rows.length, ...rows.map((r) => r.length)));
  const left = Math.floor((size - rows[0].length * scale) / 2);
  const top = Math.floor((size - rows.length * scale) / 2);
  const out = Buffer.alloc(size * size * 4);
  rows.forEach((row, y) =>
    [...row].forEach((key, x) => {
      const color = rgba(sprite.palette[key]);
      for (let dy = 0; dy < scale; dy++)
        for (let dx = 0; dx < scale; dx++) out.set(color, ((top + y * scale + dy) * size + left + x * scale + dx) * 4);
    }),
  );
  return out;
}

function main(): number {
  const sprite = JSON.parse(readFileSync(SOURCE, 'utf8')) as SpriteSource;
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, encodePng(ICON_SIZE, ICON_SIZE, renderIcon(sprite)));
  console.log(`wrote ${ICON_SIZE}x${ICON_SIZE} icon to build-resources/icon.png`);
  return 0;
}

if (resolve(process.argv[1] ?? '').toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) process.exitCode = main();
