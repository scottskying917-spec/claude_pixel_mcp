import { describe, expect, it } from 'vitest';
import { OFFICE_HEIGHT, OFFICE_ROWS, OFFICE_WIDTH, OfficeMapError, parseOffice, tileAt } from './office.ts';
import { MODEL_IDS } from './types.ts';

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
    ['no file icon', OFFICE_ROWS.map((row) => row.replace('f', '.'))],
    ['two file icons', replaceAt(OFFICE_ROWS, 3, 8, 'f')],
    ['no cabinet', OFFICE_ROWS.map((row) => row.replaceAll('C', '.'))],
  ])('%s', (_, rows) => {
    expect(() => parseOffice(rows)).toThrow(OfficeMapError);
  });
});
