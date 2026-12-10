/// <reference path="../../../../../src/renderer/global.d.ts" />
/** Journeys: the player walking by keys and clicks, quota colours, live activity, and the inspect card. */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_KEY, KEYED_DESCRIPTION_SHOWN } from '../../../../../fixtures/hook-payloads.ts';
import { STATE_CUE, popupLines, type Cue } from '../../../../../src/renderer/visuals.ts';
import { findAgyGroup, parseAgyUsage } from '../../../../../src/shared/formats.ts';
import { OFFICE_ROWS, parseOffice, tileAt } from '../../../../../src/shared/office.ts';
import { TIMEOUT_MS } from '../../../../../src/shared/state-machine.ts';
import type { AgentState, ModelId, OfficeStateDump, Tile } from '../../../../../src/shared/types.ts';
import { AGY_DESCRIPTION, GROK_DESCRIPTION, VERIFY_AGENT_ID, creatureIn, facingTo, nextTo } from '../actions.ts';
import { ROW, type Session, VISIT_MS, check, creatureOf, perform, readState, sameTile, show, stepsFor, until } from '../session.ts';

/** Walls, desks, creatures, one tap, a held key, and the focus guard, all from the keyboard. */
export async function playerMove(s: Session): Promise<void> {
  const office = parseOffice(OFFICE_ROWS);
  const kindAt = (t: Tile) => tileAt(office, t)?.kind;
  const { press, shot, tile, walkTo } = stepsFor(s);

  const start = (await perform(s, { kind: 'state', label: 'before' })).after;
  await shot('spawn');
  check(s, 'the player starts on the spawn tile, facing down, standing', show(start.player) === show({ tile: office.spawn, facing: 'down', moving: false, frame: 0, route: null }), start.player);
  check(s, 'five creatures sit on their seats', start.creatures.length === 5 && start.creatures.every((c) => sameTile(c.tile, office.seats[c.id])), start.creatures);

  const up = await press('ArrowUp');
  const oneUp = { x: start.player.tile.x, y: start.player.tile.y - 1 };
  check(s, 'a tap walks one tile, animates, then stands', sameTile(up.after.player.tile, oneUp) && up.after.player.facing === 'up' && up.record.walking.frames.length > 1 && up.after.player.frame === 0, up.record);

  let last = up;
  for (let i = 0; i < 25; i++) {
    const x = last.after.player.tile.x;
    last = await press('ArrowLeft');
    if (last.after.player.tile.x === x) break;
  }
  const atWall = last.after.player.tile;
  check(s, 'walking left stops at the wall', kindAt({ x: atWall.x - 1, y: atWall.y }) === 'wall' && last.after.player.facing === 'left' && last.record.walking.movingSamples === 0, last.record);
  await shot('wall');

  const desk = { x: office.seats.opus.x, y: office.seats.opus.y + 1 };
  await walkTo('ArrowRight', 'x', desk.x);
  await walkTo('ArrowUp', 'y', desk.y + 1);
  const bump = await press('ArrowUp');
  check(s, 'a desk blocks the way', kindAt(desk) === 'desk' && sameTile(bump.after.player.tile, { x: desk.x, y: desk.y + 1 }) && bump.record.walking.movingSamples === 0, bump.record);
  await shot('desk');

  const neon = start.creatures.find((c) => c.id === 'neon')!;
  await walkTo('ArrowRight', 'x', neon.tile.x + 1);
  await walkTo('ArrowUp', 'y', neon.tile.y);
  const blocked = await press('ArrowLeft');
  check(s, 'a creature blocks its seat, which is walkable when empty', kindAt(neon.tile) === 'seat' && sameTile(blocked.after.player.tile, { x: neon.tile.x + 1, y: neon.tile.y }) && blocked.after.player.facing === 'left' && blocked.record.walking.movingSamples === 0, blocked.record);
  await shot('creature');

  // One step only reaches walk frames 1 and 0; frame 2 shows only when steps chain while the key stays down.
  const held = await perform(s, { kind: 'hold', key: 'ArrowDown', ms: 1000 });
  const walked = held.after.player.tile.y - held.record.before.tile.y;
  check(s, 'holding a key keeps walking through the whole walk cycle, then stops on release', walked >= 3 && [1, 2].every((f) => held.record.walking.frames.includes(f)) && !held.after.player.moving && held.after.player.frame === 0, { walked, ...held.record });
  await shot('held');

  const t0 = await tile();
  for (const combo of ['Control+ArrowDown', 'Alt+ArrowDown']) await press(combo);
  check(s, 'Ctrl or Alt + arrow never walks', sameTile(await tile(), t0), await tile());

  await perform(s, { kind: 'focus', target: 'other' });
  const t1 = await tile();
  await press('ArrowUp');
  await press('ArrowLeft');
  check(s, 'arrow keys do nothing while another window has focus', sameTile(await tile(), t1), await tile());
  await perform(s, { kind: 'focus', target: 'office' });
  const back = await press('ArrowUp');
  check(s, 'the same key walks again once the office has focus', sameTile(back.after.player.tile, { x: t1.x, y: t1.y - 1 }), back.record);

  await perform(s, { kind: 'state', label: 'after' });
  await shot('after');
}

/**
 * Left-click walking (12/9 第 6 點): a click walks the player there tile by tile with the walk animation, then uses what it
 * clicked: the terminal opens the menu, the board and the file icon their windows, a creature shows its card (an idle
 * one 「閒置中」). An arrow mid-walk takes over, and a click with a window open does nothing.
 */
export async function clickWalk(s: Session): Promise<void> {
  const { click, press, emit, waitState, shot, tile } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const cardLines = () => s.page.locator('#inspect-popup div').allTextContents();
  const floor = { x: 3, y: 10 };
  /** Next to the creature on `seat` or across its desk, facing it: where its card shows. */
  const facesSeat = (p: OfficeStateDump['player'], seat: Tile) => (nextTo(p.tile, seat) || sameTile(p.tile, { x: seat.x, y: seat.y + 2 })) && p.facing === facingTo(p.tile, seat);

  const walk = await click(floor);
  check(s, 'a click on the floor walks there a tile at a time, through the whole walk cycle, then stands with no walk left', sameTile(walk.after.player.tile, floor) && walk.record.walking.movingSamples > 0 && [1, 2].every((f) => walk.record.walking.frames.includes(f)) && !walk.after.player.moving && walk.after.player.route === null, walk.record);
  await shot('floor');

  const menu = await click(office.terminal);
  check(s, 'a click on the terminal walks beside it, faces it, and opens the model switch menu', nextTo(menu.after.player.tile, office.terminal) && menu.after.player.facing === facingTo(menu.after.player.tile, office.terminal) && menu.after.modelMenu?.open === true && menu.record.walking.movingSamples > 0, { player: menu.after.player, menu: menu.after.modelMenu?.open });
  await waitState('modelMenu.selectedModel=claude:opus');
  await waitState('modelMenu.detect=done');
  const rescan = (await readState(s)).modelMenu;
  check(s, 'the click on the terminal opens the model step, which detects agy\'s models again (12/9 D7, 12/10 第 9 點)', rescan?.step === 'model' && rescan.detect === 'done', rescan);
  await shot('terminal-menu');
  const inside = await s.page.locator('#model-switch-menu').evaluate((box) => {
    const r = box.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + 8 };
  });
  await s.page.mouse.click(inside.x, inside.y);
  await s.page.waitForTimeout(300);
  const kept = await readState(s);
  check(s, 'a click inside the open menu does nothing: it stays open and the player stays put (12/10 第 8 點)', kept.modelMenu?.open === true && sameTile(kept.player.tile, menu.after.player.tile) && kept.player.route === null, { menu: kept.modelMenu?.open, player: kept.player });
  // Above the menu, which covers the floor below the desks, and a tile the player could walk to.
  const still = await click({ x: 6, y: 3 });
  check(s, 'a click outside the open menu only closes it: no walk (12/10 第 8 點)', still.after.modelMenu?.open === false && sameTile(still.after.player.tile, menu.after.player.tile) && still.after.player.route === null && still.record.walking.movingSamples === 0, { menu: still.after.modelMenu, record: still.record });

  const board = await click(office.board[0]);
  check(s, 'a click on the workflow board walks beside it first, then opens it', office.board.some((b) => nextTo(board.after.player.tile, b)) && board.after.workflowBoard !== null && board.record.walking.movingSamples > 0, { player: board.after.player, open: board.after.workflowBoard !== null });
  await shot('board');
  await press('Escape');
  await waitState('workflowBoard=null');

  const log = await click(office.file);
  check(s, 'a click on the file icon walks beside it first, then opens the AI 找我 log', nextTo(log.after.player.tile, office.file) && log.after.logView !== null && log.record.walking.movingSamples > 0, { player: log.after.player, log: log.after.logView });
  await press('Escape');
  await waitState('logView=null');

  const hydrogen = await click(office.seats.hydrogen);
  await waitState('popup.instanceId=model:hydrogen');
  let idleCard = await cardLines();
  for (let i = 0; i < 20 && idleCard[1] !== '閒置中'; i++) {
    await s.page.waitForTimeout(100);
    idleCard = await cardLines();
  }
  check(s, 'a click on idle Hydrogen walks up to it, faces it, and its card says 閒置中', facesSeat(hydrogen.after.player, office.seats.hydrogen) && hydrogen.record.walking.movingSamples > 0 && idleCard[1] === '閒置中', { player: hydrogen.after.player, idleCard });
  await shot('idle-card');

  await emit('activity', '--model', 'grok', '--state', 'working', '--task', '查社群反應');
  await waitState('creature:grok.state=working');
  const desk = { x: office.seats.grok.x, y: office.seats.grok.y + 1 };
  const grok = await click(desk);
  await waitState('popup.instanceId=model:grok');
  const busy = (await readState(s)).popup;
  check(s, "a click on busy Grok's desk walks up to Grok, and its card shows the work", facesSeat(grok.after.player, office.seats.grok) && grok.record.walking.movingSamples > 0 && busy?.state === 'working' && busy.task === '查社群反應', { player: grok.after.player, busy });
  await shot('busy-card');

  // An arrow mid-walk: the click walk ends at once, and the arrow walks on its own.
  const from = await tile();
  await s.page.mouse.click((floor.x + 0.5) * ROW, (floor.y + 0.5) * ROW);
  // Not `wait-state:`: every step waits for the player to stand, and this walk is longer than that wait.
  await s.page.waitForFunction(() => window.__pixelOffice.state().player.moving, undefined, { polling: 'raf', timeout: 5_000 });
  const taken = await press('ArrowDown');
  check(s, 'an arrow mid-walk ends the click walk short of its goal, and the player stands facing the arrow', taken.after.player.route === null && !sameTile(taken.after.player.tile, floor) && !sameTile(taken.after.player.tile, from) && taken.after.player.facing === 'down', taken.record);
  await shot('arrow-took-over');
}

export const GEMINI = ['neon', 'hydrogen'] as const;
export const HOUR_MS = 3_600_000;

/** Rewrites a data file whole, through a temp file and a rename, the way agy's cache or a statusline script lands. */
function rewriteData(s: Session, name: string, edit: (text: string) => string): void {
  const path = join(s.scratch.dataDir, name);
  writeFileSync(`${path}.verify.tmp`, edit(readFileSync(path, 'utf8')));
  renameSync(`${path}.verify.tmp`, path);
}

/** Quota colors and countdowns from emit.ts and the data files, read from the state and seen in screenshots. */
export async function quotaRed(s: Session): Promise<void> {
  const { emit, waitState, shot, snapshot, wait } = stepsFor(s);
  /** Waits until Neon and Hydrogen both show `field=value`, then returns them as one state read them. */
  const gemini = async (field: string, value: string) => {
    for (const id of GEMINI) await waitState(`creature:${id}.${field}=${value}`);
    const state = await readState(s);
    return GEMINI.map((id) => creatureOf(state, id));
  };

  await emit('quota', '--model', 'neon', '--remaining', '5');
  const yellow = await gemini('quotaColor', 'yellow');
  check(s, 'Neon at 5% turns Neon and Hydrogen yellow', yellow.every((c) => c.remainingPct === 5 && c.state === 'idle' && c.countdownSec === null), yellow);
  await shot('yellow');

  await emit('quota', '--model', 'neon', '--remaining', '0');
  const red = await gemini('quotaColor', 'red');
  check(s, 'at 0% both turn red and exhausted, with one countdown near an hour', red.every((c) => c.state === 'exhausted' && c.remainingPct === 0 && c.bubble === null && c.countdownSec! > 3500) && red[0].countdownSec === red[1].countdownSec, red);
  const first = creatureOf((await snapshot('countdown-1')).after, 'neon').countdownSec;
  await wait(2000);
  const second = creatureOf((await snapshot('countdown-2')).after, 'neon').countdownSec;
  check(s, 'the countdown runs down between two reads 2 s apart', first !== null && second !== null && second < first, { first, second });
  await shot('red');

  await emit('quota', '--model', 'neon', '--remaining', '50');
  const normal = await gemini('quotaColor', 'normal');
  check(s, 'at 50% both are back to normal, with no countdown', normal.every((c) => c.remainingPct === 50 && c.state === 'idle' && c.countdownSec === null), normal);
  await shot('normal');

  // agy writes 1970 for a window it never used. Read as data, this 5h bucket at 0% would turn both red.
  await emit('quota', '--model', 'neon', '--remaining', '0', '--resets-at', '1970-01-01T00:00:00Z');
  const never = await gemini('remainingPct', '60');
  check(s, 'a 1970 reset is no data: the 0% 5h bucket is skipped and the weekly 60% shows', never.every((c) => c.quotaColor === 'normal' && c.state === 'idle' && c.countdownSec === null), never);
  await shot('1970-no-data');

  await emit('quota', '--model', 'opus', '--used', '10');
  await waitState('creature:opus.quotaColor=normal');
  // Exhaust agy's Claude group, and move the Gemini 5h bucket to 25% so the office visibly read the new file.
  const inAnHour = new Date(Date.now() + HOUR_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
  rewriteData(s, 'agy-usage.json', (text) => {
    const usage = parseAgyUsage(text);
    for (const b of findAgyGroup(usage, 'Claude Opus 5.5')!.buckets) Object.assign(b, { remaining_fraction: 0, reset_time: inAnHour });
    Object.assign(findAgyGroup(usage, 'Gemini 4 Neon')!.buckets.find((b) => b.window === '5h')!, { remaining_fraction: 0.25, reset_time: inAnHour });
    return `${JSON.stringify(usage, null, 2)}\n`;
  });
  await waitState('creature:neon.remainingPct=25');
  const opus = creatureOf(await readState(s), 'opus');
  // The statusline's 7d window (55% used in the fixture) is tighter than the 5h 10%, so Opus shows 45%.
  check(s, "Opus reads only its statusline: agy's Claude group at 0% leaves it normal at 45%", opus.quotaColor === 'normal' && opus.remainingPct === 45 && opus.state === 'idle', opus);
  await shot('opus-ignores-agy-claude');

  await emit('quota', '--model', 'opus', '--used', '10', '--stale');
  await waitState('creature:opus.quotaColor=gray');
  const gray = creatureOf(await readState(s), 'opus');
  check(s, 'a stale statusline turns Opus gray, with no percentage and no countdown', gray.remainingPct === null && gray.countdownSec === null, gray);
  await shot('opus-gray');
}

/** The cue each shown state draws, as the M2 plan names them. */
const EXPECTED_CUE: Readonly<Record<AgentState, Cue>> = { idle: 'none', working: 'bounce', delegating: 'handoff', verifying: 'check', waiting_user: 'bubble', exhausted: 'countdown' };

/** Hook payloads and activity lines appended to events.jsonl while the window is open. */
export async function liveActivity(s: Session): Promise<void> {
  const { emit, emitHook, waitState, shot } = stepsFor(s);
  const opusIs = async (state: AgentState) => {
    await waitState(`creature:opus.state=${state}`);
    const opus = creatureOf(await readState(s), 'opus');
    const cue = STATE_CUE[opus.state];
    const drawn = (opus.bubble === '!') === (cue === 'bubble') && (opus.countdownSec !== null) === (cue === 'countdown');
    check(s, `Opus ${state} shows the ${EXPECTED_CUE[state]} cue`, cue === EXPECTED_CUE[state] && drawn, { ...opus, cue });
    await shot(`opus-${state}`);
  };

  await opusIs('idle');
  for (const state of ['working', 'delegating', 'verifying', 'waiting_user'] as const) {
    await emit('activity', '--model', 'opus', '--state', state, '--task', `verify ${state}`);
    await opusIs(state);
  }
  // Exhausted wins over the activity and hides the bubble; the activity is back once the quota is.
  await emit('quota', '--model', 'opus', '--used', '100');
  await opusIs('exhausted');
  await emit('quota', '--model', 'opus', '--used', '10');
  await waitState('creature:opus.state=waiting_user');
  await emit('activity', '--model', 'opus', '--state', 'idle', '--task', 'verify idle');
  await waitState('creature:opus.state=idle');

  await emitHook('permission-bash');
  await waitState('creature:opus.bubble=!');
  const asking = creatureOf(await readState(s), 'opus');
  check(s, 'a PermissionRequest hook payload puts the ! bubble over Opus', asking.state === 'waiting_user', asking);
  await shot('permission-bubble');

  await emitHook('agy-neon');
  await emitHook('grok-search');
  await waitState('creature:neon.state=working');
  await waitState('creature:grok.state=working');
  const busy = await readState(s);
  const [opus, neon, hydrogen, grok] = (['opus', 'neon', 'hydrogen', 'grok'] as const).map((id) => creatureOf(busy, id));
  check(
    s,
    'an agy -p payload makes Neon work and a grok -p payload makes Grok work on their plain descriptions, with Opus delegating',
    neon.task === AGY_DESCRIPTION && grok.task === GROK_DESCRIPTION && hydrogen.state === 'idle' && opus.state === 'delegating',
    { opus, neon, hydrogen, grok },
  );
  check(s, 'no creature shows a command: no agy -p, grok -p, or command preview anywhere in the state', !/agy -p|grok -p|commandPreview|\$ /.test(show(busy)), busy.creatures);
  await shot('neon-grok-working');

  // Every subagent is its own creature (M4 D6): it walks in at the door to a guest seat, and Melo stays Sonnet itself.
  const subagent = `subagent:${VERIFY_AGENT_ID}` as const;
  const guestSeats = parseOffice(OFFICE_ROWS).guestSeats;
  await emitHook('subagent-start');
  await waitState(`creature:${subagent}.subagent.agentId=${VERIFY_AGENT_ID}`);
  await emitHook('subagent-launched');
  await waitState(`creature:${subagent}.subagent.actualModel=claude-sonnet-5`);
  await waitState(`creature:${subagent}.visit=seated`);
  const started = await readState(s);
  const own = creatureIn(started, subagent)!;
  const melo = creatureOf(started, 'sonnet');
  check(
    s,
    'a subagent start brings in its own creature, working at a guest seat and named with the model it really runs; Melo stays Sonnet itself',
    own.state === 'working' && guestSeats.some((g) => sameTile(g, own.tile)) && show(own.subagent) === show({ agentId: VERIFY_AGENT_ID, agentType: 'Explore', actualModel: 'claude-sonnet-5' }) && melo.instanceId === 'model:sonnet' && melo.subagent === null,
    { own, melo },
  );
  await shot('subagent-working');
  await emitHook('subagent-stop');
  await waitState(`creature:${subagent}.state=idle`);
  const gone = await until(s, () => readState(s), (state) => creatureIn(state, subagent) === undefined, VISIT_MS + 15_000);
  check(s, 'the subagent stop sends its creature out of the office, and Melo stays at its desk', creatureIn(gone, subagent) === undefined && sameTile(creatureOf(gone, 'sonnet').tile, creatureOf(gone, 'sonnet').seat!), gone.creatures);

  // Backdated so Grok's work timeout ends 15 s from now, with no newer event to end it.
  const margin = 15_000;
  await emit('activity', '--model', 'grok', '--state', 'working', '--task', 'zombie-check', '--ts', new Date(Date.now() - TIMEOUT_MS.work.grok + margin).toISOString());
  await waitState('creature:grok.task=zombie-check');
  const idle = await waitState('creature:grok.state=idle', margin + 15_000);
  const waited = idle.record.result as { ms: number };
  // Idle only after most of the margin: the deadline ended the work, not an early event.
  check(s, `with no newer event, Grok's ${TIMEOUT_MS.work.grok / 1000} s work timeout returns it to idle`, creatureOf(idle.after, 'grok').task === null && waited.ms > margin - 5000, { grok: creatureOf(idle.after, 'grok'), waited });
  await shot('grok-timed-out');
}

/** The card the player opens by walking up to a busy creature, or by facing an idle one, read from the DOM and from state().popup at once. */
export async function inspectCard(s: Session): Promise<void> {
  const { emitHook, waitState, walkTo, shot, press } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  /** Across the desk from a creature. */
  const front = (id: ModelId): Tile => ({ x: office.seats[id].x, y: office.seats[id].y + 2 });
  const card = () =>
    s.page.evaluate(() => {
      const el = document.getElementById('inspect-popup')!;
      const { player, popup } = window.__pixelOffice.state();
      return { tile: player.tile, popup, hidden: el.hidden === true, lines: [...el.children].map((c) => c.textContent ?? '') };
    });

  await emitHook('agy-neon-key');
  await waitState('creature:neon.state=working');
  const working = await readState(s);
  check(s, 'Neon works on the call\'s description, its key masked, and the state holds no key or command', creatureOf(working, 'neon').task === KEYED_DESCRIPTION_SHOWN && !show(working).includes(FAKE_KEY) && !/agy -p|GEMINI_API_KEY/.test(show(working)), creatureOf(working, 'neon'));

  // Up the spawn's column to the row in front of the desks, then right: passing idle Hydrogen's desk opens nothing.
  const idle = front('hydrogen');
  await walkTo('ArrowUp', 'y', idle.y);
  await walkTo('ArrowRight', 'x', idle.x);
  await waitState('popup=null');
  const none = await card();
  check(s, 'in front of idle Hydrogen, not facing it, no card opens', sameTile(none.tile, idle) && none.popup === null && none.hidden, none);
  await shot('idle-no-card');
  // Turning to it (the desk stops the step) opens its card, which says it is idle (D6).
  await press('ArrowUp');
  await waitState('popup.instanceId=model:hydrogen');
  let faced = await card();
  for (let i = 0; i < 20 && faced.lines[1] !== '閒置中'; i++) {
    await s.page.waitForTimeout(100);
    faced = await card();
  }
  check(s, 'facing idle Hydrogen opens its card, which says 閒置中 and no task', sameTile(faced.tile, idle) && !faced.hidden && faced.popup?.state === 'idle' && faced.popup.task === null && faced.lines[1] === '閒置中', faced);
  await shot('idle-card');

  const neon = front('neon');
  await walkTo('ArrowLeft', 'x', neon.x);
  await waitState('popup.instanceId=model:neon');
  // The card follows state().popup on the frame that sets it; give the DOM a moment, then compare the two.
  let open = await card();
  for (let i = 0; i < 20 && (open.popup === null || show(open.lines) !== show(popupLines(open.popup, 'Prizu'))); i++) {
    await s.page.waitForTimeout(100);
    open = await card();
  }
  check(s, "in front of Neon's desk the card opens, line for line what state().popup says", sameTile(open.tile, neon) && !open.hidden && open.popup !== null && show(open.lines) === show(popupLines(open.popup, 'Prizu')), open);
  const text = open.lines.join('\n');
  check(
    s,
    'the card shows the plain description, key masked and markup as text, and no command, $ prompt, key or raw event name',
    open.lines[2] === KEYED_DESCRIPTION_SHOWN && !open.lines.some((l) => l.startsWith('$ ')) && !/agy|gemini|GEMINI_API_KEY|review the diff|PreToolUse|Bash/.test(text) && !show(open).includes(FAKE_KEY),
    open.lines,
  );
  await shot('neon-card');

  await walkTo('ArrowDown', 'y', neon.y + 2);
  await waitState('popup=null');
  const closed = await card();
  check(s, 'walking away closes the card', closed.popup === null && closed.hidden, closed);
  await shot('card-closed');
}
