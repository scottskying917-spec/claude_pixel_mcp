import { describe, expect, it } from 'vitest';
import { clickTarget, planRoute, standTiles } from './click-walk.ts';
import { OFFICE_ROWS, parseOffice, tileAt } from './office.ts';
import type { ClickTarget, ModelId, Tile } from './types.ts';
import { createWorld, type World } from './world.ts';

const office = parseOffice(OFFICE_ROWS);
const t = (x: number, y: number): Tile => ({ x, y });
const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const nextTo = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
const creature = (world: World, id: ModelId) => world.creatures.find((c) => c.id === id)!;
/** A world with the update box standing. */
const withBox = (world: World) => Object.assign(world, { update: { phase: 'available', version: '0.2.1', bannerShown: true } as World['update'] });

describe('clickTarget', () => {
  const world = createWorld(office);
  const click = (tile: Tile) => clickTarget(office, world, tile);

  it('picks a creature on its tile, and the one sitting behind a desk clicked', () => {
    expect(click(office.seats.neon)).toEqual({ kind: 'creature', key: 'model:neon' });
    expect(click(t(office.seats.neon.x, office.seats.neon.y + 1))).toEqual({ kind: 'creature', key: 'model:neon' });
    // Hydrogen out on a walk: picked where it stands, and its empty seat is plain floor.
    const away = createWorld(office);
    creature(away, 'hydrogen').tile = t(4, 10);
    expect(clickTarget(office, away, t(4, 10))).toEqual({ kind: 'creature', key: 'model:hydrogen' });
    expect(clickTarget(office, away, office.seats.hydrogen)).toEqual({ kind: 'floor', tile: office.seats.hydrogen });
  });

  it('picks each object on any of its tiles', () => {
    expect(click(office.terminal)).toEqual({ kind: 'terminal' });
    expect(click(office.console)).toEqual({ kind: 'console' });
    expect(click(office.file)).toEqual({ kind: 'file' });
    for (const tile of office.cabinet) expect(click(tile)).toEqual({ kind: 'cabinet' });
    for (const tile of office.board) expect(click(tile)).toEqual({ kind: 'board' });
  });

  it('picks the update box only while it stands; otherwise its tile is floor', () => {
    expect(click(office.updateBox)).toEqual({ kind: 'floor', tile: office.updateBox });
    expect(clickTarget(office, withBox(createWorld(office)), office.updateBox)).toEqual({ kind: 'update_box' });
  });

  it('picks the floor, pantry floor and doors as the tile itself', () => {
    for (const tile of [t(3, 10), t(2, 2), office.doors[0]]) expect(click(tile)).toEqual({ kind: 'floor', tile });
  });

  it('picks nothing on a wall, the pantry counter, a desk with nobody behind it, the player, or off the map', () => {
    const emptyGuestDesk = t(office.guestSeats[0].x, office.guestSeats[0].y + 1);
    expect(tileAt(office, emptyGuestDesk)?.kind).toBe('desk');
    for (const tile of [t(0, 0), t(1, 1), emptyGuestDesk, office.spawn, t(-1, 3), t(20, 3), t(5, 14)]) expect(click(tile), JSON.stringify(tile)).toBeNull();
  });

  it('picks the tile a step is leaving as floor, so a click there mid-step walks back', () => {
    const moving = createWorld(office);
    moving.player.moving = true;
    expect(clickTarget(office, moving, office.spawn)).toEqual({ kind: 'floor', tile: office.spawn });
  });
});

describe('standTiles', () => {
  const world = createWorld(office);
  const stand = (target: ClickTarget, w: World = world) => standTiles(office, w, target);

  it('next to each object, where Enter works, in map order', () => {
    expect(stand({ kind: 'terminal' })).toEqual([t(12, 11), t(11, 12), t(13, 12)]);
    expect(stand({ kind: 'file' })).toEqual([t(14, 1), t(15, 2)]);
    expect(stand({ kind: 'cabinet' })).toEqual([t(18, 1), t(16, 2), t(17, 2)]);
    expect(stand({ kind: 'board' })).toEqual([t(8, 1), t(11, 1), t(9, 2), t(10, 2)]);
  });

  it('beside the update box, never on it, and none once it is gone', () => {
    expect(stand({ kind: 'update_box' }, withBox(createWorld(office)))).toEqual([t(7, 11), t(6, 12), t(8, 12)]);
    expect(stand({ kind: 'update_box' })).toBeNull();
  });

  it('next to a creature or across its desk, where its card shows; none once it left', () => {
    const neon = office.seats.neon;
    expect(stand({ kind: 'creature', key: 'model:neon' })).toEqual([t(neon.x, neon.y - 1), t(neon.x - 1, neon.y), t(neon.x + 1, neon.y), t(neon.x, neon.y + 2)]);
    expect(stand({ kind: 'creature', key: 'subagent:gone' })).toBeNull();
  });

  it('the floor tile itself', () => {
    expect(stand({ kind: 'floor', tile: t(3, 10) })).toEqual([t(3, 10)]);
  });
});

describe('planRoute', () => {
  const plan = (target: ClickTarget, world: World = createWorld(office)) => planRoute(office, world, target);
  /** Each step is next to the one before, on floor nothing blocks. */
  const expectWalkable = (from: Tile, path: Tile[], blocked: Tile[] = []) => {
    path.forEach((tile, i) => {
      expect(nextTo(tile, i === 0 ? from : path[i - 1])).toBe(true);
      expect(tileAt(office, tile)?.solid, JSON.stringify(tile)).toBe(false);
      expect(blocked.some((b) => same(b, tile)), JSON.stringify(tile)).toBe(false);
    });
  };

  it('walks to the clicked floor tile and keeps the facing', () => {
    const route = plan({ kind: 'floor', tile: t(3, 10) })!;
    expect(route).toMatchObject({ to: t(3, 10), facing: null });
    expect(route.path).toHaveLength(7);
    expectWalkable(office.spawn, route.path);
  });

  it('takes the nearest stand tile, the first in map order between equals, and faces the object', () => {
    // Above the terminal and left of it are both 3 steps from the spawn: the tile above comes first in map order.
    expect(plan({ kind: 'terminal' })).toMatchObject({ to: t(12, 11), facing: 'down' });
    expect(plan({ kind: 'terminal' })!.path).toHaveLength(3);
    expect(plan({ kind: 'file' })).toMatchObject({ to: t(14, 1), facing: 'right' });
    expect(plan({ kind: 'cabinet' })).toMatchObject({ to: t(16, 2), facing: 'up' });
    expect(plan({ kind: 'board' })).toMatchObject({ to: t(9, 2), facing: 'up' });
    expect(plan({ kind: 'update_box' }, withBox(createWorld(office)))).toMatchObject({ to: t(7, 11), facing: 'down' });
  });

  it('goes to the front of a seated creature desk, around the seated ones, and faces it across the desk', () => {
    const world = createWorld(office);
    const route = plan({ kind: 'creature', key: 'model:neon' }, world)!;
    expect(route).toMatchObject({ to: t(8, 6), facing: 'up' });
    expectWalkable(office.spawn, route.path, world.creatures.map((c) => c.tile));
  });

  it('follows a creature that moved, and faces it from beside', () => {
    const world = createWorld(office);
    creature(world, 'grok').tile = t(5, 10);
    Object.assign(creature(world, 'grok'), { visit: 'going' });
    expect(plan({ kind: 'creature', key: 'model:grok' }, world)).toMatchObject({ to: t(6, 10), facing: 'left' });
  });

  it('is empty when the player already stands there, and turns to the target', () => {
    const world = createWorld(office);
    world.player.tile = t(9, 4);
    expect(plan({ kind: 'creature', key: 'model:neon' }, world)).toEqual({ path: [], to: t(9, 4), facing: 'left' });
    world.player.tile = t(13, 12);
    expect(plan({ kind: 'terminal' }, world)).toEqual({ path: [], to: t(13, 12), facing: 'left' });
  });

  it('never walks over the standing update box', () => {
    const world = withBox(createWorld(office));
    world.player.tile = t(6, 12);
    const route = plan({ kind: 'floor', tile: t(8, 12) }, world)!;
    expect(route.path).toHaveLength(4);
    expectWalkable(t(6, 12), route.path, [office.updateBox]);
  });

  it('is null when the target is out of reach or gone', () => {
    // Boxed in at the right end of the seat row: the wall, Melo's seat, and two creatures above and below.
    const world = createWorld(office);
    world.player.tile = t(18, 4);
    creature(world, 'opus').tile = t(18, 3);
    creature(world, 'neon').tile = t(18, 5);
    expect(plan({ kind: 'floor', tile: t(3, 10) }, world)).toBeNull();
    expect(plan({ kind: 'creature', key: 'subagent:gone' })).toBeNull();
    expect(plan({ kind: 'update_box' })).toBeNull();
  });
});

describe('the doors while 「+N」 shows (12/9 第 3 點)', () => {
  /** A world with one live subagent waiting offstage: every guest seat and waiting tile is taken. */
  const crowded = () => {
    const world = createWorld(office);
    const [melo] = world.creatures.filter((c) => c.id === 'sonnet');
    world.offstage = [{ snapshot: { ...melo, instanceId: 'subagent:agent-9', subagent: { agentId: 'agent-9', agentType: null, actualModel: null } }, walksIn: true }];
    return world;
  };

  it('picks the doors only while some subagent is not drawn, and stands beside them, never on them', () => {
    for (const door of office.doors) {
      expect(clickTarget(office, crowded(), door)).toEqual({ kind: 'door' });
      expect(clickTarget(office, createWorld(office), door)).toEqual({ kind: 'floor', tile: door });
    }
    expect(standTiles(office, crowded(), { kind: 'door' })).toEqual(office.doors.map((d) => t(d.x, d.y - 1)));
    expect(standTiles(office, createWorld(office), { kind: 'door' })).toBeNull();
    expect(planRoute(office, crowded(), { kind: 'door' })).toMatchObject({ facing: 'down' });
  });
});
