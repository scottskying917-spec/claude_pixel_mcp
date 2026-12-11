import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveDataPaths, type DataPaths } from '../../shared/data-paths.ts';
import type { PixelEvent } from '../../shared/formats.ts';
import type { ControllerId, ModelId, OfficeSnapshot, RoomCall } from '../../shared/types.ts';
import { STOP_GRACE_MS } from '../../shared/state-machine.ts';
import { startOfficeStore, type OfficeStore, type OfficeStoreOptions } from './office-store.ts';

const FIXTURES = resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'demo-data');
const MINUTE = 60_000;

let dir: string;
let data: string;
let store: OfficeStore | undefined;
let pushed: OfficeSnapshot[];
let calls: RoomCall[];
let agyCalls: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-store-'));
  data = join(dir, 'data');
  mkdirSync(data);
  pushed = [];
  calls = [];
  agyCalls = 0;
});
afterEach(() => {
  store?.close();
  store = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const isolated = (): DataPaths => resolveDataPaths({ dataDir: data, homeDir: join(dir, 'home'), userDataDir: join(dir, 'user-data') });

/** Fast timings; an agy runner that only counts and answers with the fixture. */
function start(paths = isolated(), options: Partial<OfficeStoreOptions> = {}): OfficeStore {
  store = startOfficeStore({
    paths,
    homeDir: join(dir, 'home'),
    onSnapshot: (s) => pushed.push(s),
    onCalls: (raised) => calls.push(...raised),
    runAgy: async () => {
      agyCalls++;
      return readFileSync(join(FIXTURES, 'agy-usage.json'), 'utf8');
    },
    tickMs: 50,
    minPushMs: 10,
    agyPollMs: 20,
    outputQuietMs: 100,
    watch: { debounceMs: 20, pollMs: 50 },
    ...options,
  });
  return store;
}

/** Every room's saved controller is `controller`, as `controller.json` would give it. */
const savedAs = (controller: ControllerId): Partial<OfficeStoreOptions> => ({ controllerOf: () => ({ controller, claude: null }) });

const iso = (ms: number) => new Date(ms).toISOString();
/** A Stop's call comes once its wait is over (STOP_GRACE_MS, 12/11) and the next tick has run. */
const CALLED = { timeout: STOP_GRACE_MS + 2_000 };
// Those waits are real time, so a test here that waits for a call takes over 3 s: the 5 s default leaves too little.
vi.setConfig({ testTimeout: 30_000 });
const event = (fields: Partial<PixelEvent> & Pick<PixelEvent, 'event'>): string =>
  `${JSON.stringify({ v: 2, ts: iso(Date.now()), source: 'emit', ...fields })}\n`;
const activity = (model: ModelId, state: string, atMs: number) => event({ event: 'Activity', detected_model: model, state: state as PixelEvent['state'], summary: `${model} task`, ts: iso(atMs) });
const creature = (s: OfficeSnapshot, id: ModelId) => s.creatures.find((c) => c.instanceId === `model:${id}`)!;
const latest = () => store!.snapshot();

const statusline = (usedPct: number, updatedMs = Date.now()) =>
  JSON.stringify({ updated_at: iso(updatedMs), rate_limits: { five_hour: { used_percentage: usedPct, resets_at: Math.floor((Date.now() + 60 * MINUTE) / 1000) } } });

describe('initial load', () => {
  it('replays events.jsonl, then ends work whose timeout passed while the office was closed', async () => {
    writeFileSync(join(data, 'events.jsonl'), activity('neon', 'working', Date.now() - 20 * MINUTE) + activity('grok', 'working', Date.now() - MINUTE));
    const first = await start().initialLoad();
    expect(creature(first, 'neon').state).toBe('idle');
    expect(creature(first, 'neon').history).toEqual([expect.objectContaining({ outcome: 'timed_out', summary: 'neon task' })]);
    expect(creature(first, 'grok').state).toBe('working');
  });

  it("reopened under Claude Code, Koru is not left on an agy controller's wait; reopened under agy, it still waits", async () => {
    const agy = { model: 'gemini-4-neon-low', from_claude: false, controller: true, outcome: null };
    const ago = Date.now() - MINUTE;
    writeFileSync(
      join(data, 'events.jsonl'),
      event({ event: 'PreInvocation', session_id: 'agy-c1', summary: '思考中', ts: iso(ago), antigravity: agy }) +
        event({ event: 'Stop', session_id: 'agy-c1', summary: '回合結束', ts: iso(ago + 1000), antigravity: { ...agy, outcome: 'done' } }),
    );
    expect(creature(await start().initialLoad(), 'opus').state).toBe('idle');
    store!.close();
    expect(creature(await start(isolated(), savedAs('agy:gemini-4-neon-high')).initialLoad(), 'opus').state).toBe('waiting_user');
  });

  it('sets quotas from every source at startup, so seq is above 0', async () => {
    writeFileSync(join(data, 'statusline-state.json'), statusline(40));
    // Written, not copied: a copy keeps the fixture's old mtime, which reads as stale.
    writeFileSync(join(data, 'agy-usage.json'), readFileSync(join(FIXTURES, 'agy-usage.json')));
    writeFileSync(join(data, 'STATE.md'), `## 額度\n- grok exhausted_at=${iso(Date.now())} resets_at=${iso(Date.now() + 30 * MINUTE)}\n`);
    const first = await start().initialLoad();
    expect(first.seq).toBeGreaterThan(0);
    expect(creature(first, 'opus').quota).toMatchObject({ status: 'ok', remainingPct: 60 });
    expect(creature(first, 'neon').quota).toMatchObject({ status: 'low', remainingPct: 8 });
    expect(creature(first, 'hydrogen').quota).toEqual(creature(first, 'neon').quota);
    expect(creature(first, 'grok')).toMatchObject({ state: 'exhausted', quota: { status: 'exhausted' } });
    expect(creature(first, 'grok').countdownSec).toBeGreaterThan(29 * 60);
  });

  it('an empty data dir still loads, every quota unknown, seq above 0', async () => {
    const first = await start().initialLoad();
    expect(first.seq).toBeGreaterThan(0);
    for (const c of first.creatures) expect(c.quota.status).toBe('unknown');
  });
});

describe('STATE.md quota block', () => {
  const grokAfter = async (text: string | null) => {
    if (text !== null) writeFileSync(join(data, 'STATE.md'), text);
    return creature(await start().initialLoad(), 'grok').quota.status;
  };

  it('a missing file is unknown', async () => expect(await grokAfter(null)).toBe('unknown'));
  it('an unparsable quota line is unknown', async () => expect(await grokAfter('## 額度\n- grok exhausted_at=soon resets_at=later\n')).toBe('unknown'));
  it('a block with no grok line is unmeasured', async () => expect(await grokAfter('# STATE\n\n## 額度\n')).toBe('unmeasured'));
  it('a reset already past is unmeasured', async () =>
    expect(await grokAfter(`## 額度\n- grok exhausted_at=${iso(Date.now() - 2 * MINUTE)} resets_at=${iso(Date.now() - MINUTE)}\n`)).toBe('unmeasured'));
});

describe('rooms (12/10 第 11 點)', () => {
  /** A project folder in the data dir with `quota` in its own `.ai/STATE.md`, among free text that must never show. */
  const projectDir = (name: string, quota: string, root = data) => {
    const cwd = join(root, name);
    mkdirSync(join(cwd, '.ai'), { recursive: true });
    writeFileSync(join(cwd, '.ai', 'STATE.md'), `# STATE\n\n## 目前任務\n- FREE-TEXT-MARKER\n\n## 額度\n${quota}\n`);
    return cwd;
  };
  const grokOut = `- grok exhausted_at=${iso(Date.now())} resets_at=${iso(Date.now() + 30 * MINUTE)}`;
  const work = (session: string, cwd: string, project: string | null = cwd) => event({ event: 'PreToolUse', tool_name: 'Edit', detected_model: 'opus', session_id: session, cwd, project });
  const stop = (session: string, cwd: string) => event({ event: 'Stop', detected_model: 'opus', session_id: session, cwd, project: cwd, summary: '回合結束' });
  const rooms = (s: OfficeSnapshot) => s.rooms.map(({ name, current, pinned, sessions }) => ({ name, current, pinned, sessions }));
  const idOf = (name: string) => latest().rooms.find((r) => r.name === name)!.id;

  it("opens on the project's room, pinned; each project's work goes to its own room, whose Grok reads its own STATE.md", async () => {
    const alpha = projectDir('alpha', '');
    const beta = projectDir('beta', grokOut);
    const first = await start(isolated(), { projectDir: alpha }).initialLoad();
    expect(rooms(first)).toEqual([{ name: 'alpha', current: true, pinned: true, sessions: 0 }]);
    expect(creature(first, 'grok').quota.status).toBe('unknown');
    appendFileSync(join(data, 'events.jsonl'), work('s-alpha', alpha) + work('s-beta', beta));
    await expect.poll(() => rooms(latest())).toEqual([
      { name: 'alpha', current: true, pinned: true, sessions: 1 },
      { name: 'beta', current: false, pinned: false, sessions: 1 },
    ]);
    // Alpha's Koru works for alpha alone, and alpha's own file says nothing of Grok.
    expect(creature(latest(), 'opus')).toMatchObject({ state: 'working', project: 'alpha' });
    await expect.poll(() => creature(latest(), 'grok').quota.status).toBe('unmeasured');
    expect(store!.currentRoom()).toMatchObject({ name: 'alpha', dir: alpha, pinned: true });
    expect(store!.switchRoom(idOf('beta'))).toEqual([]);
    expect(creature(latest(), 'opus')).toMatchObject({ state: 'working', project: 'beta' });
    // Beta's STATE.md is read on the tick after its first event: alpha's may have been read on an earlier one.
    await expect.poll(() => creature(latest(), 'grok').quota.status).toBe('exhausted');
    expect(store!.currentRoom()).toMatchObject({ name: 'beta', dir: beta, pinned: false });
    // A terminal's tab (12/10 分頁): any room's, by its folder however spelt, not only the current one's.
    const colorOf = (name: string) => latest().rooms.find((r) => r.name === name)!.color;
    expect(store!.roomTab(alpha + sep)).toEqual({ label: 'alpha', color: colorOf('alpha') });
    expect(store!.roomTab(beta)).toEqual({ label: 'beta', color: colorOf('beta') });
    expect(colorOf('alpha')).not.toBe(colorOf('beta'));
    expect(store!.roomTab(join(data, 'gamma'))).toBeNull();
    const text = JSON.stringify(pushed.at(-1));
    expect(text).not.toContain('FREE-TEXT-MARKER');
    expect(text).not.toContain(JSON.stringify(dir).slice(1, -1));
  });

  it("shows only a folder name for a room, masked like any shown text; the nameless room takes the first project's", async () => {
    const home = join(dir, 'home');
    appendFileSync(join(data, 'events.jsonl'), work('s-1', join(home, 'gamma'), join(home, 'projects', 'gamma')) + work('s-2', join(home, 'sk-test-secret-1234567890abcdef'), join(home, 'sk-test-secret-1234567890abcdef')));
    const first = await start().initialLoad();
    expect(first.rooms.map((r) => r.name)).toEqual(['gamma', '[REDACTED]']);
    expect(creature(first, 'opus').project).toBe('gamma');
    store!.switchRoom(idOf('[REDACTED]'));
    expect(creature(latest(), 'opus').project).toBe('[REDACTED]');
    expect(JSON.stringify(latest())).not.toContain('sk-test-secret');
  });

  it('an event whose project is empty goes to the current room, which keeps no name', async () => {
    appendFileSync(join(data, 'events.jsonl'), work('s-1', join(data, 'x'), ''));
    const first = await start().initialLoad();
    expect(rooms(first)).toEqual([{ name: null, current: true, pinned: false, sessions: 1 }]);
    expect(creature(first, 'opus').project).toBeNull();
  });

  it('counts a session working outside the data dir, but never reads its STATE.md', async () => {
    const outside = projectDir('outside', grokOut, dir);
    writeFileSync(join(data, 'STATE.md'), '## 額度\n');
    await start().initialLoad();
    appendFileSync(join(data, 'events.jsonl'), work('s-out', outside));
    await expect.poll(() => rooms(latest())).toEqual([{ name: 'outside', current: true, pinned: false, sessions: 1 }]);
    await sleep(300);
    expect(creature(latest(), 'grok').quota.status).toBe('unmeasured');
  });

  it("turns Grok back once the room's own reset passes, with no file change", async () => {
    const beta = projectDir('beta', `- grok exhausted_at=${iso(Date.now())} resets_at=${iso(Date.now() + 1_500)}`);
    writeFileSync(join(data, 'events.jsonl'), work('s-beta', beta));
    const first = await start().initialLoad();
    expect(creature(first, 'grok').quota.status).toBe('exhausted');
    await expect.poll(() => creature(latest(), 'grok').quota.status, { timeout: 5_000 }).toBe('unmeasured');
  });

  it("hands on another room's calls and keeps them for the player's visit; the room's tab shows 「!」 until then", async () => {
    const alpha = projectDir('alpha', '');
    const beta = projectDir('beta', '');
    await start(isolated(), { projectDir: alpha }).initialLoad();
    appendFileSync(join(data, 'events.jsonl'), work('s-beta', beta) + stop('s-beta', beta));
    await expect.poll(() => calls.map((c) => [c.reason, c.project]), CALLED).toEqual([['opus_stop', 'beta']]);
    await expect.poll(() => latest().rooms.find((r) => r.name === 'beta')).toMatchObject({ findMe: 1, attention: true, busy: 1 });
    expect(latest().rooms.find((r) => r.name === 'alpha')).toMatchObject({ findMe: 0, attention: false });
    const waiting = store!.switchRoom(idOf('beta'));
    expect(waiting!.map((c) => [c.reason, c.instanceId, c.project])).toEqual([['opus_stop', 'model:opus', 'beta']]);
    // Koru still waits on the player's reply, but the player is there now: the tab's 「!」 is gone.
    expect(latest().rooms.find((r) => r.name === 'beta')).toMatchObject({ current: true, findMe: 0, attention: false });
    expect(store!.switchRoom(999)).toBeNull();
  });

  it("drops a waiting call once its creature has gone back to work: the player's reply in the terminal", async () => {
    const alpha = projectDir('alpha', '');
    const beta = projectDir('beta', '');
    await start(isolated(), { projectDir: alpha }).initialLoad();
    appendFileSync(join(data, 'events.jsonl'), work('s-beta', beta) + stop('s-beta', beta));
    await expect.poll(() => latest().rooms.find((r) => r.name === 'beta')?.findMe, CALLED).toBe(1);
    appendFileSync(join(data, 'events.jsonl'), event({ event: 'PreToolUse', tool_name: 'Edit', detected_model: 'opus', session_id: 's-beta', cwd: beta, project: beta, ts: iso(Date.now() + 1_000) }));
    await expect.poll(() => latest().rooms.find((r) => r.name === 'beta')).toMatchObject({ findMe: 0, attention: false });
    expect(store!.switchRoom(idOf('beta'))).toEqual([]);
  });

  it('runs each room on its own saved controller, and switches only the current one', async () => {
    const alpha = projectDir('alpha', '');
    const beta = projectDir('beta', '');
    const first = await start(isolated(), { projectDir: alpha, pinned: [beta], controllerOf: ({ name }) => ({ controller: name === 'beta' ? 'codex' : 'claude', claude: null }) }).initialLoad();
    expect(rooms(first)).toEqual([
      { name: 'beta', current: false, pinned: true, sessions: 0 },
      { name: 'alpha', current: true, pinned: true, sessions: 0 },
    ]);
    expect(first.controller).toBe('claude');
    store!.setController('agy:gemini-4-neon-high', null);
    expect(latest().controller).toBe('agy:gemini-4-neon-high');
    store!.switchRoom(idOf('beta'));
    expect(latest().controller).toBe('codex');
    store!.switchRoom(idOf('alpha'));
    expect(latest().controller).toBe('agy:gemini-4-neon-high');
  });

  it("「＋」 pins a project's room and switches there; its name again only switches; 「✕」 unpins a quiet room and closes it", async () => {
    const alpha = projectDir('alpha', '');
    const gamma = projectDir('gamma', grokOut);
    await start(isolated(), { projectDir: alpha }).initialLoad();
    expect(store!.addRoom(gamma)).toEqual({ created: true, calls: [] });
    expect(rooms(latest())).toEqual([
      { name: 'alpha', current: false, pinned: true, sessions: 0 },
      { name: 'gamma', current: true, pinned: true, sessions: 0 },
    ]);
    expect(store!.pinnedDirs()).toEqual([alpha, gamma]);
    // Its own STATE.md is read for as long as it is pinned.
    await expect.poll(() => creature(latest(), 'grok').quota.status).toBe('exhausted');
    expect(store!.addRoom(alpha)).toEqual({ created: false, calls: [] });
    expect(store!.currentRoom().name).toBe('alpha');
    expect(store!.unpinRoom(idOf('alpha'))).toBe(false);
    expect(store!.unpinRoom(idOf('gamma'))).toBe(true);
    expect(rooms(latest())).toEqual([{ name: 'alpha', current: true, pinned: true, sessions: 0 }]);
    expect(store!.pinnedDirs()).toEqual([alpha]);
  });

  it("「＋」 on a room that showed up by its work pins it in the picked folder, and reads that folder's STATE.md", async () => {
    const alpha = projectDir('alpha', '');
    const beta = projectDir('beta', grokOut);
    await start(isolated(), { projectDir: alpha }).initialLoad();
    appendFileSync(join(data, 'events.jsonl'), work('s-beta', beta));
    await expect.poll(() => rooms(latest()).map((r) => [r.name, r.pinned])).toEqual([['alpha', true], ['beta', false]]);
    expect(store!.addRoom(beta)).toEqual({ created: false, calls: [] });
    expect(rooms(latest())).toEqual([
      { name: 'alpha', current: false, pinned: true, sessions: 0 },
      { name: 'beta', current: true, pinned: true, sessions: 1 },
    ]);
    expect(store!.pinnedDirs()).toEqual([alpha, beta]);
    await expect.poll(() => creature(latest(), 'grok').quota.status).toBe('exhausted');
  });

  it("the room with no project takes the first project's controller with its name, and keeps the calls its work raised", async () => {
    const beta = projectDir('beta', '');
    await start(isolated(), { controllerOf: ({ name }) => ({ controller: name === 'beta' ? 'agy:gemini-4-neon-high' : 'claude', claude: null }) }).initialLoad();
    expect(latest().controller).toBe('claude');
    appendFileSync(join(data, 'events.jsonl'), work('s-beta', beta) + stop('s-beta', beta));
    await expect.poll(() => rooms(latest())).toEqual([{ name: 'beta', current: true, pinned: false, sessions: 1 }]);
    expect(latest().controller).toBe('agy:gemini-4-neon-high');
    await expect.poll(() => calls.map((c) => [c.reason, c.project, c.room]), CALLED).toEqual([['opus_stop', 'beta', idOf('beta')]]);
  });

  it("opened on no project with pinned rooms, the first one's own STATE.md is read", async () => {
    const beta = projectDir('beta', grokOut);
    const paths = resolveDataPaths({ homeDir: join(dir, 'home'), userDataDir: join(dir, 'user-data') });
    expect(paths.sources.state).toBeNull();
    await start(paths, { pinned: [beta] }).initialLoad();
    expect(store!.currentRoom()).toMatchObject({ name: 'beta', dir: beta, pinned: true });
    await expect.poll(() => creature(latest(), 'grok').quota.status).toBe('exhausted');
  });

  it('keeps a session in the room it started in when it moves to a subfolder, and learns no folder from there', async () => {
    const proj = projectDir('proj', '');
    const src = join(proj, 'src');
    mkdirSync(src);
    await start().initialLoad();
    appendFileSync(join(data, 'events.jsonl'), work('s-1', proj) + work('s-1', src) + stop('s-1', src));
    await expect.poll(() => calls.map((c) => c.project), CALLED).toEqual(['proj']);
    expect(rooms(latest())).toEqual([{ name: 'proj', current: true, pinned: false, sessions: 1 }]);
    expect(store!.currentRoom().dir).toBe(proj);
  });

  it("keeps a room's tab while it is pinned, and the pinned rooms in their saved order", async () => {
    const [alpha, beta, gamma] = ['alpha', 'beta', 'gamma'].map((name) => projectDir(name, ''));
    const first = await start(isolated(), { projectDir: beta, pinned: [gamma, alpha, beta] }).initialLoad();
    expect(rooms(first).map((r) => [r.name, r.current])).toEqual([['gamma', false], ['alpha', false], ['beta', true]]);
    expect(store!.pinnedDirs()).toEqual([gamma, alpha, beta]);
  });
});

describe('live changes', () => {
  it('pushes a snapshot when a quota file changes, and when an event is appended', async () => {
    writeFileSync(join(data, 'statusline-state.json'), statusline(40));
    await start().initialLoad();
    writeFileSync(join(data, 'statusline-state.json'), statusline(100));
    await expect.poll(() => pushed.at(-1) && creature(pushed.at(-1)!, 'opus').state).toBe('exhausted');
    appendFileSync(join(data, 'events.jsonl'), activity('neon', 'verifying', Date.now()));
    await expect.poll(() => pushed.at(-1) && creature(pushed.at(-1)!, 'neon').state).toBe('verifying');
  });

  it('a statusline turns gray once it goes stale, with no file change', async () => {
    writeFileSync(join(data, 'statusline-state.json'), statusline(40, Date.now() - 10 * MINUTE + 300));
    const first = await start().initialLoad();
    expect(creature(first, 'opus').quota.status).toBe('ok');
    await expect.poll(() => creature(latest(), 'opus').quota.status).toBe('unknown');
  });

  it('pushes about every second while a countdown shows, even when nothing changes', async () => {
    writeFileSync(join(data, 'statusline-state.json'), statusline(100));
    await start(isolated(), { tickMs: 1000 }).initialLoad();
    await sleep(2600);
    const counts = pushed.map((s) => creature(s, 'opus').countdownSec!);
    expect(pushed.length).toBeGreaterThanOrEqual(2);
    expect(counts.at(-1)).toBeLessThan(counts[0]);
  });

  it('pushes at most every minPushMs', async () => {
    await start(isolated(), { minPushMs: 300 }).initialLoad();
    for (let i = 0; i < 5; i++) {
      appendFileSync(join(data, 'events.jsonl'), activity('opus', i % 2 ? 'working' : 'verifying', Date.now()));
      await sleep(80);
    }
    await sleep(400);
    const times = pushed.map((s) => s.generatedAtMs);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(290);
    expect(pushed.length).toBeGreaterThan(0);
  });

  it('countdown pushes keep to minPushMs too', async () => {
    writeFileSync(join(data, 'statusline-state.json'), statusline(100)); // Opus at 0%: a countdown shows
    await start(isolated(), { tickMs: 20, minPushMs: 300 }).initialLoad();
    appendFileSync(join(data, 'events.jsonl'), activity('neon', 'working', Date.now()));
    await sleep(1000);
    const times = pushed.map((s) => s.generatedAtMs);
    expect(times.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(290);
  });
});

describe('controller', () => {
  const AGY_OPUS = 'agy:claude-opus-5-5-high';
  /** Statusline: 60% left. agy's Claude group: 5% left. Opus shows whichever its controller reads. */
  function writeQuotas(): void {
    writeFileSync(join(data, 'statusline-state.json'), statusline(40));
    const usage = JSON.parse(readFileSync(join(FIXTURES, 'agy-usage.json'), 'utf8'));
    usage.command.data.groups[1].buckets[1] = { id: 'claude-gpt-5h', window: '5h', remaining_fraction: 0.05, reset_time: iso(Date.now() + 60 * MINUTE) };
    writeFileSync(join(data, 'agy-usage.json'), JSON.stringify(usage));
  }
  const opusPct = (s: OfficeSnapshot) => creature(s, 'opus').quota.remainingPct;

  it('starts with the controller it is given, Opus already reading agy', async () => {
    writeQuotas();
    const first = await start(isolated(), savedAs(AGY_OPUS)).initialLoad();
    expect(first.controller).toBe(AGY_OPUS);
    expect(opusPct(first)).toBe(5);
    expect(creature(first, 'sonnet').quota.remainingPct).toBe(60);
  });

  it('setController moves Opus to agy at once and pushes it; Claude Code moves it back', async () => {
    writeQuotas();
    const first = await start(isolated(), { tickMs: 60_000 }).initialLoad();
    expect([first.controller, opusPct(first)]).toEqual(['claude', 60]);
    store!.setController(AGY_OPUS, null);
    expect([latest().controller, opusPct(latest())]).toEqual([AGY_OPUS, 5]);
    await expect.poll(() => pushed.at(-1)?.controller).toBe(AGY_OPUS);
    store!.setController('claude', null);
    expect([latest().controller, opusPct(latest())]).toEqual(['claude', 60]);
  });

  it('a quota file change after the switch keeps Opus on agy', async () => {
    writeQuotas();
    await start(isolated(), { tickMs: 60_000 }).initialLoad();
    store!.setController(AGY_OPUS, null);
    writeFileSync(join(data, 'statusline-state.json'), statusline(30));
    await expect.poll(() => creature(latest(), 'sonnet').quota.remainingPct).toBe(70);
    expect(opusPct(latest())).toBe(5);
  });

  it('the clock tick after the switch keeps Opus on agy', async () => {
    writeQuotas();
    await start().initialLoad();
    store!.setController(AGY_OPUS, null);
    await sleep(300);
    expect(opusPct(latest())).toBe(5);
  });
});

describe('Codex quota (12/9 第 4 點 L7)', () => {
  /** A rollout under the data dir's codex-sessions, as Codex writes them under ~/.codex/sessions. */
  function writeRollout(weeklyUsed: number): void {
    const day = join(data, 'codex-sessions', '2026', '12', '10');
    mkdirSync(day, { recursive: true });
    const limits = { primary: { used_percent: 10, resets_at: (Date.now() + 60 * MINUTE) / 1000 }, secondary: { used_percent: weeklyUsed, resets_at: (Date.now() + 3 * 24 * 60 * MINUTE) / 1000 } };
    writeFileSync(join(day, 'rollout-test.jsonl'), `${JSON.stringify({ timestamp: iso(Date.now()), type: 'event_msg', payload: { type: 'token_count', rate_limits: limits } })}\n`);
  }

  it('reads the data dir\'s sessions at start; the controller seat shows it only while Codex is the controller', async () => {
    writeFileSync(join(data, 'statusline-state.json'), statusline(40));
    writeRollout(75);
    const first = await start(isolated(), { tickMs: 60_000 }).initialLoad();
    expect(creature(first, 'opus').quota.remainingPct).toBe(60);
    store!.setController('codex', null);
    expect(creature(latest(), 'opus').quota.remainingPct).toBe(25);
    expect(creature(latest(), 'sonnet').quota.remainingPct).toBe(60);
  });

  it('polls the sessions again, so a newer reading shows with no file watch', async () => {
    writeRollout(75);
    await start(isolated(), { tickMs: 50, codexPollMs: 30, ...savedAs('codex') }).initialLoad();
    expect(creature(latest(), 'opus').quota.remainingPct).toBe(25);
    writeRollout(95);
    await expect.poll(() => creature(latest(), 'opus').quota.remainingPct).toBe(5);
  });
});

describe('background jobs', () => {
  const bash = { tool_name: 'Bash', run_in_background: true, detected_model: 'neon' as const };
  const launch = (outputPath: string) =>
    event({ event: 'PreToolUse', ...bash }) + event({ event: 'PostToolUse', ...bash, background_task_id: 'job-1', background_output_path: outputPath });

  it('ends a background agy job once its output file is non-empty and quiet', async () => {
    const output = join(data, 'tasks', 'job-1.output');
    mkdirSync(join(data, 'tasks'), { recursive: true });
    writeFileSync(join(data, 'events.jsonl'), launch(output));
    await start().initialLoad();
    expect(creature(latest(), 'neon').state).toBe('working');
    writeFileSync(output, '');
    await sleep(300);
    expect(creature(latest(), 'neon').state).toBe('working'); // empty means not written yet
    writeFileSync(output, '{"response":"done"}');
    await expect.poll(() => creature(latest(), 'neon').state).toBe('idle');
    expect(creature(latest(), 'neon').history.at(-1)).toMatchObject({ outcome: 'done' });
  });

  it('in isolated mode never looks at an output outside the data dir, such as one under the home dir', async () => {
    mkdirSync(join(dir, 'home', 'tasks'), { recursive: true });
    writeFileSync(join(dir, 'home', 'tasks', 'job-1.output'), '{"response":"done"}');
    writeFileSync(join(data, 'events.jsonl'), launch('~/tasks/job-1.output'));
    await start().initialLoad();
    await sleep(400); // several ticks past outputQuietMs
    expect(creature(latest(), 'neon').state).toBe('working'); // Stop's background_tasks or the timeout ends it instead
  });
});

describe('find-me calls', () => {
  const opusStop = (session: string, backgroundTaskIds: string[] = []) =>
    event({ event: 'Stop', session_id: session, subagent: null, background_task_ids: backgroundTaskIds });
  const reasons = () => calls.map((c) => `${c.model}:${c.reason}`);

  it('a replay on start raises nothing, then or later', async () => {
    writeFileSync(join(data, 'statusline-state.json'), statusline(100)); // Opus already out of quota when the office opens
    writeFileSync(join(data, 'events.jsonl'), opusStop('s-old') + activity('neon', 'waiting_user', Date.now()));
    await start().initialLoad();
    appendFileSync(join(data, 'events.jsonl'), activity('grok', 'working', Date.now()));
    await expect.poll(() => creature(latest(), 'grok').state).toBe('working');
    // Several ticks, past the wait of the Stop it replayed (STOP_GRACE_MS, 12/11): still nobody comes.
    await sleep(STOP_GRACE_MS + 500);
    expect(calls).toEqual([]);
  });

  it('a live Stop after load raises one Tier 1 opus_stop for its session', async () => {
    await start().initialLoad();
    appendFileSync(join(data, 'events.jsonl'), opusStop('s-live'));
    await expect.poll(() => calls.length, CALLED).toBe(1);
    expect(calls[0]).toMatchObject({ model: 'opus', tier: 1, reason: 'opus_stop', summary: '這輪做完了' });
    expect(calls[0].id).toContain('s-live');
  });

  it('a live Stop that lists running background work raises nothing', async () => {
    await start().initialLoad();
    appendFileSync(join(data, 'events.jsonl'), opusStop('s-bg', ['job-1']) + activity('grok', 'working', Date.now()));
    await expect.poll(() => creature(latest(), 'grok').state).toBe('working');
    await sleep(200);
    expect(calls).toEqual([]);
  });

  it('a tick hands over what it raises: a background job whose output went quiet is a Tier 2 call', async () => {
    const output = join(data, 'tasks', 'job-1.output');
    mkdirSync(join(data, 'tasks'), { recursive: true });
    const bash = { tool_name: 'Bash', run_in_background: true, detected_model: 'neon' as const, summary: 'Neon：審查' };
    writeFileSync(join(data, 'events.jsonl'), event({ event: 'PreToolUse', ...bash }) + event({ event: 'PostToolUse', ...bash, background_task_id: 'job-1', background_output_path: output }));
    await start().initialLoad();
    writeFileSync(output, '{"response":"done"}');
    await expect.poll(() => reasons()).toEqual(['neon:delegate_done']);
    expect(calls[0].tier).toBe(2);
  });

  it("Opus's quota running out after load brings Opus over", async () => {
    writeFileSync(join(data, 'statusline-state.json'), statusline(40));
    await start().initialLoad();
    writeFileSync(join(data, 'statusline-state.json'), statusline(100));
    await expect.poll(() => reasons()).toEqual(['opus:opus_exhausted']);
  });

  it('nothing is handed over after close', async () => {
    await start().initialLoad();
    store!.close();
    appendFileSync(join(data, 'events.jsonl'), opusStop('s-late'));
    await sleep(300);
    expect(calls).toEqual([]);
  });
});

describe('agy', () => {
  it('isolated mode never runs agy; it reads agy-usage.json with its mtime as the fetch time', async () => {
    cpSync(join(FIXTURES, 'agy-usage.json'), join(data, 'agy-usage.json'));
    const old = (Date.now() - 6 * MINUTE) / 1000;
    utimesSync(join(data, 'agy-usage.json'), old, old);
    const first = await start().initialLoad();
    expect(creature(first, 'neon').quota.status).toBe('unknown'); // older than AGY_STALE_MS by its mtime
    await sleep(200); // ten poll intervals
    expect(agyCalls).toBe(0);
  });

  it('default mode polls agy, without overlapping runs, and shows what it returns', async () => {
    const paths = resolveDataPaths({ homeDir: join(dir, 'home'), userDataDir: join(dir, 'user-data') });
    let running = 0;
    let overlapped = false;
    start(paths, {
      runAgy: async () => {
        agyCalls++;
        overlapped ||= running > 0;
        running++;
        await sleep(70); // slower than the 20 ms poll
        running--;
        return readFileSync(join(FIXTURES, 'agy-usage.json'), 'utf8');
      },
    });
    await store!.initialLoad();
    await expect.poll(() => creature(latest(), 'neon').quota.remainingPct).toBe(8);
    expect(agyCalls).toBeGreaterThan(0);
    expect(overlapped).toBe(false);
    expect(JSON.parse(readFileSync(paths.sources.agyUsage!, 'utf8')).status).toBe('SUCCESS');
  });
});

describe('close', () => {
  it('leaves no timer or watcher running: a process that closes the store exits on its own', () => {
    const url = (file: string) => pathToFileURL(resolve(import.meta.dirname, file)).href;
    const script = `
      import { startOfficeStore } from ${JSON.stringify(url('office-store.ts'))};
      import { resolveDataPaths } from ${JSON.stringify(url('../../shared/data-paths.ts'))};
      const dir = process.argv[1];
      const store = startOfficeStore({ paths: resolveDataPaths({ homeDir: dir, userDataDir: dir }), homeDir: dir, onSnapshot() {}, runAgy: async () => '{}' });
      await store.initialLoad();
      store.close();`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, dir], { encoding: 'utf8', timeout: 15_000 });
    expect(r.signal, 'still running after close').toBeNull();
    expect(r.status, r.stderr).toBe(0);
  });

  it('pushes nothing after close', async () => {
    await start().initialLoad();
    store!.close();
    const count = pushed.length;
    writeFileSync(join(data, 'statusline-state.json'), statusline(100));
    appendFileSync(join(data, 'events.jsonl'), activity('neon', 'working', Date.now()));
    await sleep(300);
    expect(pushed.length).toBe(count);
  });
});
