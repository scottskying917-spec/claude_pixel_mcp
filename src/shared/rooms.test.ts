import { describe, expect, it } from 'vitest';
import { DEMO_HOME, preToolUse, sessionEnd, stop } from '../../fixtures/hook-payloads.ts';
import { hookPayloadToPixelEvent } from './model-detector.ts';
import { releaseHeldStops } from './state-machine.ts';
import { MAX_PINNED_ROOMS, PENDING_CALLS_KEPT, ROOM_COLORS, ROOM_GRACE_MS, addRoom, applyRoomEvent, buildRoomsSnapshot, createRooms, officeSeq, roomColor, switchRoom, takeCalls, tidyRooms, unpinRoom, type Rooms } from './rooms.ts';

const T0 = Date.parse('2026-12-10T01:00:00Z');
const SEC = 1_000;
const dirOf = (name: string) => `${DEMO_HOME}\\projects\\${name}`;
const at = (name: string) => ({ name, dir: dirOf(name) });

/** Every folder under DEMO_HOME is one, named as its last part; a folder's key ignores case, as on Windows. */
const OPTIONS = {
  prepare: () => undefined,
  folderName: (cwd: string) => (cwd.startsWith(DEMO_HOME) ? cwd.split('\\').at(-1)! : null),
  keyOf: (path: string) => path.toLowerCase(),
  parentName: (path: string) => path.split('\\').at(-2) ?? null,
};

/** Rooms whose machines are plain office machines; `opened` lists the names each was prepared for. */
function office(start: string | null, pinned: string[] = []) {
  const opened: (string | null)[] = [];
  const rooms = createRooms({ ...OPTIONS, start: start === null ? null : at(start), pinned: pinned.map(at), prepare: (_m, { name }) => opened.push(name) });
  return { rooms, opened };
}
/** `payload` from session `session` working in project `folder` (no folder: none named), at `offsetMs`. */
function feed(rooms: Rooms, offsetMs: number, folder: string | null, payload: Record<string, unknown>, session = `s-${folder}`) {
  const e = hookPayloadToPixelEvent({ ...payload, session_id: session, cwd: folder === null ? undefined : dirOf(folder) }, new Date(T0 + offsetMs), DEMO_HOME)!;
  const room = applyRoomEvent(rooms, e);
  // Each Stop's call as if its wait were over (STOP_GRACE_MS, tested in state-machine.test): these tests are about rooms.
  for (const r of rooms.list) releaseHeldStops(r.machine, Number.POSITIVE_INFINITY);
  return room;
}
const edit = (id: string) => preToolUse('Edit', { file_path: 'a.ts' }, id);
const tabs = (rooms: Rooms) => buildRoomsSnapshot(rooms, T0).rooms.map((r) => `${r.name}${r.current ? '*' : ''}${r.pinned ? '📌' : ''}`);
const idOf = (rooms: Rooms, name: string) => rooms.list.find((r) => r.name === name)!.id;

describe('createRooms', () => {
  it('opens the pinned rooms in their saved order, then the start, which is pinned and current', () => {
    const { rooms, opened } = office('beta', ['gamma', 'alpha']);
    expect(tabs(rooms)).toEqual(['gamma📌', 'alpha📌', 'beta*📌']);
    expect(opened).toEqual(['gamma', 'alpha', 'beta']);
    expect(rooms.current.dir).toBe(dirOf('beta'));
  });

  it('keeps one room for a start already pinned, in the folder the office was opened on', () => {
    const { rooms } = office('alpha', ['alpha', 'beta']);
    expect(tabs(rooms)).toEqual(['alpha*📌', 'beta📌']);
    // The same folder spelled another way is the same room (優化第 4 點), in the start's spelling.
    const same = createRooms({ ...OPTIONS, start: { name: 'ALPHA', dir: dirOf('ALPHA') }, pinned: [at('alpha'), at('beta')] });
    expect(tabs(same)).toEqual(['ALPHA*📌', 'beta📌']);
    expect(same.current.dir).toBe(dirOf('ALPHA'));
  });

  it('opens a room per folder, so two folders of one name are two rooms whose tabs tell the folder each is in (優化第 4 點)', () => {
    const rooms = createRooms({ ...OPTIONS, start: { name: 'alpha', dir: 'C:\\elsewhere\\alpha' }, pinned: [at('alpha')] });
    expect(tabs(rooms)).toEqual(['alpha（projects）📌', 'alpha（elsewhere）*📌']);
    expect(rooms.current.dir).toBe('C:\\elsewhere\\alpha');
    // Twins whose folders are in folders of one name too are told apart by their place.
    const twins = createRooms({ ...OPTIONS, start: null, pinned: [{ name: 'alpha', dir: 'C:\\a\\x\\alpha' }, { name: 'alpha', dir: 'D:\\b\\x\\alpha' }] });
    expect(tabs(twins)).toEqual(['alpha（1）*📌', 'alpha（2）📌']);
    // Once two of them share it, every twin shows its place: never a mix that could give two tabs one label.
    const three = (third: string) =>
      createRooms({ ...OPTIONS, start: null, pinned: [{ name: 'alpha', dir: 'C:\\x\\alpha' }, { name: 'alpha', dir: 'C:\\y\\alpha' }, { name: 'alpha', dir: third }] });
    expect(tabs(three('D:\\x\\alpha'))).toEqual(['alpha（1）*📌', 'alpha（2）📌', 'alpha（3）📌']);
    expect(tabs(three('C:\\1\\alpha'))).toEqual(['alpha（x）*📌', 'alpha（y）📌', 'alpha（1）📌']);
    expect(tabs(three('D:\\alpha'))).toEqual(['alpha（x）*📌', 'alpha（y）📌', 'alpha（D:）📌']);
  });

  it('with no start, opens on the first pinned room, else on a room with no name', () => {
    expect(tabs(office(null, ['alpha', 'beta']).rooms)).toEqual(['alpha*📌', 'beta📌']);
    expect(tabs(office(null).rooms)).toEqual(['null*']);
  });

  it(`keeps at most ${MAX_PINNED_ROOMS} pinned, leaving out the oldest saved one, never the start`, () => {
    const names = Array.from({ length: MAX_PINNED_ROOMS }, (_, i) => `p${i + 1}`);
    const { rooms, opened } = office('start', names);
    expect(tabs(rooms)).toEqual([...names.slice(1).map((n) => `${n}📌`), 'start*📌']);
    expect(opened).not.toContain('p1');
    expect(tabs(office('p1', names).rooms)).toEqual(['p1*📌', ...names.slice(1).map((n) => `${n}📌`)]);
  });
});

describe('applyRoomEvent', () => {
  it("puts each project's work in its own room, and one that names no project in the current room", () => {
    const { rooms } = office('alpha');
    expect(feed(rooms, 0, 'beta', edit('t1')).name).toBe('beta');
    expect(feed(rooms, SEC, null, edit('t2'), 's-none').name).toBe('alpha');
    expect(tabs(rooms)).toEqual(['alpha*📌', 'beta']);
    expect(rooms.list.find((r) => r.name === 'beta')!.machine.sessions.size).toBe(1);
    expect(rooms.current.machine.sessions.size).toBe(1);
  });

  it('sends work in another folder of the same name to a room of its own, which learns that folder (優化第 4 點)', () => {
    const { rooms } = office('alpha');
    const twin = feed(rooms, 0, 'other\\alpha', edit('t1'));
    expect(twin).not.toBe(rooms.current);
    expect(twin.dir).toBe(dirOf('other\\alpha'));
    expect(tabs(rooms)).toEqual(['alpha（projects）*📌', 'alpha（other）']);
    // The same folder in another case is the same room; the first folder's work stays in the first room.
    expect(feed(rooms, SEC, 'OTHER\\ALPHA', edit('t2'), 's-2')).toBe(twin);
    expect(feed(rooms, 2 * SEC, 'alpha', edit('t3'), 's-3')).toBe(rooms.current);
    expect(rooms.list).toHaveLength(2);
    // Once the twin closes, the name is plain again.
    feed(rooms, 3 * SEC, 'other\\alpha', sessionEnd(), 's-other\\alpha');
    feed(rooms, 3 * SEC, 'OTHER\\ALPHA', sessionEnd(), 's-2');
    tidyRooms(rooms, T0 + 3 * SEC + ROOM_GRACE_MS);
    expect(tabs(rooms)).toEqual(['alpha*📌']);
  });

  it('gives the room with no name to the first project whose work shows up, and opens rooms for the next', () => {
    const { rooms, opened } = office(null);
    feed(rooms, 0, 'alpha', edit('t1'));
    feed(rooms, SEC, 'beta', edit('t2'));
    expect(tabs(rooms)).toEqual(['alpha*', 'beta']);
    expect(opened).toEqual([null, 'beta']);
  });

  it("learns an unpinned room's folder from its newest event, and never moves a pinned one's", () => {
    const { rooms } = office('alpha');
    expect(feed(rooms, 0, 'beta', edit('t1')).dir).toBe(dirOf('beta'));
    // The pinned folder spelled another way is still its room (優化第 4 點), which keeps the folder it was pinned in.
    expect(feed(rooms, SEC, 'ALPHA', edit('t2'), 's-x')).toMatchObject({ name: 'alpha', dir: dirOf('alpha') });
  });

  it('keeps a session in the room its first event went to, whatever folder it works in later, subagents too', () => {
    const { rooms } = office('proj');
    const src = (payload: Record<string, unknown>) => applyRoomEvent(rooms, hookPayloadToPixelEvent({ ...payload, session_id: 's-proj', cwd: `${dirOf('proj')}\\src` }, new Date(T0 + SEC), DEMO_HOME)!);
    feed(rooms, 0, 'proj', edit('t1'), 's-proj');
    expect(src(edit('t2')).name).toBe('proj');
    expect(src(stop()).name).toBe('proj');
    expect(src({ ...edit('t3'), agent_id: 'a-1', agent_type: 'general-purpose' }).name).toBe('proj');
    expect(tabs(rooms)).toEqual(['proj*📌']);
  });

  it("routes a session by its project again once it has ended, and learns no folder that is not its room's name", () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'beta', edit('t1'), 's-1');
    expect(feed(rooms, SEC, 'beta', { ...edit('t2'), cwd: `${dirOf('beta')}\\src` }, 's-1').dir).toBe(dirOf('beta'));
    feed(rooms, 2 * SEC, 'beta', sessionEnd(), 's-1');
    expect(rooms.sessions.size).toBe(0);
    expect(feed(rooms, 3 * SEC, 'gamma', edit('t3'), 's-1').name).toBe('gamma');
  });

  it('forgets a session once its room has closed', () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'beta', edit('t1'), 's-1');
    rooms.list[1].machine.sessions.clear();
    rooms.list[1].machine.creatures.forEach((c) => (c.activity = null));
    tidyRooms(rooms, T0 + ROOM_GRACE_MS);
    expect(tabs(rooms)).toEqual(['alpha*📌']);
    expect(rooms.sessions.size).toBe(0);
    expect(feed(rooms, ROOM_GRACE_MS + SEC, 'gamma', edit('t2'), 's-1').name).toBe('gamma');
  });
});

describe('takeCalls', () => {
  it("hands on the current room's calls, and keeps another room's for the player's visit too, each naming its room", () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'alpha', stop());
    feed(rooms, SEC, 'beta', stop());
    const calls = takeCalls(rooms, true);
    expect(calls.map((c) => [c.reason, c.project, c.room])).toEqual([['opus_stop', 'alpha', idOf(rooms, 'alpha')], ['opus_stop', 'beta', idOf(rooms, 'beta')]]);
    expect(rooms.current.pending).toEqual([]);
    expect(rooms.list[1].pending.map((c) => c.project)).toEqual(['beta']);
    // The current room's tab never shows 「!」: the player is there.
    expect(buildRoomsSnapshot(rooms, T0).rooms.map((r) => [r.name, r.findMe, r.attention])).toEqual([['alpha', 0, false], ['beta', 1, true]]);
  });

  it('names a call from one of two folders of one name as its tab does (優化第 4 點)', () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'other\\alpha', stop());
    expect(takeCalls(rooms, true).map((c) => c.project)).toEqual(['alpha（other）']);
  });

  it('drops every call of the startup replay', () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'beta', stop());
    expect(takeCalls(rooms, false)).toEqual([]);
    expect(rooms.list[1].pending).toEqual([]);
  });

  it(`keeps a room's newest ${PENDING_CALLS_KEPT} calls`, () => {
    const { rooms } = office('alpha');
    for (let i = 0; i < PENDING_CALLS_KEPT + 5; i++) feed(rooms, i * SEC, 'beta', stop([], `s-${i}`), `s-${i}`);
    takeCalls(rooms, true);
    expect(rooms.list[1].pending).toHaveLength(PENDING_CALLS_KEPT);
  });
});

describe('switchRoom', () => {
  it('makes the room current and hands on the calls that waited there, once', () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'beta', stop());
    takeCalls(rooms, true);
    const seq = officeSeq(rooms);
    expect(switchRoom(rooms, idOf(rooms, 'beta'))!.map((c) => c.reason)).toEqual(['opus_stop']);
    expect(officeSeq(rooms)).toBeGreaterThan(seq);
    expect(tabs(rooms)).toEqual(['alpha📌', 'beta*']);
    expect(switchRoom(rooms, idOf(rooms, 'beta'))).toEqual([]);
    expect(switchRoom(rooms, 99)).toBeNull();
  });

  it("drops a waiting call once its creature has started new work: the player's reply in the terminal", () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'beta', stop());
    takeCalls(rooms, true);
    feed(rooms, SEC, 'beta', edit('t1'));
    expect(tidyRooms(rooms, T0 + SEC)).toBe(true);
    expect(switchRoom(rooms, idOf(rooms, 'beta'))).toEqual([]);
  });

  it("clears the tab's 「!」 once the player goes there, for good, until someone there waits on the player again", () => {
    const { rooms } = office('alpha');
    const marks = () => buildRoomsSnapshot(rooms, T0).rooms.map((r) => [r.name, r.attention]);
    feed(rooms, 0, 'beta', stop());
    takeCalls(rooms, true);
    expect(marks()).toEqual([['alpha', false], ['beta', true]]);
    switchRoom(rooms, idOf(rooms, 'beta'));
    expect(marks()).toEqual([['alpha', false], ['beta', false]]);
    // Koru still waits on the player's reply, but the player has seen it: leaving marks nothing.
    switchRoom(rooms, idOf(rooms, 'alpha'));
    tidyRooms(rooms, T0 + SEC);
    expect(marks()).toEqual([['alpha', false], ['beta', false]]);
    // The player answers in the terminal; Koru works and stops again: a new wait marks the tab again.
    feed(rooms, 2 * SEC, 'beta', edit('t1'));
    tidyRooms(rooms, T0 + 2 * SEC);
    feed(rooms, 3 * SEC, 'beta', stop());
    takeCalls(rooms, true);
    expect(marks()).toEqual([['alpha', false], ['beta', true]]);
  });

  it('marks a room the startup replay left someone waiting in, until the player has been there', () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'beta', stop());
    takeCalls(rooms, false);
    expect(buildRoomsSnapshot(rooms, T0).rooms.map((r) => [r.name, r.findMe, r.attention])).toEqual([['alpha', 0, false], ['beta', 0, true]]);
    switchRoom(rooms, idOf(rooms, 'beta'));
    switchRoom(rooms, idOf(rooms, 'alpha'));
    expect(buildRoomsSnapshot(rooms, T0).rooms.map((r) => [r.name, r.attention])).toEqual([['alpha', false], ['beta', false]]);
  });
});

describe('tidyRooms', () => {
  it(`closes a quiet room nobody pinned ${ROOM_GRACE_MS / 60_000} minutes after its last event, never the current or a pinned one`, () => {
    const { rooms } = office('alpha', ['gamma']);
    feed(rooms, 0, 'beta', edit('t1'));
    feed(rooms, SEC, 'beta', sessionEnd());
    const seq = officeSeq(rooms);
    expect(tidyRooms(rooms, T0 + SEC + ROOM_GRACE_MS - 1)).toBe(false);
    expect(tidyRooms(rooms, T0 + SEC + ROOM_GRACE_MS)).toBe(true);
    expect(tabs(rooms)).toEqual(['gamma📌', 'alpha*📌']);
    // The office's seq never goes down when a room closes.
    expect(officeSeq(rooms)).toBeGreaterThan(seq);
    expect(tidyRooms(rooms, T0 + 24 * 60 * 60_000)).toBe(false);
  });

  it('keeps a room while it has a session, or a call waiting', () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'beta', edit('t1'));
    feed(rooms, SEC, 'gamma', stop());
    feed(rooms, 2 * SEC, 'gamma', sessionEnd());
    takeCalls(rooms, true);
    tidyRooms(rooms, T0 + 20 * 60_000);
    expect(tabs(rooms)).toEqual(['alpha*📌', 'beta', 'gamma']);
  });
});

describe('addRoom and unpinRoom (「＋」 and 「✕」)', () => {
  it("adds a project's room pinned at the end; a folder already there is that room, pinned in the folder picked", () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'beta', edit('t1'));
    expect(addRoom(rooms, 'gamma', dirOf('gamma')).created).toBe(true);
    expect(tabs(rooms)).toEqual(['alpha*📌', 'beta', 'gamma📌']);
    expect(addRoom(rooms, 'BETA', dirOf('BETA'))).toMatchObject({ created: false, room: { name: 'beta', pinned: true, dir: dirOf('BETA') } });
    expect(addRoom(rooms, 'ALPHA', dirOf('ALPHA'))).toMatchObject({ created: false, room: { dir: dirOf('alpha') } });
    expect(tabs(rooms)).toEqual(['alpha*📌', 'beta📌', 'gamma📌']);
    // Another folder of a name already there is a room of its own (優化第 4 點).
    expect(addRoom(rooms, 'alpha', 'C:\\picked\\alpha')).toMatchObject({ created: true, room: { name: 'alpha', dir: 'C:\\picked\\alpha' } });
    expect(tabs(rooms)).toEqual(['alpha（projects）*📌', 'beta📌', 'gamma📌', 'alpha（picked）📌']);
  });

  it(`keeps at most ${MAX_PINNED_ROOMS} pinned, unpinning the oldest that is not current`, () => {
    const names = Array.from({ length: MAX_PINNED_ROOMS }, (_, i) => `p${i + 1}`);
    const { rooms } = office('p1', names.slice(1));
    addRoom(rooms, 'extra', dirOf('extra'));
    expect(rooms.list.filter((r) => r.pinned)).toHaveLength(MAX_PINNED_ROOMS);
    expect(rooms.list.find((r) => r.name === 'p2')!.pinned).toBe(false);
    expect(rooms.current.name).toBe('p1');
  });

  it(`pinning a room that showed up by its work keeps it pinned past ${MAX_PINNED_ROOMS}, unpinning the oldest other`, () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'busy', edit('t1'));
    for (let i = 1; i < MAX_PINNED_ROOMS; i++) addRoom(rooms, `p${i}`, dirOf(`p${i}`));
    switchRoom(rooms, idOf(rooms, 'alpha'));
    addRoom(rooms, 'busy', dirOf('busy'));
    expect(rooms.list.filter((r) => r.pinned).map((r) => r.name)).toEqual(['alpha', 'busy', ...Array.from({ length: MAX_PINNED_ROOMS - 2 }, (_, i) => `p${i + 2}`)]);
  });

  it('unpins a pinned room that is not current and has no session, closing it at once when quiet', () => {
    const { rooms } = office('alpha', ['beta', 'gamma']);
    feed(rooms, 0, 'gamma', edit('t1'));
    expect(unpinRoom(rooms, idOf(rooms, 'alpha'))).toBe(false);
    expect(unpinRoom(rooms, idOf(rooms, 'gamma'))).toBe(false);
    expect(unpinRoom(rooms, idOf(rooms, 'beta'))).toBe(true);
    expect(tabs(rooms)).toEqual(['gamma📌', 'alpha*📌']);
    expect(unpinRoom(rooms, 99)).toBe(false);
  });

  it('leaves a room with a call waiting open once unpinned, until the player has been there', () => {
    const { rooms } = office('alpha', ['beta']);
    feed(rooms, 0, 'beta', stop());
    feed(rooms, SEC, 'beta', sessionEnd());
    takeCalls(rooms, true);
    expect(unpinRoom(rooms, idOf(rooms, 'beta'))).toBe(true);
    tidyRooms(rooms, T0 + 20 * 60_000);
    expect(tabs(rooms)).toEqual(['beta', 'alpha*📌']);
    switchRoom(rooms, idOf(rooms, 'beta'));
    switchRoom(rooms, idOf(rooms, 'alpha'));
    tidyRooms(rooms, T0 + 20 * 60_000);
    expect(tabs(rooms)).toEqual(['alpha*📌']);
  });
});

describe('buildRoomsSnapshot', () => {
  it("shows the current room's creatures, and every room's tab by name only", () => {
    const { rooms } = office('alpha');
    feed(rooms, 0, 'beta', edit('t1'));
    const shown = buildRoomsSnapshot(rooms, T0 + SEC);
    expect(shown.creatures.every((c) => c.project !== 'beta')).toBe(true);
    expect(shown.rooms[1]).toEqual({ id: idOf(rooms, 'beta'), name: 'beta', color: rooms.list[1].color, current: false, pinned: false, sessions: 1, busy: 1, findMe: 0, attention: false });
    expect(ROOM_COLORS).toContain(shown.rooms[1].color);
    expect(JSON.stringify(shown)).not.toContain('projects\\\\');
  });
});

describe('room colours (12/10 分頁顏色)', () => {
  it('gives a folder the same colour every time, one of the palette, whatever case its path is spelled in', () => {
    expect(ROOM_COLORS).toHaveLength(10);
    expect(new Set(ROOM_COLORS).size).toBe(10);
    expect(ROOM_COLORS.every((c) => /^#[0-9a-f]{6}$/.test(c))).toBe(true);
    const key = 'c:\\work\\alpha';
    expect(roomColor(key)).toBe(roomColor(key));
    expect(ROOM_COLORS).toContain(roomColor(key));
    // Spread over the palette, not piled on a few.
    expect(new Set(Array.from({ length: 200 }, (_, i) => roomColor(`c:\\work\\p${i}`))).size).toBe(10);
    const once = createRooms({ ...OPTIONS, start: at('alpha'), pinned: [] });
    const again = createRooms({ ...OPTIONS, start: { name: 'ALPHA', dir: dirOf('ALPHA') }, pinned: [] });
    expect(again.current.color).toBe(once.current.color);
    expect(once.current.color).toBe(roomColor(once.current.key!));
  });

  it("never gives two rooms one colour while the palette lasts, the same ones from run to run, and frees a closed room's", () => {
    const names = Array.from({ length: 10 }, (_, i) => `p${i}`);
    const open = () => {
      const { rooms } = office(names[0], names.slice(1, MAX_PINNED_ROOMS));
      names.slice(MAX_PINNED_ROOMS).forEach((name, i) => feed(rooms, i, name, edit(`t${i}`)));
      return rooms;
    };
    const rooms = open();
    const colors = rooms.list.map((r) => r.color);
    expect(colors).toHaveLength(10);
    expect(new Set(colors).size).toBe(10);
    expect(open().list.map((r) => r.color)).toEqual(colors);
    // A quiet pinned room closes once unpinned: the one room added next, with every other colour taken, gets its colour.
    const closed = rooms.list[1];
    expect(unpinRoom(rooms, closed.id)).toBe(true);
    expect(rooms.list).not.toContain(closed);
    expect(addRoom(rooms, 'p10', dirOf('p10')).room.color).toBe(closed.color);
  });

  it('colours a room once it has a project: the room with no project has none until one shows up', () => {
    const { rooms } = office(null);
    expect(rooms.current.color).toBeNull();
    expect(buildRoomsSnapshot(rooms, T0).rooms[0].color).toBeNull();
    feed(rooms, 0, 'alpha', edit('t1'));
    expect(rooms.current.color).toBe(roomColor(rooms.current.key!));
  });

  it('a room added with 「＋」 takes a colour no other room has', () => {
    const { rooms } = office('alpha');
    const { room } = addRoom(rooms, 'beta', dirOf('beta'));
    expect(room.color).not.toBe(rooms.list[0].color);
    expect(ROOM_COLORS).toContain(room.color);
  });
});
