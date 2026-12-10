import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_KEY } from '../../../fixtures/hook-payloads.ts';
import type { FindMeEntry, FindMeEvent, RoomCall } from '../../shared/types.ts';
import { bringToFront, createNotifier, findMeToast, type FrontableWindow, type NotifierDeps, onToastClick, OPEN_MODEL_MENU, OPEN_ROOM, OPEN_WORKFLOW_BOARD, type ToastTarget } from './notifier.ts';

const HOME = 'C:\\Users\\demo';

let dir: string;
let logPath: string;
let toasts: FindMeEvent[];
let sent: FindMeEvent[];
let errors: unknown[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-notifier-'));
  logPath = join(dir, 'user-data', 'find-me.jsonl');
  toasts = [];
  sent = [];
  errors = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const notifier = (deps: Partial<NotifierDeps> = {}) =>
  createNotifier({
    logPath,
    homeDir: HOME,
    isolated: false,
    showToast: (entry) => void toasts.push(entry),
    send: (event) => void sent.push(event),
    onError: (error) => void errors.push(error),
    ...deps,
  });

let seq = 0;
const call = (fields: Partial<RoomCall> = {}): RoomCall => ({
  id: `opus_stop:model:opus:s1:${seq++}`,
  ts: '2026-12-06T01:00:00.000Z',
  model: 'opus',
  look: 'opus',
  instanceId: 'model:opus',
  tier: 1,
  reason: 'opus_stop',
  project: `${HOME}\\projects\\demo-office`,
  room: 3,
  summary: '這輪做完了',
  ...fields,
});
const grokDone = (fields: Partial<RoomCall> = {}) =>
  call({ model: 'grok', instanceId: 'model:grok', tier: 2, reason: 'delegate_done', summary: 'Grok：查 Phaser 4 的社群反應', ...fields });

const logLines = () => readFileSync(logPath, 'utf8').split('\n').filter(Boolean);

describe('notify', () => {
  it('logs, toasts and sends a Tier 1 call; the entry keeps only the allowed fields, project as its folder name', () => {
    const stop = call();
    notifier().notify([stop]);
    const entry: FindMeEntry = { v: 1, id: stop.id, ts: stop.ts, model: 'opus', look: 'opus', instanceId: 'model:opus', tier: 1, reason: 'opus_stop', project: 'demo-office', summary: '這輪做完了' };
    expect(logLines().map((line) => JSON.parse(line))).toEqual([entry]);
    // The room's id goes to the toast and the page, never to the log: the next run numbers its rooms anew.
    expect(toasts).toEqual([{ ...entry, room: 3, toast: true }]);
    expect(sent).toEqual([{ ...entry, room: 3, toast: true }]);
  });

  it('a Tier 2 call is logged and sent with toast false, and never toasts', () => {
    notifier().notify([grokDone()]);
    expect(toasts).toEqual([]);
    expect(sent).toEqual([expect.objectContaining({ model: 'grok', tier: 2, toast: false })]);
    expect(logLines()).toHaveLength(1);
  });

  it('isolated mode never toasts, but still marks a Tier 1 call toast-worthy', () => {
    notifier({ isolated: true }).notify([call(), grokDone()]);
    expect(toasts).toEqual([]);
    expect(sent.map((e) => [e.tier, e.toast])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it('drops a call whose id it has seen, within one batch and across batches', () => {
    const n = notifier();
    const stop = call();
    n.notify([stop, stop]);
    n.notify([{ ...stop }]);
    expect([logLines().length, toasts.length, sent.length]).toEqual([1, 1, 1]);
  });

  it('remembers a bounded number of ids: the oldest is forgotten first', () => {
    const n = notifier({ rememberIds: 2 });
    const [a, b, c] = [call(), call(), call()];
    n.notify([a, b, c]);
    n.notify([c]); // still remembered
    n.notify([a]); // forgotten, so it counts again
    expect(sent.map((e) => e.id)).toEqual([a.id, b.id, c.id, a.id]);
  });

  it('masks a key in the summary before it reaches the log, the toast or the renderer', () => {
    notifier().notify([call({ summary: `用 ${FAKE_KEY} 查` })]);
    expect(readFileSync(logPath, 'utf8')).not.toContain(FAKE_KEY);
    expect(JSON.stringify([toasts, sent])).not.toContain(FAKE_KEY);
    expect(sent[0].summary).toContain('[REDACTED]');
  });
});

describe('the log file', () => {
  const lineOf = (i: number) => JSON.stringify({ v: 1, id: `old-${i}`, ts: '2026-12-05T01:00:00.000Z', model: 'neon', instanceId: 'model:neon', tier: 2, reason: 'delegate_done', project: null, summary: `job ${i}` });
  const seed = (count: number) => {
    mkdirSync(join(dir, 'user-data'));
    writeFileSync(logPath, Array.from({ length: count }, (_, i) => `${lineOf(i)}\n`).join(''));
  };

  it('past 400 lines it keeps the newest 200, the new call last, and leaves no temp file', () => {
    seed(400);
    const stop = call();
    notifier().notify([stop]);
    const lines = logLines();
    expect(lines).toHaveLength(200);
    expect(lines[0]).toBe(lineOf(201));
    expect(JSON.parse(lines.at(-1)!).id).toBe(stop.id);
    expect(readdirSync(join(dir, 'user-data'))).toEqual(['find-me.jsonl']);
  });

  it('at 400 lines it is left as it is', () => {
    seed(399);
    notifier().notify([call()]);
    expect(logLines()).toHaveLength(400);
  });

  it('list: newest first, at most 100; a missing file is an empty list; a corrupt line is skipped', () => {
    const n = notifier();
    expect(n.list()).toEqual([]);
    seed(150);
    writeFileSync(logPath, `${readFileSync(logPath, 'utf8')}{"v":1,"id":"broken"\nnot json\n`);
    const stop = call();
    n.notify([stop]);
    const listed = n.list();
    expect(listed).toHaveLength(100);
    expect(listed[0].id).toBe(stop.id);
    expect(listed[1].id).toBe('old-149');
    expect(listed.at(-1)!.id).toBe('old-51');
    expect(errors).toEqual([]);
  });

  it('a write failure is reported, never thrown: the call still toasts and reaches the renderer', () => {
    mkdirSync(logPath, { recursive: true }); // a folder where the file should be
    const n = notifier();
    expect(() => n.notify([call()])).not.toThrow();
    expect(errors).toHaveLength(1);
    expect([toasts.length, sent.length]).toEqual([1, 1]);
    expect(n.list()).toEqual([]);
  });

  it('a push that throws is reported, never thrown, and the rest of the batch still goes', () => {
    let pushes = 0;
    const n = notifier({
      send: (event) => {
        if (pushes++ === 0) throw new Error('window gone');
        sent.push(event);
      },
    });
    expect(() => n.notify([call(), call()])).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(n.list()).toHaveLength(2);
  });

  it('a toast that throws is reported, and the call still reaches the renderer', () => {
    const n = notifier({
      showToast: () => {
        throw new Error('no notification service');
      },
    });
    expect(() => n.notify([call()])).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
});

describe('findMeToast', () => {
  const names = new Map([['creature_opus', 'Koru']]);
  const entry = (look: FindMeEntry['look']): FindMeEntry => ({ v: 1, ...call({ look }) });

  it("titles the toast with the room's project, as the window's title, and names the creature by its look, as the inspect card does", () => {
    expect(findMeToast({ ...entry('opus'), project: 'demo-office' }, names)).toEqual({ title: 'Pixel Office: demo-office', body: 'Koru：這輪做完了' });
    expect(findMeToast({ ...entry('opus'), project: null }, names).title).toBe('Pixel Office');
    // Koru's desk under agy's Gemini looks like Neon, and the toast names what walks over.
    expect(findMeToast(entry('neon'), new Map([...names, ['creature_neon', 'Prizu']])).body).toBe('Prizu：這輪做完了');
  });

  it('falls back to the look when the name table has no entry', () => {
    expect(findMeToast(entry('carbon'), names).body).toBe('carbon：這輪做完了');
  });
});

describe('bringToFront', () => {
  const fakeWindow = ({ minimized = false, destroyed = false } = {}) => {
    const ops: string[] = [];
    const win: FrontableWindow = {
      isDestroyed: () => destroyed,
      isMinimized: () => minimized,
      restore: () => void ops.push('restore'),
      show: () => void ops.push('show'),
      setAlwaysOnTop: (flag) => void ops.push(`setAlwaysOnTop:${flag}`),
      focus: () => void ops.push('focus'),
      moveTop: () => void ops.push('moveTop'),
    };
    return { win, ops };
  };

  it('restores a minimized window, shows, pins always-on-top, focuses, moves to top, then releases', () => {
    const { win, ops } = fakeWindow({ minimized: true });
    bringToFront(win);
    expect(ops).toEqual(['restore', 'show', 'setAlwaysOnTop:true', 'focus', 'moveTop', 'setAlwaysOnTop:false']);
  });

  it('skips restore when the window is not minimized and keeps the rest of the order', () => {
    const { win, ops } = fakeWindow({ minimized: false });
    bringToFront(win);
    expect(ops).toEqual(['show', 'setAlwaysOnTop:true', 'focus', 'moveTop', 'setAlwaysOnTop:false']);
  });

  it('does nothing for null, undefined or a destroyed window', () => {
    const { win, ops } = fakeWindow({ destroyed: true, minimized: true });
    bringToFront(null);
    bringToFront(undefined);
    bringToFront(win);
    expect(ops).toEqual([]);
  });
});

describe('onToastClick (M5)', () => {
  const target = (destroyed = false, contentsGone = false) => {
    const ops: string[] = [];
    const win: ToastTarget = {
      isDestroyed: () => destroyed,
      isMinimized: () => false,
      restore: () => void ops.push('restore'),
      show: () => void ops.push('show'),
      setAlwaysOnTop: (flag) => void ops.push(`setAlwaysOnTop:${flag}`),
      focus: () => void ops.push('focus'),
      moveTop: () => void ops.push('moveTop'),
      webContents: { isDestroyed: () => contentsGone, send: (channel, ...args) => void ops.push([`send:${channel}`, ...args].join(' ')) },
    };
    return { win, ops };
  };

  it('brings the office forward, then asks it to open the model menu, for Opus running out', () => {
    const { win, ops } = target();
    onToastClick({ reason: 'opus_exhausted', room: null }, win, 1);
    expect(ops).toEqual(['show', 'setAlwaysOnTop:true', 'focus', 'moveTop', 'setAlwaysOnTop:false', `send:${OPEN_MODEL_MENU}`]);
  });

  it('brings the office forward, then asks it to open the workflow board, for a workflow that ran out (M8)', () => {
    const { win, ops } = target();
    onToastClick({ reason: 'workflow_expired', room: null }, win, 1);
    expect(ops.at(-1)).toBe(`send:${OPEN_WORKFLOW_BOARD}`);
    expect(ops).not.toContain(`send:${OPEN_MODEL_MENU}`);
  });

  it('only brings the office forward for any other call', () => {
    const { win, ops } = target();
    onToastClick({ reason: 'opus_stop', room: 1 }, win, 1);
    expect(ops).not.toContain(`send:${OPEN_MODEL_MENU}`);
    expect(ops).toContain('focus');
  });

  it('asks the office to switch to the room of a call from another, by its id (12/10 第 11 點)', () => {
    const { win, ops } = target();
    onToastClick({ reason: 'opus_stop', room: 2 }, win, 1);
    expect(ops.at(-1)).toBe(`send:${OPEN_ROOM} 2`);
    onToastClick({ reason: 'waiting_user', room: 2 }, win, null);
    expect(ops.at(-1)).toBe(`send:${OPEN_ROOM} 2`);
  });

  it('sends nothing once the page is gone, while the window closes', () => {
    const { win, ops } = target(false, true);
    onToastClick({ reason: 'opus_exhausted', room: null }, win, 1);
    expect(ops).not.toContain(`send:${OPEN_MODEL_MENU}`);
  });

  it('does nothing without a live window', () => {
    const { win, ops } = target(true);
    onToastClick({ reason: 'opus_exhausted', room: null }, win, 1);
    onToastClick({ reason: 'opus_exhausted', room: null }, null, 1);
    expect(ops).toEqual([]);
  });
});
