/// <reference path="../../../../../src/renderer/global.d.ts" />
/** Journeys (M4): desk monitors, idle creatures, subagents at the doors, and a room per project. */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { agentInput, agentLaunched, postToolUse, preToolUse, stop, subagentStart, subagentStop } from '../../../../../fixtures/hook-payloads.ts';
import { MONITOR_SCREEN, ZZZ, popupLines } from '../../../../../src/renderer/visuals.ts';
import { OFFICE_ROWS, TILES, TILE_SIZE, parseOffice } from '../../../../../src/shared/office.ts';
import { TIMEOUT_MS } from '../../../../../src/shared/state-machine.ts';
import { MODEL_IDS, type Facing, type IdleMode, type ModelId, type MonitorColor, type Tile, type VisitState } from '../../../../../src/shared/types.ts';
import { creatureIn, nextTo, onePixelRgb, type CreatureSelector } from '../actions.ts';
import { IDLE_MS, IDLE_SEED, JOURNEY_ARGS, shellLine } from '../journey-args.ts';
import { ROW, SKILL, type Session, VISIT_MS, ZOOM, check, creatureOf, fold, readState, sameTile, show, sideEffects, stepsFor, until } from '../session.ts';
import { HOUR_MS } from './walk-and-look.ts';

/** The five desks with the heads above them, at 3x. */
const DESKS_CLOSEUP = { x: 180, y: 140, width: 720, height: 160 };
/** The pantry and its counter, top left, at 3x. */
const PANTRY_CLOSEUP = { x: 0, y: 0, width: 6 * ROW, height: 5 * ROW };
const hex = (rgb: number) => `#${rgb.toString(16).padStart(6, '0')}`;

/** The RGB on screen at a CSS pixel, from a one-pixel screenshot. */
const pixelAt = async (s: Session, at: { x: number; y: number }) => onePixelRgb(await s.page.screenshot({ clip: { ...at, width: 1, height: 1 }, scale: 'css' }));
/** The middle of the screen of the monitor on the desk below `seat` (M4 D2). */
const screenOf = (seat: Tile) => ({ x: (seat.x * TILE_SIZE + 7) * ZOOM + 1, y: ((seat.y + 1) * TILE_SIZE + 11) * ZOOM + 1 });

/** Waits for `who`'s monitor to be `color` in the dump, then reads that colour off the monitor on its desk. One check for both. */
async function glows(s: Session, who: CreatureSelector, color: MonitorColor, why: string): Promise<void> {
  await stepsFor(s).waitState(`creature:${who}.monitorColor=${color}`);
  const seat = creatureIn(await readState(s), who)!.seat!;
  // The canvas draws the snapshot on its next frame: give it a moment.
  const pixel = await until(s, () => pixelAt(s, screenOf(seat)), (p) => p === MONITOR_SCREEN[color], 3_000);
  check(s, `${why}: ${who}'s monitor is ${color}, in the dump and on the desk below ${seat.x},${seat.y}`, pixel === MONITOR_SCREEN[color], { seat, pixel: hex(pixel), want: hex(MONITOR_SCREEN[color]) });
}

/** Where one creature stood in one trace sample. */
interface Spot { visit: VisitState; idle: IdleMode; facing: Facing; tile: Tile }
interface TraceSample { player: Tile; creatures: Record<string, Spot> }

/**
 * Samples the player and every creature every 50 ms, page-side and read-only, for steps too short to catch by
 * polling the state: the door tile a subagent shows for one step, the first tile a visitor leaves from.
 */
const startTrace = (s: Session) =>
  s.page.evaluate(() => {
    const trace: TraceSample[] = [];
    (window as unknown as { __verifyTrace: TraceSample[] }).__verifyTrace = trace;
    window.setInterval(() => {
      const { player, creatures } = window.__pixelOffice.state();
      trace.push({ player: player.tile, creatures: Object.fromEntries(creatures.map((c) => [c.instanceId, { visit: c.visit, idle: c.idle, facing: c.facing, tile: c.tile }])) });
    }, 50);
  });
const readTrace = (s: Session) => s.page.evaluate(() => (window as unknown as { __verifyTrace: TraceSample[] }).__verifyTrace);

/** One creature's spots in the trace with repeats dropped; null while it is not in the dump. */
function pathOf(trace: TraceSample[], key: string): (Spot | null)[] {
  const out: (Spot | null)[] = [];
  for (const sample of trace) {
    const spot = sample.creatures[key] ?? null;
    if (out.length === 0 || show(out.at(-1)) !== show(spot)) out.push(spot);
  }
  return out;
}
const spotText = (p: Spot | null) => (p === null ? 'gone' : `${p.visit}${p.idle === 'none' ? '' : `/${p.idle}`}@${p.tile.x},${p.tile.y}:${p.facing}`);
/** Every sample in which a creature stood on the player's tile. */
const onThePlayer = (trace: TraceSample[]) => trace.flatMap((t) => Object.entries(t.creatures).filter(([, c]) => sameTile(c.tile, t.player)).map(([key, c]) => `${key}@${c.tile.x},${c.tile.y}`));

/** What the toast and sound guards saw over the whole run. */
export async function quiet(s: Session): Promise<void> {
  const seen = await sideEffects(s);
  check(s, 'isolated: no real toast, and every sound played at volume 0', seen.realToasts === 0 && seen.plays.every((p) => p.volume === 0), seen);
}

/** Hydrogen's five finished tasks, oldest first, for its card's 上次 and 更早 rows. */
const HYDROGEN_DONE = ['A：整理測試清單', 'B：補單元測試', 'C：修型別錯誤', 'D：更新 README', 'E：整理這次的 diff'];
const HYDROGEN_TASK = 'Piko：檢查測試結果';
/** A subagent on each guest seat, and the tool it runs. */
const GUEST_TOOLS: { agentId: string; tool: string; input: Record<string, unknown>; color: MonitorColor }[] = [
  { agentId: 'agent-desk-bash', tool: 'Bash', input: { command: 'git status', description: '看工作區狀態' }, color: 'orange' },
  { agentId: 'agent-desk-edit', tool: 'Edit', input: { file_path: 'src/office.ts', old_string: 'a', new_string: 'b' }, color: 'blue' },
  { agentId: 'agent-desk-read', tool: 'Read', input: { file_path: 'README.md' }, color: 'cyan' },
];

/** The monitor on every desk glows by what its creature does, in the dump and on screen; then a busy creature's card. */
export async function deskMonitor(s: Session): Promise<void> {
  const { emit, hook, waitState, walkTo, shot } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const monitors = async () => Object.fromEntries((await readState(s)).creatures.map((c) => [c.instanceId, c.monitorColor]));

  const start = await monitors();
  check(s, 'with everyone idle every monitor is off', show(start) === show(Object.fromEntries(MODEL_IDS.map((id) => [`model:${id}`, 'off']))), start);
  for (const id of MODEL_IDS) await glows(s, id, 'off', 'idle');
  await shot('all-off', DESKS_CLOSEUP);

  // Finished work for Hydrogen's card: each pair of activity lines ends one task.
  for (const task of HYDROGEN_DONE) {
    await emit('activity', '--model', 'hydrogen', '--state', 'working', '--task', task);
    await emit('activity', '--model', 'hydrogen', '--state', 'idle', '--task', task);
  }

  // Three subagents on the guest seats, each lighting its own guest desk by its own tool.
  for (const g of GUEST_TOOLS) await hook(`${g.agentId} SubagentStart`, subagentStart(g.agentId, 'Explore'));
  for (const [i, g] of GUEST_TOOLS.entries()) {
    await waitState(`creature:subagent:${g.agentId}.visit=seated`, 15_000);
    await waitState(`creature:subagent:${g.agentId}.tile=${show(office.guestSeats[i])}`);
  }
  for (const g of GUEST_TOOLS) {
    await hook(`${g.agentId} ${g.tool}`, preToolUse(g.tool, g.input, `toolu_desk_${g.tool}`, { agent_id: g.agentId, agent_type: 'Explore' }));
    await glows(s, `subagent:${g.agentId}`, g.color, `a subagent's ${g.tool}`);
  }

  await hook('opus mcp__demo__lookup', preToolUse('mcp__demo__lookup', { query: 'office' }, 'toolu_desk_mcp'));
  await waitState('creature:opus.state=working');
  await glows(s, 'opus', 'white', 'a tool in no group');
  // A test run is Bash, but verifying wins over the tool.
  await hook('opus Bash npx vitest run', preToolUse('Bash', { command: 'npx vitest run' }, 'toolu_desk_vitest'));
  await waitState('creature:opus.state=verifying');
  await glows(s, 'opus', 'green', 'verifying through Bash');
  await emit('activity', '--model', 'neon', '--state', 'verifying', '--task', '跑單元測試');
  await glows(s, 'neon', 'green', 'verifying');
  // An agy -p call: Opus delegates, and Hydrogen works on it with no tool of its own.
  await hook('opus Bash agy -p hydrogen', preToolUse('Bash', { command: 'agy -p "check the tests" --model gemini-4-hydrogen-high', description: HYDROGEN_TASK }, 'toolu_desk_agy'));
  await waitState('creature:opus.state=delegating');
  await glows(s, 'opus', 'purple', 'delegating through Bash, an agy -p call');
  await waitState('creature:hydrogen.state=working');
  await glows(s, 'hydrogen', 'white', 'the delegate, working with no tool');

  const all = await monitors();
  const want = { 'model:opus': 'purple', 'model:neon': 'green', 'model:hydrogen': 'white', 'model:grok': 'off', 'model:sonnet': 'off', ...Object.fromEntries(GUEST_TOOLS.map((g) => [`subagent:${g.agentId}`, g.color])) };
  check(s, 'all seven colours at once: purple, green, white, off and off on the five desks; orange, blue and cyan on the guest desks', show(all) === show(want), all);
  await shot('desks-glowing');
  await shot('desks-closeup', DESKS_CLOSEUP);

  // Hydrogen's card: across its desk, from a tile no guest seat touches.
  const front = { x: office.seats.hydrogen.x, y: office.seats.hydrogen.y + 2 };
  await walkTo('ArrowUp', 'y', front.y);
  await walkTo('ArrowRight', 'x', front.x);
  await waitState('popup.instanceId=model:hydrogen');
  const card = () =>
    s.page.evaluate(() => {
      const el = document.getElementById('inspect-popup')!;
      return { popup: window.__pixelOffice.state().popup, hidden: el.hidden, lines: [...el.children].map((c) => c.textContent ?? '') };
    });
  const open = await until(s, card, (c) => c.popup !== null && show(c.lines) === show(popupLines(c.popup, 'Piko')), 2_000);
  const earlier = open.lines.slice(open.lines.indexOf('更早') + 1);
  const done = HYDROGEN_DONE.toReversed();
  check(s, "Hydrogen's card is line for line what state().popup says", !open.hidden && open.popup !== null && show(open.lines) === show(popupLines(open.popup, 'Piko')), open);
  check(
    s,
    'the card shows the task, 專案：demo-office, 上次 for the newest result and four 更早 rows as HH:mm 完成 · task, newest first',
    open.lines[2] === HYDROGEN_TASK &&
      open.lines[3] === '專案：demo-office' &&
      open.popup?.project === 'demo-office' &&
      show(open.popup.history.map((h) => [h.outcome, h.summary])) === show(done.map((t) => ['done', t])) &&
      open.lines.includes(`上次 完成 · ${done[0]}`) &&
      earlier.length === 4 &&
      earlier.every((line, i) => new RegExp(`^\\d\\d:\\d\\d 完成 · ${done[i + 1]}$`).test(line)),
    open.lines,
  );
  await shot('hydrogen-card');

  await walkTo('ArrowDown', 'y', front.y + 2);
  await waitState('popup=null');
  await emit('activity', '--model', 'opus', '--state', 'idle', '--task', '休息');
  await glows(s, 'opus', 'off', 'idle again');
  await quiet(s);
}

/** Seed 6 rolls in seat order: the pantry, doze, the pantry, doze, the pantry. */
const SEED_6: Readonly<Record<ModelId, IdleMode>> = { opus: 'at_pantry', neon: 'dozing', hydrogen: 'at_pantry', grok: 'dozing', sonnet: 'at_pantry' };
const ZZZ_WHITE = 0xfffaf0;

/**
 * The `zzz` over the head of the creature at `seat`, read off the screen: the big z's top bar (white) and the plate
 * beside it (dark). It is drawn centered on the seat, its bottom row one pixel above the head.
 */
async function zzzOver(s: Session, seat: Tile): Promise<boolean> {
  const left = seat.x * TILE_SIZE + TILE_SIZE / 2 - ZZZ[0].length / 2;
  const top = seat.y * TILE_SIZE - ZZZ.length - 1;
  const at = (col: number, row: number) => pixelAt(s, { x: (left + col) * ZOOM + 1, y: (top + row) * ZOOM + 1 });
  return (await at(8, 1)) === ZZZ_WHITE && (await at(2, 1)) !== ZZZ_WHITE && (await at(2, 3)) === ZZZ_WHITE;
}

/** Idle creatures doze or take tea, only a seated one blocks the player, and work or a call brings them back. */
export async function idle(s: Session): Promise<void> {
  const { press, emit, waitState, shot, tile, wait, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const args = await s.page.evaluate(() => window.pixelApi.idleArgs);
  if (show(args) !== show([`--pixel-office-idle-ms=${IDLE_MS}`, `--pixel-office-idle-seed=${IDLE_SEED}`])) {
    throw new Error(`idle needs its threshold and seed: ${SKILL} app --journey idle --idle-ms ${IDLE_MS} --idle-seed ${IDLE_SEED} (the app got ${show(args)})`);
  }
  const isPantry = (t: Tile) => office.pantry.some((p) => sameTile(p, t));
  const zzzWhile = (seat: Tile, want: boolean) => until(s, () => zzzOver(s, seat), (z) => z === want, 3_000);
  await startTrace(s);

  for (const id of MODEL_IDS) await waitState(`creature:${id}.idle=${SEED_6[id]}`, 15_000);
  const settled = await readState(s);
  const inPantry = settled.creatures.filter((c) => c.idle === 'at_pantry');
  check(
    s,
    'seed 6: Opus, Hydrogen and Sonnet stand in the pantry, one per tile along the counter, facing up',
    show(inPantry.map((c) => c.id)) === show(['opus', 'hydrogen', 'sonnet']) && show(inPantry.map((c) => c.tile)) === show(office.pantry.slice(0, 3)) && inPantry.every((c) => c.visit === 'seated' && c.facing === 'up'),
    inPantry,
  );
  const empty = await Promise.all(inPantry.map(async (c) => ({ id: c.id, zzz: await zzzOver(s, office.seats[c.id]) })));
  check(s, 'no zzz over their empty seats', empty.every((e) => !e.zzz), empty);
  const dozers = settled.creatures.filter((c) => c.idle === 'dozing');
  const zzz = [];
  for (const c of dozers) zzz.push({ id: c.id, zzz: await zzzWhile(office.seats[c.id], true) });
  check(
    s,
    'Neon and Grok doze on their seats facing down, a zzz over each head on screen',
    show(dozers.map((c) => c.id)) === show(['neon', 'grok']) && dozers.every((c) => c.visit === 'seated' && c.facing === 'down' && sameTile(c.tile, office.seats[c.id])) && zzz.every((z) => z.zzz),
    { dozers, zzz },
  );
  await shot('dozing-zzz', DESKS_CLOSEUP);
  await shot('pantry-facing-counter', PANTRY_CLOSEUP);
  await shot('office-idle');

  await walkTo('ArrowUp', 'y', office.seats.neon.y);
  const blocked = await press('ArrowLeft');
  check(s, "dozing Neon's seat blocks the player", sameTile(blocked.after.player.tile, { x: office.seats.neon.x + 1, y: office.seats.neon.y }) && blocked.after.player.facing === 'left' && blocked.record.walking.movingSamples === 0, blocked.record);
  await walkTo('ArrowRight', 'x', office.seats.hydrogen.x);
  check(s, "the player walks onto Hydrogen's empty seat", sameTile(await tile(), office.seats.hydrogen), await tile());

  await emit('activity', '--model', 'neon', '--state', 'working', '--task', '醒來工作');
  await emit('activity', '--model', 'hydrogen', '--state', 'working', '--task', '回座工作');
  await waitState('creature:neon.idle=none');
  const woke = creatureOf(await readState(s), 'neon');
  const zzzLeft = await zzzWhile(office.seats.neon, false);
  check(s, 'new work wakes Neon at once: working on its seat facing down, the zzz gone', woke.state === 'working' && sameTile(woke.tile, office.seats.neon) && woke.facing === 'down' && !zzzLeft, woke);
  await waitState('creature:hydrogen.idle=returning');
  await wait(1_500);
  const held = await readState(s);
  const others = Object.fromEntries(held.creatures.map((c) => [c.id, c.idle]));
  check(
    s,
    'Hydrogen heads back but waits in the pantry while the player stands on its seat; Grok dozes on, Opus and Sonnet stay in the pantry',
    creatureOf(held, 'hydrogen').idle === 'returning' && isPantry(creatureOf(held, 'hydrogen').tile) && others.grok === 'dozing' && others.opus === 'at_pantry' && others.sonnet === 'at_pantry',
    { hydrogen: creatureOf(held, 'hydrogen'), idle: others },
  );

  await press('ArrowRight');
  const onTheWay = await until(s, async () => creatureOf(await readState(s), 'hydrogen'), (c) => c.idle === 'returning' && !isPantry(c.tile) && !sameTile(c.tile, office.seats.hydrogen));
  await shot('walking-back');
  await waitState('creature:hydrogen.idle=none', 10_000);
  const sat = creatureOf(await readState(s), 'hydrogen');
  const bump = await press('ArrowLeft');
  check(
    s,
    'once the player steps off, Hydrogen walks back from the pantry, sits facing down, and blocks its seat again',
    onTheWay.idle === 'returning' && !isPantry(onTheWay.tile) && sat.visit === 'seated' && sameTile(sat.tile, office.seats.hydrogen) && sat.facing === 'down' && bump.record.walking.movingSamples === 0,
    { onTheWay, sat, bump: bump.record },
  );

  // An 「AI 找我」 call to Opus in the pantry, with the player back on the spawn tile.
  await walkTo('ArrowDown', 'y', office.spawn.y);
  await walkTo('ArrowLeft', 'x', office.spawn.x);
  const from = creatureOf(await readState(s), 'opus');
  await emit('notify', '--model', 'opus', '--summary', '來找你');
  await waitState('creature:opus.visit=going');
  await until(s, async () => creatureOf(await readState(s), 'opus'), (c) => c.visit === 'going' && c.tile.y >= 5);
  await shot('pantry-to-player');
  await waitState('creature:opus.visit=talking', VISIT_MS);
  const talking = creatureOf(await readState(s), 'opus');
  check(s, 'Opus stands next to the player and says 找你！', nextTo(talking.tile, office.spawn) && talking.speech === '找你！', talking);
  await shot('opus-talking');
  // Once on its seat it may idle again 1.5 s later: poll for the moment it sits, not for the end state.
  const home = await until(s, async () => creatureOf(await readState(s), 'opus'), (c) => c.visit === 'seated' && sameTile(c.tile, office.seats.opus), VISIT_MS);
  check(s, 'after the talk Opus walks back to its own seat, not the pantry, and sits facing down', home.visit === 'seated' && home.idle === 'none' && sameTile(home.tile, office.seats.opus) && home.facing === 'down', home);
  const trace = await readTrace(s);
  const path = pathOf(trace, 'model:opus');
  const going = path.findIndex((p) => p?.visit === 'going');
  const talked = path.findIndex((p) => p?.visit === 'talking');
  const first = path[going];
  check(
    s,
    'the call walks Opus straight from the pantry tile it stood on, never by way of its seat',
    from.idle === 'at_pantry' && going > 0 && path[going - 1]?.idle === 'at_pantry' && sameTile(path[going - 1]!.tile, from.tile) && first !== null && nextTo(first.tile, from.tile) && first.idle === 'none' && talked > going && !path.slice(going, talked).some((p) => p !== null && sameTile(p.tile, office.seats.opus)),
    { samples: trace.length, path: path.map(spotText) },
  );
  check(s, 'no creature ever stood on the player', onThePlayer(trace).length === 0, onThePlayer(trace));
  await quiet(s);
}

/** Subagents walk in at a door to the guest seats, then a waiting tile; one done reports and leaves; one timed out just leaves. */
export async function subagents(s: Session): Promise<void> {
  const { hook, waitState, shot, wait } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const [G1, G2, G3] = office.guestSeats;
  const W = office.waitingTiles;
  const ids = ['agent-sub-1', 'agent-sub-2', 'agent-sub-3', 'agent-sub-4'];
  const key = (id: string) => `subagent:${id}` as const;
  const isDoor = (t: Tile) => office.doors.some((d) => sameTile(d, t));
  const atDoor = (p: Spot | null | undefined) => p != null && isDoor(p.tile);
  /** The trace once it has caught up with `last`, which the state already shows. */
  const traceTo = (id: string, last: (p: Spot | null) => boolean) => until(s, () => readTrace(s), (t) => last(pathOf(t, key(id)).at(-1) ?? null), 5_000);
  /**
   * A guest desk stays dark, in the dump and on screen, until its subagent sits there (M4 D2); read while it still
   * walks. Dark is the guest desk's own monitor drawn `off`, so a missing or covered monitor fails too.
   */
  const darkUntilSeated = async (id: string, seat: Tile, why: string) => {
    const off = MONITOR_SCREEN.off;
    const pixel = await until(s, () => pixelAt(s, screenOf(seat)), (rgb) => rgb === off, 3_000);
    const c = creatureIn(await readState(s), key(id));
    check(
      s,
      `${why}: the guest desk below ${seat.x},${seat.y} stays dark while its subagent walks to it`,
      c !== undefined && c.visit === 'returning' && !sameTile(c.tile, seat) && c.monitorColor === null && pixel === off,
      { subagent: c && { tile: c.tile, visit: c.visit, monitorColor: c.monitorColor }, pixel: hex(pixel), want: hex(off) },
    );
  };
  const player = (await readState(s)).player.tile;
  await startTrace(s);

  await hook(`${ids[0]} SubagentStart`, subagentStart(ids[0], 'Explore'));
  await until(s, async () => creatureIn(await readState(s), key(ids[0])), (c) => c !== undefined && c.visit === 'returning' && !isDoor(c.tile));
  await shot('walking-in');
  await darkUntilSeated(ids[0], G1, 'walking in from a door');
  await waitState(`creature:${key(ids[0])}.visit=seated`, 15_000);
  const first = pathOf(await traceTo(ids[0], (p) => p !== null && sameTile(p.tile, G1)), key(ids[0]));
  check(s, 'a subagent start brings its own creature in: first seen on a door tile, it walks to the first guest seat', first[0] === null && first[1]?.visit === 'returning' && atDoor(first[1]) && first.at(-1)?.visit === 'seated' && sameTile(first.at(-1)!.tile, G1), first.map(spotText));

  for (const id of ids.slice(1)) await hook(`${id} SubagentStart`, subagentStart(id, 'Explore'));
  const tools: [string, Record<string, unknown>][] = [
    ['Bash', { command: 'ls src' }],
    ['Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }],
    ['Read', { file_path: 'src/b.ts' }],
    ['Grep', { pattern: 'todo' }],
  ];
  for (const [i, [tool, input]] of tools.entries()) await hook(`${ids[i]} ${tool}`, preToolUse(tool, input, `toolu_sub_${i + 1}`, { agent_id: ids[i], agent_type: 'Explore' }));
  for (const id of ids.slice(1)) await waitState(`creature:${key(id)}.visit=seated`, 15_000);
  const full = await readState(s);
  const [one, two, three, four] = ids.map((id) => creatureIn(full, key(id))!);
  check(
    s,
    'three sit on the guest seats left to right, the fourth on the first waiting tile with no monitor; Melo stays model:sonnet at desk 5',
    sameTile(one.tile, G1) && sameTile(two.tile, G2) && sameTile(three.tile, G3) && sameTile(four.tile, W[0]) && sameTile(four.seat!, W[0]) && four.monitorColor === null &&
      show(full.creatures.map((c) => c.instanceId)) === show([...MODEL_IDS.map((id) => `model:${id}`), ...ids.map(key)]) && full.offstageSubagents === 0 &&
      creatureOf(full, 'sonnet').instanceId === 'model:sonnet' && creatureOf(full, 'sonnet').subagent === null && sameTile(creatureOf(full, 'sonnet').tile, office.seats.sonnet),
    full.creatures,
  );
  await glows(s, key(ids[0]), 'orange', 'Bash on the first guest seat');
  await glows(s, key(ids[1]), 'blue', 'Edit on the second guest seat');
  await glows(s, key(ids[2]), 'cyan', 'Read on the third guest seat');
  const arrivals = await readTrace(s);
  check(s, 'the other three came in at a door too', ids.slice(1).every((id) => atDoor(pathOf(arrivals, key(id))[1])), Object.fromEntries(ids.slice(1).map((id) => [id, pathOf(arrivals, key(id)).slice(0, 3).map(spotText)])));
  // The last step's tween ends just after the dump says seated.
  await wait(150);
  await shot('three-seated-one-waiting');

  const before = (await readState(s)).notifications;
  await hook(`${ids[1]} SubagentStop`, subagentStop(ids[1], 'Explore'));
  await waitState(`creature:${key(ids[1])}.seat=null`);
  await waitState(`creature:${key(ids[3])}.seat=${show(G2)}`);
  await darkUntilSeated(ids[3], G2, 'moving up from a waiting tile');
  check(s, 'the finished one gets up and frees its guest seat at once: the waiting one sets off for it', creatureIn(await readState(s), key(ids[1]))?.state === 'idle', creatureIn(await readState(s), key(ids[1])));
  await waitState(`creature:${key(ids[1])}.visit=talking`, VISIT_MS);
  const [report, bubbles] = [await readState(s), await s.page.evaluate(() => [...document.querySelectorAll('#speech-layer .speech:not([hidden])')].map((el) => el.textContent ?? ''))];
  const done = creatureIn(report, key(ids[1]))!;
  check(
    s,
    'it walks to the player and says 做完了！ itself, a Tier 2 call with no toast or sound',
    nextTo(done.tile, player) && done.speech === '做完了！' && show(bubbles) === show(['做完了！']) && show(report.notifications) === show({ ...before, tier2: before.tier2 + 1 }),
    { done, bubbles, notifications: report.notifications },
  );
  await shot('reporting');

  // The door step lasts about one step: catch it on the animation frame.
  const door = (await (
    await s.page.waitForFunction(
      (id) => {
        const c = window.__pixelOffice.state().creatures.find((x) => x.instanceId === id);
        return c !== undefined && c.tile.y === 13 ? c.tile : null;
      },
      key(ids[1]),
      { polling: 'raf', timeout: VISIT_MS },
    )
  ).jsonValue()) as Tile;
  await shot('leaving-at-the-door');
  const gone = await until(s, () => readState(s), (st) => creatureIn(st, key(ids[1])) === undefined, 5_000);
  const floor = TILES[OFFICE_ROWS[door.y][door.x]].color;
  const bare = await until(s, async () => Promise.all([3, 7, 11, 14].map((dy) => pixelAt(s, { x: (door.x * TILE_SIZE + 8) * ZOOM + 1, y: (door.y * TILE_SIZE + dy) * ZOOM + 1 }))), (px) => px.every((p) => p === floor), 3_000);
  const out = pathOf(await traceTo(ids[1], (p) => p === null), key(ids[1]));
  const talkedAt = out.findIndex((p) => p?.visit === 'talking');
  check(
    s,
    'then it walks out by a door and is gone from the dump and the screen; it never sat down again',
    isDoor(door) && creatureIn(gone, key(ids[1])) === undefined && bare.every((p) => p === floor) && out.at(-1) === null && atDoor(out.at(-2)) && talkedAt >= 0 && !out.slice(talkedAt).some((p) => p?.visit === 'seated'),
    { door, bare: bare.map(hex), path: out.map(spotText) },
  );
  await waitState(`creature:${key(ids[3])}.visit=seated`, 15_000);
  await waitState(`creature:${key(ids[3])}.tile=${show(G2)}`);
  await glows(s, key(ids[3]), 'cyan', 'the waiting one moved up to the freed guest seat, and its Grep');

  const tier2 = (await readState(s)).notifications.tier2;
  const late = 'agent-sub-timeout';
  // Backdated so its work timeout ends about 6 s from now, with no newer event to end it.
  await hook(`${late} SubagentStart`, subagentStart(late, 'Explore'), new Date(Date.now() - TIMEOUT_MS.work.sonnet + 6_000).toISOString());
  await waitState(`creature:${key(late)}.seat=${show(W[0])}`);
  await waitState(`creature:${key(late)}.visit=seated`, 15_000);
  await waitState(`creature:${key(late)}.seat=null`, 15_000);
  const left = await until(s, () => readState(s), (st) => creatureIn(st, key(late)) === undefined, VISIT_MS);
  const lateOut = pathOf(await traceTo(late, (p) => p === null), key(late));
  check(
    s,
    'one that ends by timeout, with no find-me push, walks straight out of the door without visiting the player',
    creatureIn(left, key(late)) === undefined && atDoor(lateOut.at(-2)) && !lateOut.some((p) => p !== null && ['going', 'talking', 'queued'].includes(p.visit)) && left.notifications.tier2 === tier2,
    { path: lateOut.map(spotText), tier2: left.notifications.tier2 },
  );

  const trace = await readTrace(s);
  const melo = trace.filter((t) => show(t.creatures['model:sonnet']) !== show({ visit: 'seated', idle: 'none', facing: 'down', tile: office.seats.sonnet }));
  check(s, 'through the whole run Melo sat at desk 5, and no creature stood on the player', melo.length === 0 && onThePlayer(trace).length === 0, { meloElsewhere: melo.slice(0, 3), onThePlayer: onThePlayer(trace) });
  await overflow(s, [ids[0], ids[2], ids[3]]);
  await quiet(s);
}

/** The models the overflow's subagents run, and the look each gets: one vendor, one animal (12/9 第 3 點). */
const OVERFLOW_MODELS: [string, string][] = [
  ['claude-fable-5-2', 'fable'],
  ['claude-haiku-5-5', 'haiku'],
  ['claude-opus-5-5', 'opus'],
  ['claude-sonnet-5', 'sonnet'],
  ['claude-fable-5-2', 'fable'],
  ['claude-haiku-5-5', 'haiku'],
  ['claude-sonnet-5', 'sonnet'],
];

/**
 * Seven more subagents join the three still running: each wears its model's look, the eight spots fill, and the two
 * left over show as 「+2」 at the doors. A click on a door walks beside it and opens the list of all ten; ↓ scrolls
 * the two never drawn into view; Esc closes it.
 */
async function overflow(s: Session, running: string[]): Promise<void> {
  const { hook, waitState, shot, click, press } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const spots = office.guestSeats.length + office.waitingTiles.length;
  const more = OVERFLOW_MODELS.map(([model, look], i) => ({ id: `agent-more-${i + 1}`, model, look }));
  for (const [i, m] of more.entries()) {
    await hook(`${m.id} SubagentStart`, subagentStart(m.id, 'Explore'));
    await hook(`${m.id} launched on ${m.model}`, postToolUse('Agent', agentInput('Explore'), `toolu_more_${i + 1}`, agentLaunched(m.id, m.model)));
  }
  await waitState('offstageSubagents=2', 15_000);
  const full = await until(s, () => readState(s), (st) => st.creatures.filter((c) => c.subagent !== null && c.visit === 'seated').length === spots, 20_000);
  const drawn = more.filter((m) => creatureIn(full, `subagent:${m.id}`) !== undefined);
  check(
    s,
    'ten subagents: eight drawn on the guest seats and waiting tiles, each new one in its model’s look, two offstage',
    full.offstageSubagents === 2 && drawn.length === more.length - 2 && drawn.every((m) => creatureIn(full, `subagent:${m.id}`)!.look === m.look) && running.every((id) => creatureIn(full, `subagent:${id}`)?.look === 'sonnet'),
    full.creatures.map((c) => ({ instanceId: c.instanceId, look: c.look, visit: c.visit })),
  );
  const plus = await s.page.locator('#subagent-overflow').evaluate((el) => ({ hidden: (el as HTMLElement).hidden, text: el.textContent }));
  check(s, '「+2」 shows at the doors', !plus.hidden && plus.text === '+2', plus);
  await shot('overflow-plus-two');

  const doorXs = office.doors.map((d) => d.x);
  const plusBox = (await s.page.locator('#subagent-overflow').boundingBox())!;
  const doorsMid = ((Math.min(...doorXs) + Math.max(...doorXs) + 1) / 2) * ROW;
  check(s, '「+2」 sits centred over the doors, on their top edge', Math.abs(plusBox.x + plusBox.width / 2 - doorsMid) <= 1 && plusBox.y >= office.doors[0].y * ROW && plusBox.y < (office.doors[0].y + 0.5) * ROW, { plusBox, doorsMid });

  await click(office.doors[0]);
  await waitState(`subagentList.count=${spots + 2}`);
  const at = (await readState(s)).player.tile;
  check(s, 'a click on a door walks the player beside it and opens the subagent list', office.doors.some((d) => d.x === at.x && d.y === at.y + 1), at);
  const overCanvas = () =>
    s.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#desk-labels .desk-label, #subagent-overflow')].filter((el) => !el.hidden).map((el) => el.id || el.dataset.desk));
  const coveredWhileOpen = await until(s, overCanvas, (shown) => shown.length === 0, 3_000);
  check(s, 'with the list open, no desk label and no 「+N」 shows through it', coveredWhileOpen.length === 0, coveredWhileOpen);
  await shot('subagent-list');
  for (let i = 0; i < spots + 2; i++) await press('ArrowDown');
  await waitState(`subagentList.selectedIndex=${spots + 1}`);
  const rows = await s.page.locator('#subagent-list').textContent();
  check(s, 'scrolled to the end, the list shows the two subagents the office could not draw', rows !== null && more.slice(-2).every((m) => rows.includes(m.model)), rows);
  await shot('subagent-list-scrolled');
  await press('Escape');
  await waitState('subagentList=null');
  const backAfterClose = await until(s, overCanvas, (shown) => shown.includes('subagent-overflow') && shown.includes('opus'), 3_000);
  check(s, 'the list closed, the desk labels and 「+2」 show again', backAfterClose.includes('subagent-overflow') && backAfterClose.includes('opus'), backAfterClose);
}

/** What each project's STATE.md says besides its 額度 block: it must never reach the screen or the dump. */
const FREE_TEXT = 'FREE-TEXT-MARKER-verify';

/**
 * Two projects, two rooms (12/10 第 11 點): a tab each, every room its own Koru, subagents and Grok, the number keys and
 * a click switching, a call from the other room on the banner and its tab, its creature walking over once the player
 * goes there, and no leak.
 */
export async function multiProject(s: Session): Promise<void> {
  const { press, hook, waitState, shot, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const [G1] = office.guestSeats;
  const [alpha, beta] = ['alpha', 'beta'].map((name) => join(s.scratch.dataDir, name));
  const argv = await s.app.evaluate(() => process.argv);
  const at = argv.indexOf('--project');
  if (at < 0 || fold(argv[at + 1]) !== fold(alpha)) throw new Error(`multi-project needs alpha bound: ${SKILL} app --journey multi-project ${shellLine(JOURNEY_ARGS['multi-project'])} (the app got ${show(argv.slice(1))})`);

  /** A STATE.md with a task and a phase in free text, then the 額度 block, landed whole like an editor's save. */
  const writeState = (dir: string, ...quota: string[]) => {
    mkdirSync(join(dir, '.ai'), { recursive: true });
    const file = join(dir, '.ai', 'STATE.md');
    writeFileSync(`${file}.verify.tmp`, `# STATE\n\n## 目前任務\n- ${FREE_TEXT} 任務\n- 階段：${FREE_TEXT}\n\n## 額度\n${quota.join('\n')}\n`);
    renameSync(`${file}.verify.tmp`, file);
  };
  const quotaLine = (model: string) => `- ${model} exhausted_at=${new Date().toISOString()} resets_at=${new Date(Date.now() + HOUR_MS).toISOString()}`;
  /** A hook payload from session `id`, working in `cwd`. */
  const from = (payload: object, id: string, cwd: string) => ({ ...payload, session_id: id, cwd });
  /** Each tab as `<number><name>[!][✕]`, the current one starred, then 「＋」. */
  const tabs = () => s.page.evaluate(() => [...document.querySelectorAll('#room-tabs > *')].map((el) => `${el.textContent}${el.classList.contains('current') ? '*' : ''}`).join(' '));
  const clickTab = (name: string) =>
    s.page.evaluate((n) => [...document.querySelectorAll<HTMLElement>('#room-tabs .tab')].find((el) => el.querySelector('.name')?.textContent === n)!.click(), name);
  const clearOfTabs = async (selector: string) => {
    const r = await s.page.evaluate((sel) => {
      const box = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
      };
      const tabsEl = document.getElementById('room-tabs')!;
      const other = document.querySelector(sel)!;
      return { tabs: [...tabsEl.children].map(box), other: box(other), drawnOver: Boolean(tabsEl.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) };
    }, selector);
    const overlap = r.tabs.some((t) => t.x < r.other.x + r.other.width && r.other.x < t.x + t.width && t.y < r.other.y + r.other.height && r.other.y < t.y + t.height);
    check(s, `the tabs cover none of ${selector}, which is drawn over them`, r.other.width > 0 && !overlap && r.drawnOver, r);
  };
  const noLeak = async (when: string) => {
    const dump = show(await readState(s));
    const text = await s.page.evaluate(() => document.body.innerText);
    const tmp = s.scratch.tmp;
    const found = [tmp, tmp.replaceAll('\\', '/'), JSON.stringify(tmp).slice(1, -1), basename(tmp), FREE_TEXT, '任務', '階段'].filter((n) => dump.includes(n) || text.includes(n));
    check(s, `${when}: neither the dump nor the page text holds a path of this run or a word of a STATE.md's free text`, found.length === 0, found);
  };

  writeState(alpha);
  writeState(beta, quotaLine('neon'));
  const alone = await until(s, tabs, (t) => t === '1alpha* ＋');
  const start = await readState(s);
  check(s, 'the project the office opened on is the only tab, pinned and current, and Grok is not out', alone === '1alpha* ＋' && start.currentRoom === 'alpha' && start.rooms.length === 1 && start.rooms[0].pinned && creatureOf(start, 'grok').quotaColor !== 'red', { tabs: alone, rooms: start.rooms });

  await hook('alpha SubagentStart', from(subagentStart('agent-alpha', 'Explore'), 's-alpha', alpha));
  await hook('beta SubagentStart', from(subagentStart('agent-beta', 'Explore'), 's-beta', beta));
  await hook('beta Edit', from(preToolUse('Edit', { file_path: 'src/b.ts', old_string: 'a', new_string: 'b' }, 'toolu_multi_1'), 's-beta', beta));
  const both = await until(s, tabs, (t) => t === '1alpha* 2beta ＋');
  await waitState('creature:subagent:agent-alpha.visit=seated', 15_000);
  const inAlpha = await readState(s);
  check(
    s,
    "a session in each project: beta gets its own tab, and alpha's room shows alpha's subagent on the first guest seat, none of beta's",
    both === '1alpha* 2beta ＋' && show(creatureIn(inAlpha, 'subagent:agent-alpha')?.tile) === show(G1) && creatureIn(inAlpha, 'subagent:agent-beta') === undefined && creatureOf(inAlpha, 'opus').state !== 'working',
    { tabs: both, rooms: inAlpha.rooms },
  );
  await shot('room-alpha');

  await press('2');
  await waitState('currentRoom=beta');
  await waitState('creature:subagent:agent-beta.visit=seated', 15_000);
  const inBeta = await readState(s);
  const title = await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
  check(
    s,
    "the 2 key shows beta's room: its own Koru at work, its own subagent on the first guest seat, the window titled after it",
    (await tabs()) === '1alpha 2beta* ＋' && creatureOf(inBeta, 'opus').state === 'working' && creatureOf(inBeta, 'opus').project === 'beta' && show(creatureIn(inBeta, 'subagent:agent-beta')?.tile) === show(G1) && creatureIn(inBeta, 'subagent:agent-alpha') === undefined && title === 'Pixel Office: beta',
    { title, creatures: inBeta.creatures.filter((c) => c.subagent !== null || c.id === 'opus').map((c) => [c.instanceId, c.state, c.project]) },
  );
  await shot('room-beta');

  const cardText = () => s.page.evaluate(() => document.getElementById('inspect-popup')!.textContent ?? '');
  await walkTo('ArrowUp', 'y', G1.y - 1);
  await walkTo('ArrowLeft', 'x', G1.x);
  await waitState('popup.instanceId=subagent:agent-beta');
  const betaCard = await until(s, cardText, (t) => t.includes('專案：beta'), 2_000);
  check(s, "beta's subagent's card shows 專案：beta", (await readState(s)).popup?.project === 'beta' && betaCard.includes('專案：beta') && !betaCard.includes('alpha'), betaCard);
  await clearOfTabs('#inspect-popup');
  await noLeak('with a card open');
  await shot('card-beta');

  writeState(beta, quotaLine('grok'));
  await waitState('creature:grok.quotaColor=red');
  await press('1');
  await waitState('currentRoom=alpha');
  const alphaGrok = await until(s, () => readState(s), (st) => creatureOf(st, 'grok').quotaColor !== 'red', 3_000);
  check(s, "Grok turns red in beta's room, whose own STATE.md says Grok is out, and stays normal in alpha's", creatureOf(alphaGrok, 'grok').quotaColor !== 'red', creatureOf(alphaGrok, 'grok').quotaColor);

  await hook('beta Stop', from(stop([], 's-beta'), 's-beta', beta));
  // The call waits STOP_GRACE_MS (3 s, 12/11) for the session to show it is still open, then the next tick hands it on.
  const banner = await until(s, () => s.page.evaluate(() => document.getElementById('find-me-banner')!.innerText), (t) => t.includes('beta：'), 10_000);
  const called = await readState(s);
  check(
    s,
    "beta's Koru finishes while the player is in alpha: the banner names beta and offers the switch, beta's tab shows 「!」, and nobody walks here",
    banner.includes('beta：Koru 找你') && banner.includes('→ 點這裡切過去') && (await tabs()).includes('2beta!') && creatureOf(called, 'opus').visit === 'seated',
    { banner, tabs: await tabs() },
  );
  await clearOfTabs('#find-me-banner');
  await shot('call-from-beta');
  await s.page.evaluate(() => document.getElementById('find-me-banner')!.click());
  await waitState('currentRoom=beta');
  const walking = await until(s, () => readState(s), (st) => creatureOf(st, 'opus').visit !== 'seated', 5_000);
  check(
    s,
    "a click on the banner goes to beta, beta's Koru walks over to the player, and beta's tab loses its 「!」",
    creatureOf(walking, 'opus').visit !== 'seated' && (await tabs()).includes('2beta') && !(await tabs()).includes('2beta!'),
    { visit: creatureOf(walking, 'opus').visit, tabs: await tabs() },
  );
  await shot('koru-walks-in-beta');

  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState('modelMenu.step=model');
  const menu = await until(s, () => s.page.evaluate(() => document.getElementById('model-switch-menu')!.textContent ?? ''), (t) => t.includes('專案 beta'), 2_000);
  check(s, 'the model menu names the room shown, beta', menu.includes('專案 beta') && !menu.includes('alpha'), menu);
  await clearOfTabs('#model-switch-menu');
  await shot('model-menu');
  await press('m');
  await waitState('modelMenu.open=false');
  await clickTab('alpha');
  await waitState('currentRoom=alpha');
  await noLeak('with the windows closed again');
  await quiet(s);
}
