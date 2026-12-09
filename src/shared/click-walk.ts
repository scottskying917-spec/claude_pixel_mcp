/**
 * Left-click walking (12/9 第 6 點): what a click on the map picks, where the player stands to use it, and the path
 * there. Pure: the scene walks the path one tile at a time and plans again after each step, so a target that moves
 * (a visitor, an idle walker) is still caught.
 */
import { tileAt, OFFICE_HEIGHT, OFFICE_WIDTH, type Office } from './office.ts';
import { isAdjacentToBoard, isAdjacentToCabinet, isAdjacentToFile, isAdjacentToTerminal, isByUpdateBox, reach } from './proximity.ts';
import type { ClickTarget, Facing, ObjectKind, Tile } from './types.ts';
import { facingOf, findPathToAny } from './visits.ts';
import { playerBlockers, type World } from './world.ts';

const same = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const distance = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/**
 * Each object: the tiles it covers, and where the player stands to use it (the same tiles Enter works from). The update
 * box's own tile is left out: it blocks the way while it stands. The control panel (第 4 點) gets a row here.
 */
const OBJECTS: Readonly<Record<ObjectKind, { tiles: (office: Office) => readonly Tile[]; standsBy: (office: Office, tile: Tile) => boolean }>> = {
  terminal: { tiles: (o) => [o.terminal], standsBy: isAdjacentToTerminal },
  file: { tiles: (o) => [o.file], standsBy: isAdjacentToFile },
  cabinet: { tiles: (o) => o.cabinet, standsBy: isAdjacentToCabinet },
  board: { tiles: (o) => o.board, standsBy: isAdjacentToBoard },
  update_box: { tiles: (o) => [o.updateBox], standsBy: (o, t) => isByUpdateBox(o, t) && !same(t, o.updateBox) },
};
const OBJECT_KINDS = Object.keys(OBJECTS) as ObjectKind[];

const updateBoxStands = (world: World) => world.update.phase !== 'none';

/**
 * What a left click on `tile` picks, or null for nothing: a creature on it (a click on a desk picks the one sitting
 * behind it), then an object (the update box only while it stands), then the floor. The tile the player stands on, a
 * wall, the pantry counter and a desk with nobody behind it pick nothing. Mid-step the player has already left its tile
 * (`player.tile` turns to the next one only when the step lands), so that tile is floor to walk back to.
 */
export function clickTarget(office: Office, world: World, tile: Tile): ClickTarget | null {
  if (!world.player.moving && same(tile, world.player.tile)) return null;
  const def = tileAt(office, tile);
  if (!def) return null;
  const at = def.kind === 'desk' ? { x: tile.x, y: tile.y - 1 } : tile;
  const creature = world.creatures.find((c) => same(c.tile, at));
  if (creature) return { kind: 'creature', key: creature.key };
  const object = OBJECT_KINDS.find((kind) => (kind !== 'update_box' || updateBoxStands(world)) && OBJECTS[kind].tiles(office).some((t) => same(t, tile)));
  if (object) return { kind: object };
  return def.solid ? null : { kind: 'floor', tile: { ...tile } };
}

/** The tiles `target` covers, which the player turns to on arrival: none for the floor, null once it is gone. */
function coveredTiles(office: Office, world: World, target: ClickTarget): readonly Tile[] | null {
  if (target.kind === 'floor') return [];
  if (target.kind === 'creature') {
    const creature = world.creatures.find((c) => c.key === target.key);
    return creature ? [creature.tile] : null;
  }
  if (target.kind === 'update_box' && !updateBoxStands(world)) return null;
  return OBJECTS[target.kind].tiles(office);
}

/**
 * Where the player can stand to use `target`, in map order: next to an object, where Enter opens it; next to a
 * creature or across its desk, where its card shows; the clicked floor tile itself. Null once the target is gone (a
 * subagent that left, an update box that went away).
 */
export function standTiles(office: Office, world: World, target: ClickTarget): Tile[] | null {
  const covered = coveredTiles(office, world, target);
  if (!covered) return null;
  const standsBy = (t: Tile): boolean => {
    if (target.kind === 'floor') return same(t, target.tile);
    if (target.kind === 'creature') return reach(office, t, covered[0]) !== null;
    return OBJECTS[target.kind].standsBy(office, t);
  };
  const tiles: Tile[] = [];
  for (let y = 0; y < OFFICE_HEIGHT; y++) {
    for (let x = 0; x < OFFICE_WIDTH; x++) {
      const t = { x, y };
      if (tileAt(office, t)?.solid === false && standsBy(t)) tiles.push(t);
    }
  }
  return tiles;
}

/**
 * The way to `target` from where the player stands: the tiles to walk (none once there), the tile they end on, and
 * the way to face there (null for the floor: the player keeps its facing). The nearest stand tile wins, the first in
 * map order among equals, and the path avoids what blocks the player's own steps. Null when it cannot be reached.
 */
export function planRoute(office: Office, world: World, target: ClickTarget): { path: Tile[]; to: Tile; facing: Facing | null } | null {
  const goals = standTiles(office, world, target);
  if (!goals) return null;
  const from = world.player.tile;
  const path = findPathToAny(office, from, goals, playerBlockers(office, world));
  if (!path) return null;
  const to = path.at(-1) ?? from;
  const covered = coveredTiles(office, world, target)!;
  const nearest = covered.reduce<Tile | null>((best, t) => (best === null || distance(t, to) < distance(best, to) ? t : best), null);
  return { path, to: { ...to }, facing: nearest && facingOf(to, nearest) };
}
