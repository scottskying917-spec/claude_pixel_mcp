import { tileAt, type Office } from './office.ts';
import type { PopupDump, Tile } from './types.ts';
import { stepTile } from './motion.ts';
import { shownBubble, shownLook, waitOwner, type Creature, type World } from './world.ts';

const sameTile = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;

/**
 * How the player can reach `creature`: on the next tile, or across a desk in a straight line (a seated creature's
 * desk sits between it and the player standing in front). Null when neither.
 */
export function reach(office: Office, player: Tile, creature: Tile): { across: Tile | null } | null {
  const dx = creature.x - player.x;
  const dy = creature.y - player.y;
  const distance = Math.abs(dx) + Math.abs(dy);
  if (distance === 1) return { across: null };
  if (distance !== 2 || (dx !== 0 && dy !== 0)) return null;
  const middle = { x: player.x + dx / 2, y: player.y + dy / 2 };
  return tileAt(office, middle)?.kind === 'desk' ? { across: middle } : null;
}

/**
 * The creature whose card the player sees: a busy one the player stands by, or an idle one the player faces (D6: walking
 * past an idle one's desk opens nothing). A creature the player faces wins, then a next-door one over one across a
 * desk, then map order.
 */
export function findInspectedCreature(office: Office, world: World): Creature | null {
  const { tile, facing } = world.player;
  const faced = stepTile(tile, facing);
  let best: { creature: Creature; rank: number } | null = null;
  for (const creature of world.creatures) {
    const r = reach(office, tile, creature.tile);
    if (!r) continue;
    const facesIt = sameTile(faced, r.across ?? creature.tile);
    if (!facesIt && creature.activityState === 'idle') continue;
    const rank = (facesIt ? 0 : 2) + (r.across ? 1 : 0);
    if (!best || rank < best.rank) best = { creature, rank };
  }
  return best?.creature ?? null;
}

/**
 * Notes the waits the player stands by (12/10 第 3 點), open window or not. The player starts standing by a wait next
 * to a creature that waits on its seat with its 「!」 up (as `reach` has it, so across its desk too), and stands by it
 * while that same wait lasts and the player can still reach the seat: the creature getting up to walk over, or its
 * quota running out, changes nothing. A wait the player stood by on the last call and no longer does is seen, so its
 * 「!」 goes. A visitor talking next to a player away from its seat sees nothing. Then the current room forgets the seen
 * waits that ended, and those of creatures gone. Once a frame, before the creatures are drawn.
 */
export function noteSeenWaits(office: Office, world: World): void {
  const by = new Map<string, number>();
  for (const c of world.creatures) {
    if (c.activityState !== 'waiting_user' || c.startedAtEpochMs === null || c.seat === null || !reach(office, world.player.tile, c.seat)) continue;
    const owner = waitOwner(world, c);
    const stood = world.standingBy.get(owner) === c.startedAtEpochMs;
    if (stood || (c.visit === 'seated' && shownBubble(world, c) !== null)) by.set(owner, c.startedAtEpochMs);
  }
  for (const [owner, startedAt] of world.standingBy) if (by.get(owner) !== startedAt) world.seenWaits.set(owner, startedAt);
  world.standingBy = by;
  const room = `${world.room}|`;
  const waits = new Map(world.creatures.map((c) => [waitOwner(world, c), c.startedAtEpochMs]));
  for (const [owner, startedAt] of world.seenWaits) if (owner.startsWith(room) && waits.get(owner) !== startedAt) world.seenWaits.delete(owner);
}

/** The card for the creature the player stands by, or null when there is none. */
export function inspectPopup(office: Office, world: World, nowMs: number): PopupDump | null {
  const c = findInspectedCreature(office, world);
  if (!c) return null;
  return {
    instanceId: c.instanceId,
    id: c.id,
    look: shownLook(c),
    state: c.state,
    task: c.task,
    elapsedSec: c.startedAtEpochMs === null ? null : Math.max(0, Math.floor((nowMs - c.startedAtEpochMs) / 1000)),
    remainingPct: c.quota.remainingPct,
    subagent: c.subagent && { ...c.subagent },
    project: c.project,
    history: c.history.toReversed().map((entry) => ({ ...entry })),
  };
}

const nextTo = (a: Tile, b: Tile) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;

/** On one of the four tiles next to the terminal, where Enter or Space opens the model switch menu. */
export const isAdjacentToTerminal = (office: Office, player: Tile): boolean => nextTo(player, office.terminal);

/** On one of the four tiles next to the control panel, where Enter or Space opens the accounts window (第 4 點). */
export const isAdjacentToConsole = (office: Office, player: Tile): boolean => nextTo(player, office.console);

/** Next to the update box or on it (it may show up under the player), where Enter or Space starts the update. */
export const isByUpdateBox = (office: Office, player: Tile): boolean => Math.abs(player.x - office.updateBox.x) + Math.abs(player.y - office.updateBox.y) <= 1;

/** Next to the file icon, where Enter or Space opens the AI 找我 log. */
export const isAdjacentToFile = (office: Office, player: Tile): boolean => nextTo(player, office.file);

/** Next to a cabinet tile, where Enter or Space opens the file cabinet. The map keeps these apart from the file icon's. */
export const isAdjacentToCabinet = (office: Office, player: Tile): boolean => office.cabinet.some((tile) => nextTo(player, tile));

/** On a door or next to one, where Enter or Space opens the subagent list while 「+N」 shows (12/9 第 3 點). */
export const isByDoor = (office: Office, player: Tile): boolean => office.doors.some((door) => Math.abs(player.x - door.x) + Math.abs(player.y - door.y) <= 1);

/** Next to a tile of the workflow board (M8 D9), where Enter or Space opens it. */
export const isAdjacentToBoard = (office: Office, player: Tile): boolean => office.board.some((tile) => nextTo(player, tile));
