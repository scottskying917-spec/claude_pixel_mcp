import { MODEL_IDS, type ModelId, type Tile } from './types.ts';

export const OFFICE_WIDTH = 20;
export const OFFICE_HEIGHT = 14;
export const TILE_SIZE = 16;

export type TileDef =
  | { kind: 'wall' | 'floor' | 'door' | 'spawn' | 'desk' | 'pantry_counter' | 'pantry_floor' | 'cabinet' | 'file' | 'terminal'; solid: boolean; color: number }
  | { kind: 'seat'; model: ModelId; solid: false; color: number };

const SEAT_COLOR = 0x8a6a4a;

/** One entry per map character. Flat colors until the CC0 tileset lands. */
export const TILES: Readonly<Record<string, TileDef>> = {
  '#': { kind: 'wall', solid: true, color: 0x3b3a4a },
  '.': { kind: 'floor', solid: false, color: 0xd9c9a8 },
  '@': { kind: 'spawn', solid: false, color: 0xd9c9a8 },
  d: { kind: 'door', solid: false, color: 0x9c6b3c },
  D: { kind: 'desk', solid: true, color: 0x6b4a2f },
  K: { kind: 'pantry_counter', solid: true, color: 0x7f9fb0 },
  ',': { kind: 'pantry_floor', solid: false, color: 0xc4d6d9 },
  C: { kind: 'cabinet', solid: true, color: 0x5d6470 },
  f: { kind: 'file', solid: true, color: 0xf2d16b },
  T: { kind: 'terminal', solid: true, color: 0x3b6e8c },
  o: { kind: 'seat', model: 'opus', solid: false, color: SEAT_COLOR },
  n: { kind: 'seat', model: 'neon', solid: false, color: SEAT_COLOR },
  h: { kind: 'seat', model: 'hydrogen', solid: false, color: SEAT_COLOR },
  g: { kind: 'seat', model: 'grok', solid: false, color: SEAT_COLOR },
  s: { kind: 'seat', model: 'sonnet', solid: false, color: SEAT_COLOR },
};

/** Pantry top left, file icon and cabinet top right, five desks with a seat behind each, door at the bottom, the model switch terminal beside it. */
export const OFFICE_ROWS: readonly string[] = [
  '####################',
  '#KKKK..........fCC.#',
  '#,,,,..............#',
  '#,,,,..............#',
  '#....o..n..h..g..s.#',
  '#....D..D..D..D..D.#',
  '#..................#',
  '#..................#',
  '#..................#',
  '#..................#',
  '#..................#',
  '#........@.........#',
  '#...........T......#',
  '#########dd#########',
];

export interface Office {
  rows: readonly string[];
  spawn: Tile;
  seats: Readonly<Record<ModelId, Tile>>;
  /** Standing next to it opens the model switch menu. */
  terminal: Tile;
  /** Standing next to it opens the AI 找我 log. */
  file: Tile;
  /** Standing next to any of these opens the file cabinet. Left to right, top to bottom. */
  cabinet: readonly Tile[];
}

export class OfficeMapError extends Error {}

export function parseOffice(rows: readonly string[]): Office {
  if (rows.length !== OFFICE_HEIGHT) throw new OfficeMapError(`expected ${OFFICE_HEIGHT} rows, got ${rows.length}`);
  /** The tiles a map must have exactly one of. */
  const unique: Record<'spawn' | 'terminal' | 'file', Tile[]> = { spawn: [], terminal: [], file: [] };
  const cabinet: Tile[] = [];
  const seats: Partial<Record<ModelId, Tile>> = {};
  rows.forEach((row, y) => {
    if (row.length !== OFFICE_WIDTH) throw new OfficeMapError(`row ${y}: expected ${OFFICE_WIDTH} columns, got ${row.length}`);
    [...row].forEach((ch, x) => {
      const def = TILES[ch];
      if (!def) throw new OfficeMapError(`row ${y} column ${x}: unknown tile '${ch}'`);
      if (def.kind === 'spawn' || def.kind === 'terminal' || def.kind === 'file') unique[def.kind].push({ x, y });
      if (def.kind === 'cabinet') cabinet.push({ x, y });
      if (def.kind === 'seat') {
        if (seats[def.model]) throw new OfficeMapError(`second seat for ${def.model} at ${x},${y}`);
        seats[def.model] = { x, y };
      }
    });
  });
  for (const [kind, tiles] of Object.entries(unique)) {
    if (tiles.length !== 1) throw new OfficeMapError(`expected 1 ${kind}, got ${tiles.length}`);
  }
  if (!cabinet.length) throw new OfficeMapError('no cabinet');
  const missing = MODEL_IDS.filter((id) => !seats[id]);
  if (missing.length) throw new OfficeMapError(`no seat for ${missing.join(', ')}`);
  return { rows, spawn: unique.spawn[0], seats: seats as Record<ModelId, Tile>, terminal: unique.terminal[0], file: unique.file[0], cabinet };
}

/** The tile definition at a position, or undefined outside the map. */
export function tileAt(office: Office, { x, y }: Tile): TileDef | undefined {
  const ch = office.rows[y]?.[x];
  return ch === undefined ? undefined : TILES[ch];
}
