import { MODEL_IDS, type ModelId, type Tile } from './types.ts';

export const OFFICE_WIDTH = 20;
export const OFFICE_HEIGHT = 14;
export const TILE_SIZE = 16;

export type TileDef =
  | {
      kind: 'wall' | 'floor' | 'door' | 'spawn' | 'desk' | 'pantry_counter' | 'pantry_floor' | 'cabinet' | 'file' | 'terminal' | 'console' | 'update_box' | 'guest_seat' | 'waiting' | 'board';
      solid: boolean;
      color: number;
    }
  | { kind: 'seat'; model: ModelId; solid: false; color: number };

const SEAT_COLOR = 0x8a6a4a;
const FLOOR_COLOR = 0xd9c9a8;

/** One entry per map character. Flat colors until the CC0 tileset lands. */
export const TILES: Readonly<Record<string, TileDef>> = {
  '#': { kind: 'wall', solid: true, color: 0x3b3a4a },
  '.': { kind: 'floor', solid: false, color: FLOOR_COLOR },
  '@': { kind: 'spawn', solid: false, color: FLOOR_COLOR },
  // Where a subagent sits (M4 D4), walkable while empty.
  u: { kind: 'guest_seat', solid: false, color: SEAT_COLOR },
  // Where a subagent stands while every guest seat is taken: plain floor to the eye.
  w: { kind: 'waiting', solid: false, color: FLOOR_COLOR },
  d: { kind: 'door', solid: false, color: 0x9c6b3c },
  D: { kind: 'desk', solid: true, color: 0x6b4a2f },
  K: { kind: 'pantry_counter', solid: true, color: 0x7f9fb0 },
  ',': { kind: 'pantry_floor', solid: false, color: 0xc4d6d9 },
  C: { kind: 'cabinet', solid: true, color: 0x5d6470 },
  f: { kind: 'file', solid: true, color: 0xf2d16b },
  T: { kind: 'terminal', solid: true, color: 0x3b6e8c },
  // The control panel (12/9 第 4 點), a console on the floor: the scene draws it; standing next to it opens the accounts window.
  P: { kind: 'console', solid: true, color: 0x4a4458 },
  // The workflow board (M8 D9) on the wall, two tiles wide: the scene draws its picture over them.
  W: { kind: 'board', solid: true, color: 0xf4f1e8 },
  // Where the glowing box stands while a new version waits: plain floor to the eye and the feet until then.
  b: { kind: 'update_box', solid: false, color: FLOOR_COLOR },
  o: { kind: 'seat', model: 'opus', solid: false, color: SEAT_COLOR },
  n: { kind: 'seat', model: 'neon', solid: false, color: SEAT_COLOR },
  h: { kind: 'seat', model: 'hydrogen', solid: false, color: SEAT_COLOR },
  g: { kind: 'seat', model: 'grok', solid: false, color: SEAT_COLOR },
  s: { kind: 'seat', model: 'sonnet', solid: false, color: SEAT_COLOR },
};

/**
 * Pantry top left, the workflow board on the wall in the middle, file icon and cabinet top right, five desks with a seat behind each, three guest desks below them
 * with the waiting tiles beside, door at the bottom, the model switch terminal right of it and the update box left, and
 * the control panel (第 4 點) further right on the bottom row, out of the doors' way.
 */
export const OFFICE_ROWS: readonly string[] = [
  '####################',
  '#KKKK....WW....fCC.#',
  '#,,,,..............#',
  '#,,,,..............#',
  '#....o..n..h..g..s.#',
  '#....D..D..D..D..D.#',
  '#..................#',
  '#.u...........u..u.#',
  '#.Dww.......wwD..Dw#',
  '#..................#',
  '#..................#',
  '#........@.........#',
  '#......b....T...P..#',
  '#########dd#########',
];

export interface Office {
  rows: readonly string[];
  spawn: Tile;
  seats: Readonly<Record<ModelId, Tile>>;
  /** Standing next to it opens the model switch menu. */
  terminal: Tile;
  /** The control panel: standing next to it opens the accounts window (第 4 點). */
  console: Tile;
  /** Where a new version shows as a glowing box; next to it, Enter or Space starts the update. */
  updateBox: Tile;
  /** Standing next to it opens the AI 找我 log. */
  file: Tile;
  /** Standing next to any of these opens the file cabinet. Left to right, top to bottom. */
  cabinet: readonly Tile[];
  /** The workflow board (M8): standing next to it, or a click on it, opens the board. Left to right. */
  board: readonly Tile[];
  /** Where subagents sit, each behind a desk. Left to right. */
  guestSeats: readonly Tile[];
  /** Where subagents stand while every guest seat is taken. Top to bottom, left to right. */
  waitingTiles: readonly Tile[];
  /** Where subagents come in and leave. Left to right. */
  doors: readonly Tile[];
  /** Where an idle creature goes for a drink: the row by the counter first, each left to right. */
  pantry: readonly Tile[];
}

export class OfficeMapError extends Error {}

export function parseOffice(rows: readonly string[]): Office {
  if (rows.length !== OFFICE_HEIGHT) throw new OfficeMapError(`expected ${OFFICE_HEIGHT} rows, got ${rows.length}`);
  /** The tiles a map must have exactly one of. */
  const unique: Record<'spawn' | 'terminal' | 'console' | 'update_box' | 'file', Tile[]> = { spawn: [], terminal: [], console: [], update_box: [], file: [] };
  /** The tiles a map lists, in reading order. */
  const lists: Record<'cabinet' | 'board' | 'guest_seat' | 'waiting' | 'door' | 'pantry_floor', Tile[]> = { cabinet: [], board: [], guest_seat: [], waiting: [], door: [], pantry_floor: [] };
  const seats: Partial<Record<ModelId, Tile>> = {};
  rows.forEach((row, y) => {
    if (row.length !== OFFICE_WIDTH) throw new OfficeMapError(`row ${y}: expected ${OFFICE_WIDTH} columns, got ${row.length}`);
    [...row].forEach((ch, x) => {
      const def = TILES[ch];
      if (!def) throw new OfficeMapError(`row ${y} column ${x}: unknown tile '${ch}'`);
      if (def.kind in unique) unique[def.kind as keyof typeof unique].push({ x, y });
      if (def.kind in lists) lists[def.kind as keyof typeof lists].push({ x, y });
      if (def.kind === 'seat') {
        if (seats[def.model]) throw new OfficeMapError(`second seat for ${def.model} at ${x},${y}`);
        seats[def.model] = { x, y };
      }
    });
  });
  for (const [kind, tiles] of Object.entries(unique)) {
    if (tiles.length !== 1) throw new OfficeMapError(`expected 1 ${kind}, got ${tiles.length}`);
  }
  if (!lists.cabinet.length) throw new OfficeMapError('no cabinet');
  if (!lists.board.length) throw new OfficeMapError('no workflow board');
  if (!lists.door.length) throw new OfficeMapError('no door');
  const missing = MODEL_IDS.filter((id) => !seats[id]);
  if (missing.length) throw new OfficeMapError(`no seat for ${missing.join(', ')}`);
  return {
    rows,
    spawn: unique.spawn[0],
    seats: seats as Record<ModelId, Tile>,
    terminal: unique.terminal[0],
    console: unique.console[0],
    updateBox: unique.update_box[0],
    file: unique.file[0],
    cabinet: lists.cabinet,
    board: lists.board,
    guestSeats: lists.guest_seat,
    waitingTiles: lists.waiting,
    doors: lists.door,
    // Reading order already puts the row by the counter first.
    pantry: lists.pantry_floor,
  };
}

/** The tile definition at a position, or undefined outside the map. */
export function tileAt(office: Office, { x, y }: Tile): TileDef | undefined {
  const ch = office.rows[y]?.[x];
  return ch === undefined ? undefined : TILES[ch];
}
