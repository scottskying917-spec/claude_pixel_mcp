import { describe, expect, it } from 'vitest';
import { OFFICE_HEIGHT, OFFICE_ROWS, OFFICE_WIDTH, OfficeMapError, TILES, parseOffice, tileAt } from './office.ts';
import { MODEL_IDS, type Tile } from './types.ts';
import { findPath } from './visits.ts';

const office = parseOffice(OFFICE_ROWS);
const kinds = (y: number) => [...OFFICE_ROWS[y]].map((_, x) => tileAt(office, { x, y })?.kind);
const replaceAt = (rows: readonly string[], x: number, y: number, ch: string) =>
  rows.map((row, i) => (i === y ? row.slice(0, x) + ch + row.slice(x + 1) : row));

describe('parseOffice on the shipped map', () => {
  it('is 20 by 14', () => {
    expect(OFFICE_ROWS).toHaveLength(OFFICE_HEIGHT);
    for (const row of OFFICE_ROWS) expect(row).toHaveLength(OFFICE_WIDTH);
    expect([OFFICE_WIDTH, OFFICE_HEIGHT]).toEqual([20, 14]);
  });

  it('finds a seat for every model, each with a desk directly below it', () => {
    expect(Object.keys(office.seats).sort()).toEqual([...MODEL_IDS].sort());
    for (const id of MODEL_IDS) {
      const seat = office.seats[id];
      expect(tileAt(office, seat)).toMatchObject({ kind: 'seat', model: id });
      expect(tileAt(office, { x: seat.x, y: seat.y + 1 })?.kind).toBe('desk');
    }
  });

  it('has outer walls with a door gap at the bottom', () => {
    expect(kinds(0).every((k) => k === 'wall')).toBe(true);
    for (let y = 0; y < OFFICE_HEIGHT; y++) {
      expect(tileAt(office, { x: 0, y })?.kind).toBe('wall');
      expect(tileAt(office, { x: OFFICE_WIDTH - 1, y })?.kind).toBe('wall');
    }
    const bottom = kinds(OFFICE_HEIGHT - 1);
    expect(bottom).toContain('door');
    expect(bottom.filter((k) => k !== 'door').every((k) => k === 'wall')).toBe(true);
  });

  it('has a pantry and a file icon next to a cabinet', () => {
    const all = OFFICE_ROWS.flatMap((_, y) => kinds(y));
    expect(all).toContain('pantry_counter');
    expect(all).toContain('pantry_floor');
    const fileY = OFFICE_ROWS.findIndex((row) => row.includes('f'));
    const fileX = OFFICE_ROWS[fileY].indexOf('f');
    const neighbours = [-1, 1].map((dx) => tileAt(office, { x: fileX + dx, y: fileY })?.kind);
    expect(neighbours).toContain('cabinet');
  });

  it('has one solid terminal at (12,12), beside the walk from spawn to the door', () => {
    expect(office.terminal).toEqual({ x: 12, y: 12 });
    expect(tileAt(office, office.terminal)).toMatchObject({ kind: 'terminal', solid: true });
    expect(OFFICE_ROWS.join('').split('T')).toHaveLength(2);
  });

  it('has one solid control panel at (16,12), right of the terminal, reachable from the spawn (12/9 第 4 點)', () => {
    expect(office.console).toEqual({ x: 16, y: 12 });
    expect(tileAt(office, office.console)).toMatchObject({ kind: 'console', solid: true });
    expect(OFFICE_ROWS.join('').split('P')).toHaveLength(2);
    expect(findPath(office, office.spawn, { x: 15, y: 12 }, [])).not.toBeNull();
  });
});

describe('parseOffice finds the update box', () => {
  it('has it at (7,12), left of the walk from spawn to the door as the terminal is right of it: plain walkable floor until an update shows it', () => {
    expect(office.updateBox).toEqual({ x: 7, y: 12 });
    expect(tileAt(office, office.updateBox)).toMatchObject({ kind: 'update_box', solid: false, color: TILES['.'].color });
  });
});

describe('parseOffice finds the file icon and the cabinet', () => {
  it('has the file icon at (15,1) and the cabinet right of it at (16,1) and (17,1), both solid', () => {
    expect(office.file).toEqual({ x: 15, y: 1 });
    expect(office.cabinet).toEqual([
      { x: 16, y: 1 },
      { x: 17, y: 1 },
    ]);
    for (const tile of [office.file, ...office.cabinet]) expect(tileAt(office, tile)?.solid).toBe(true);
  });
});

describe('parseOffice finds the workflow board (M8 D9)', () => {
  it('stands on the wall at (9,1) and (10,1), solid, straight above the spawn', () => {
    expect(office.board).toEqual([
      { x: 9, y: 1 },
      { x: 10, y: 1 },
    ]);
    for (const tile of office.board) expect(tileAt(office, tile)).toMatchObject({ kind: 'board', solid: true });
    expect(office.board[0].x).toBe(office.spawn.x);
  });
});

const t = (x: number, y: number): Tile => ({ x, y });
const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const around = (tile: Tile) => [t(tile.x, tile.y - 1), t(tile.x - 1, tile.y), t(tile.x + 1, tile.y), t(tile.x, tile.y + 1)];

describe('parseOffice finds the guest seats, the waiting tiles, the doors and the pantry (M4 D4)', () => {
  it('has three walkable guest seats left to right, each with a solid desk directly below it', () => {
    expect(office.guestSeats).toEqual([t(2, 7), t(14, 7), t(17, 7)]);
    for (const seat of office.guestSeats) {
      expect(tileAt(office, seat)).toMatchObject({ kind: 'guest_seat', solid: false });
      expect(tileAt(office, t(seat.x, seat.y + 1))).toMatchObject({ kind: 'desk', solid: true });
    }
  });

  it('has the two doors at the bottom, left to right', () => {
    expect(office.doors).toEqual([t(9, 13), t(10, 13)]);
  });

  it('has the eight pantry tiles, the row by the counter first, each left to right', () => {
    expect(office.pantry).toEqual([t(1, 2), t(2, 2), t(3, 2), t(4, 2), t(1, 3), t(2, 3), t(3, 3), t(4, 3)]);
    for (const tile of office.pantry.slice(0, 4)) expect(tileAt(office, t(tile.x, tile.y - 1))?.kind).toBe('pantry_counter');
  });

  it('has waiting tiles on open floor, clear of the spawn, the terminal, the file icon and the cabinet', () => {
    expect(office.waitingTiles.length).toBeGreaterThanOrEqual(3);
    const keepClear = [office.spawn, ...around(office.terminal), ...around(office.file), ...office.cabinet.flatMap(around)];
    for (const tile of office.waitingTiles) {
      expect(tileAt(office, tile), JSON.stringify(tile)).toMatchObject({ kind: 'waiting', solid: false, color: TILES['.'].color });
      expect(keepClear.some((c) => same(c, tile)), JSON.stringify(tile)).toBe(false);
    }
  });
});

/**
 * Every walk the e2e specs and the verify journeys take with the arrow keys, as corners: the player walks straight
 * from each corner to the next. Taken from `e2e/*.spec.ts` and `drive.ts`, so a new solid tile on one of them fails here
 * before an e2e run does.
 */
const ROUTES: Readonly<Record<string, readonly Tile[]>> = {
  // drive.ts player-move: up, left to the wall, to Opus's desk, to Neon's side, held down, up once more.
  'journey player-move': [t(9, 11), t(9, 10), t(1, 10), t(5, 10), t(5, 6), t(9, 6), t(9, 4), t(9, 10), t(9, 9)],
  'journey inspect-card': [t(9, 11), t(11, 11), t(11, 6), t(8, 6), t(8, 8)],
  'journey model-switch': [t(9, 11), t(12, 11), t(9, 11)],
  'journey find-me': [t(9, 11), t(15, 11), t(15, 2)],
  'journey file-cabinet': [t(9, 11), t(16, 11), t(16, 2), t(16, 3)],
  // quota-red and live-activity never walk.
  'e2e m1-u1': [t(9, 11), t(9, 10), t(1, 10), t(9, 10), t(9, 4), t(9, 5)],
  // The key held right goes on until the other window takes focus: as far as the wall at most.
  'e2e m1-u2': [t(9, 11), t(9, 10), t(18, 10)],
  'e2e m2-visuals': [t(9, 11), t(8, 11), t(8, 6), t(8, 8), t(8, 9), t(16, 9), t(16, 6), t(17, 6)],
  'e2e m2.5-model-switch': [t(9, 11), t(12, 11), t(9, 11), t(9, 10), t(18, 10)],
  'e2e m3-cabinet': [t(9, 11), t(16, 11), t(16, 2), t(16, 3)],
  'e2e m3-find-me follow': [t(9, 11), t(16, 11), t(13, 11)],
  'e2e m3-find-me log': [t(9, 11), t(15, 11), t(15, 2), t(15, 3)],
  'e2e m4-monitor-card': [t(9, 11), t(9, 6), t(14, 6), t(1, 6), t(1, 12), t(1, 2), t(18, 2)],
  // With no update the m7 spec also steps onto the box's tile, which is then plain floor.
  'e2e m7-update': [t(9, 11), t(7, 11)],
  'journey workflow-board': [t(9, 11), t(9, 2)],
  'e2e m8-workflow-board': [t(9, 11), t(9, 2)],
};

/** Every tile from the first corner on, one step at a time. */
function stepsOf(corners: readonly Tile[]): Tile[] {
  const tiles = [corners[0]];
  for (const corner of corners.slice(1)) {
    const last = () => tiles.at(-1)!;
    expect(last().x === corner.x || last().y === corner.y, `${JSON.stringify(last())} to ${JSON.stringify(corner)} is a straight walk`).toBe(true);
    while (!same(last(), corner)) tiles.push(t(last().x + Math.sign(corner.x - last().x), last().y + Math.sign(corner.y - last().y)));
  }
  return tiles;
}

describe('the routes the e2e specs and the verify journeys walk', () => {
  it.each(Object.entries(ROUTES))('%s stays on walkable tiles, off every guest seat, waiting tile and the update box', (_, corners) => {
    const taken = [...office.guestSeats, ...office.waitingTiles, office.updateBox];
    for (const tile of stepsOf(corners)) {
      expect(tileAt(office, tile)?.solid, JSON.stringify(tile)).toBe(false);
      expect(taken.some((s) => same(s, tile)), JSON.stringify(tile)).toBe(false);
    }
  });
});

describe('BFS reaches what the creatures walk to', () => {
  const fixedSeats = MODEL_IDS.map((id) => office.seats[id]);
  const allSeats = [...fixedSeats, ...office.guestSeats];
  /** Everyone else sits, and the player stands on the spawn. */
  const avoidFrom = (from: Tile) => [office.spawn, ...allSeats.filter((s) => !same(s, from))];
  const reaches = (from: Tile, goals: readonly Tile[]) => goals.some((goal) => findPath(office, from, goal, avoidFrom(from)) !== null);

  it.each(allSeats.map((seat) => [`${seat.x},${seat.y}`, seat] as const))('from the seat at %s: a tile next to the spawn, and a door', (_, seat) => {
    expect(reaches(seat, around(office.spawn))).toBe(true);
    expect(reaches(seat, office.doors)).toBe(true);
  });

  it('from each door: every guest seat and every waiting tile', () => {
    for (const door of office.doors) {
      for (const goal of [...office.guestSeats, ...office.waitingTiles]) expect(findPath(office, door, goal, [office.spawn, ...fixedSeats]), JSON.stringify(goal)).not.toBeNull();
    }
  });
});

describe('parseOffice rejects bad maps', () => {
  it.each([
    ['too few rows', OFFICE_ROWS.slice(1)],
    ['a short row', OFFICE_ROWS.map((row, y) => (y === 3 ? row.slice(1) : row))],
    ['an unknown tile', replaceAt(OFFICE_ROWS, 3, 3, 'Z')],
    ['a missing seat', OFFICE_ROWS.map((row) => row.replace('g', '.'))],
    ['a second seat for one model', replaceAt(OFFICE_ROWS, 3, 8, 'o')],
    ['no spawn', OFFICE_ROWS.map((row) => row.replace('@', '.'))],
    ['two spawns', replaceAt(OFFICE_ROWS, 3, 8, '@')],
    ['no terminal', OFFICE_ROWS.map((row) => row.replace('T', '.'))],
    ['two terminals', replaceAt(OFFICE_ROWS, 3, 8, 'T')],
    ['no control panel', OFFICE_ROWS.map((row) => row.replace('P', '.'))],
    ['two control panels', replaceAt(OFFICE_ROWS, 3, 8, 'P')],
    ['no update box', OFFICE_ROWS.map((row) => row.replace('b', '.'))],
    ['two update boxes', replaceAt(OFFICE_ROWS, 3, 8, 'b')],
    ['no file icon', OFFICE_ROWS.map((row) => row.replace('f', '.'))],
    ['two file icons', replaceAt(OFFICE_ROWS, 3, 8, 'f')],
    ['no cabinet', OFFICE_ROWS.map((row) => row.replaceAll('C', '.'))],
    ['no workflow board', OFFICE_ROWS.map((row) => row.replaceAll('W', '.'))],
    ['no door', OFFICE_ROWS.map((row) => row.replaceAll('d', '#'))],
  ])('%s', (_, rows) => {
    expect(() => parseOffice(rows)).toThrow(OfficeMapError);
  });
});
