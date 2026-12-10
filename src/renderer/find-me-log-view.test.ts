import { describe, expect, it } from 'vitest';
import type { FindMeEntry, Look } from '../shared/types.ts';
import { FindMeLogView, LOG_ABOUT, LOG_ROWS, logKeyAction, logLines, opensLog, type LogApi, type LogState } from './find-me-log-view.ts';
import { formatClock } from './visuals.ts';
import type { KeyInput } from './model-switch-menu.ts';
import { dismiss } from './click-outside.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });

/** An ISO time that reads `hh:mm` on this machine's clock. */
const localIso = (hh: number, mm: number) => new Date(2026, 11, 6, hh, mm, 30).toISOString();

const entry = (n: number, over: Partial<FindMeEntry> = {}): FindMeEntry => ({
  v: 1,
  id: `notify:model:opus:${n}`,
  ts: localIso(9, n % 60),
  model: 'opus',
  look: 'opus',
  instanceId: 'model:opus',
  tier: 1,
  reason: 'notify',
  project: 'demo',
  summary: `第 ${n} 件事`,
  ...over,
});

/** Newest first, as `listFindMe` returns them. */
const entries = (count: number) => Array.from({ length: count }, (_, i) => entry(count - i));

const NAMES: Partial<Record<Look, string>> = { opus: 'Hachi', grok: 'Zixi' };
const nameOf = (look: Look) => NAMES[look] ?? look;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((done) => setTimeout(done, 0));

function setup() {
  const lists: ReturnType<typeof deferred<FindMeEntry[]>>[] = [];
  const api: LogApi = {
    listFindMe: () => {
      const d = deferred<FindMeEntry[]>();
      lists.push(d);
      return d.promise;
    },
  };
  const shown: LogState[] = [];
  const log = new FindMeLogView(api, (state) => shown.push(state));
  const press = (k: string, extra?: Partial<KeyInput>) => log.handleKey(key(k, extra));
  return { log, lists, shown, press, dump: () => log.dump() };
}

async function opened(list: FindMeEntry[]) {
  const t = setup();
  t.log.open();
  t.lists[0].resolve(list);
  await flush();
  return t;
}

describe('opensLog (the log window is closed)', () => {
  it('Enter and Space open it only next to the file icon, also with a Chinese IME on', () => {
    for (const k of [key('Enter'), key(' '), key('Process', { code: 'Space' }), key('Process', { code: 'Enter' }), key('Process', { code: 'NumpadEnter' })]) {
      expect(opensLog(k, true)).toBe(true);
      expect(opensLog(k, false)).toBe(false);
    }
  });

  it('a held key, any modifier, a letter or an arrow does nothing', () => {
    expect(opensLog(key('Enter', { repeat: true }), true)).toBe(false);
    for (const mod of ['ctrlKey', 'altKey', 'metaKey'] as const) expect(opensLog(key('Enter', { [mod]: true }), true)).toBe(false);
    for (const k of ['f', 'l', 'm', 'ArrowUp', 'Escape', 'Tab']) expect(opensLog(key(k), true)).toBe(false);
  });
});

describe('logKeyAction (the log window is open)', () => {
  it('arrows scroll, even held; Escape, Enter and Space close, also by physical key', () => {
    expect(logKeyAction(key('ArrowUp'))).toBe('up');
    expect(logKeyAction(key('ArrowDown', { repeat: true }))).toBe('down');
    for (const k of [key('Escape'), key('Enter'), key(' '), key('Process', { code: 'Space' }), key('Process', { code: 'Enter' })]) expect(logKeyAction(k)).toBe('close');
  });

  it('ignores a held Enter or Escape, any modifier, and keys it does not use', () => {
    for (const k of ['Enter', 'Escape', ' ']) expect(logKeyAction(key(k, { repeat: true }))).toBeNull();
    expect(logKeyAction(key('ArrowDown', { ctrlKey: true }))).toBeNull();
    for (const k of ['ArrowLeft', 'ArrowRight', 'm', 'Tab', 'Backspace']) expect(logKeyAction(key(k))).toBeNull();
  });
});

describe('FindMeLogView', () => {
  it('reports nothing while closed', () => {
    const t = setup();
    expect(t.log.isOpen).toBe(false);
    expect(t.dump()).toBeNull();
  });

  it('asks for the log on every open and shows it from the newest', async () => {
    const t = await opened(entries(3));
    expect(t.log.isOpen).toBe(true);
    expect(t.dump()).toEqual({ count: 3, selectedIndex: 0, error: null });
    t.press('Escape');
    expect(t.dump()).toBeNull();
    t.log.open();
    expect(t.lists).toHaveLength(2);
  });

  it('is open, and swallows keys, while the log loads', () => {
    const t = setup();
    t.log.open();
    t.press('ArrowDown');
    expect(t.log.isOpen).toBe(true);
    expect(t.dump()).toEqual({ count: 0, selectedIndex: 0, error: null });
  });

  it('scrolls with the arrows and stops at either end', async () => {
    const t = await opened(entries(3));
    t.press('ArrowUp');
    expect(t.dump()?.selectedIndex).toBe(0);
    for (let i = 0; i < 5; i++) t.press('ArrowDown');
    expect(t.dump()?.selectedIndex).toBe(2);
    t.press('ArrowUp');
    expect(t.dump()?.selectedIndex).toBe(1);
  });

  it.each(['Escape', 'Enter', ' '])('closes with %j', async (k) => {
    const t = await opened(entries(2));
    t.press(k);
    expect(t.log.isOpen).toBe(false);
  });

  it('an empty log opens and closes', async () => {
    const t = await opened([]);
    expect(t.dump()).toEqual({ count: 0, selectedIndex: 0, error: null });
    t.press('ArrowDown');
    expect(t.dump()).toEqual({ count: 0, selectedIndex: 0, error: null });
    t.press('Escape');
    expect(t.log.isOpen).toBe(false);
  });

  it('a log that arrives after the window closed is dropped', async () => {
    const t = setup();
    t.log.open();
    t.press('Escape');
    t.lists[0].resolve(entries(2));
    await flush();
    expect(t.log.isOpen).toBe(false);
    expect(t.dump()).toBeNull();
  });

  it('a log that cannot be read shows an error and still closes', async () => {
    const t = setup();
    t.log.open();
    t.lists[0].reject(new Error('ipc down'));
    await flush();
    expect(t.dump()).toEqual({ count: 0, selectedIndex: 0, error: expect.stringContaining('ipc down') });
    t.press('Escape');
    expect(t.log.isOpen).toBe(false);
  });

  it('a new call while open goes on top, once, and the selected row stays the same entry', async () => {
    const t = await opened(entries(3));
    t.log.add(entry(4));
    expect(t.dump()).toEqual({ count: 4, selectedIndex: 0, error: null });
    t.press('ArrowDown'); // on entry 3, under the new entry 4
    t.log.add(entry(5));
    t.log.add(entry(5));
    expect(t.dump()).toEqual({ count: 5, selectedIndex: 2, error: null });
    expect(logLines(t.shown.at(-1)!, nameOf).filter((l) => l.role === 'selected')[0].text).toContain('第 3 件事');
  });

  it('a call while closed changes nothing, and one while loading that the list already has shows once', async () => {
    const t = setup();
    t.log.add(entry(1));
    expect(t.dump()).toBeNull();
    t.log.open();
    t.log.add(entry(2));
    t.lists[0].resolve([entry(2), entry(1)]);
    await flush();
    expect(t.dump()).toEqual({ count: 2, selectedIndex: 0, error: null });
  });

  it('a call that arrives while loading, but after main read the log, is still listed on top, once', async () => {
    const t = setup();
    t.log.open();
    t.log.add(entry(3));
    t.log.add(entry(2));
    t.lists[0].resolve([entry(2), entry(1)]);
    await flush();
    expect(t.dump()).toEqual({ count: 3, selectedIndex: 0, error: null });
    t.press('ArrowDown');
    t.press('ArrowDown');
    expect(t.dump()!.selectedIndex).toBe(2);
  });

  it('keeps at most 100 entries', async () => {
    const t = await opened(entries(100));
    t.log.add(entry(101));
    expect(t.dump()?.count).toBe(100);
  });
});

describe('formatClock', () => {
  it('is the local HH:mm', () => {
    expect(formatClock(localIso(9, 5))).toBe('09:05');
    expect(formatClock(localIso(23, 59))).toBe('23:59');
  });
});

describe('logLines', () => {
  const ready = (list: FindMeEntry[], index = 0): LogState => ({ kind: 'ready', entries: list, index });

  it('one row per call: local time, the creature name, the project and the plain summary, the selected row marked', () => {
    const list = [entry(2, { ts: localIso(14, 7), model: 'grok', look: 'grok', instanceId: 'model:grok', tier: 2, summary: 'Grok：查社群反應' }), entry(1, { ts: localIso(9, 30), project: null })];
    expect(logLines(ready(list, 1), nameOf)).toEqual([
      { role: 'title', text: 'AI 找我（2）' },
      { role: 'about', text: '角色來找你的紀錄：誰、哪個專案、發生什麼事，最新的在最上面' },
      { role: 'row', text: '  14:07 Zixi · demo · Grok：查社群反應' },
      { role: 'selected', text: '▶ 09:30 Hachi · 第 1 件事' },
      { role: 'hint', text: '↑↓ 捲動 · Esc 關閉' },
    ]);
  });

  it('says so when nobody has come yet', () => {
    expect(logLines(ready([]), nameOf)).toEqual([
      { role: 'title', text: 'AI 找我（0）' },
      LOG_ABOUT,
      { role: 'info', text: '還沒有人來找你' },
      { role: 'hint', text: 'Esc 關閉' },
    ]);
  });

  it(`shows ${LOG_ROWS} rows at most, scrolled to keep the selected row in view`, () => {
    const list = entries(30);
    const rows = (index: number) => logLines(ready(list, index), nameOf).filter((l) => l.role === 'row' || l.role === 'selected');
    expect(rows(0)).toHaveLength(LOG_ROWS);
    expect(rows(0)[0]).toEqual({ role: 'selected', text: expect.stringContaining('第 30 件事') });
    for (const index of [5, 17, 29]) {
      expect(rows(index)).toHaveLength(LOG_ROWS);
      expect(rows(index).filter((l) => l.role === 'selected')).toEqual([{ role: 'selected', text: expect.stringContaining(`第 ${30 - index} 件事`) }]);
    }
    expect(rows(29).at(-1)!.role).toBe('selected');
  });

  it('says what it waits for, shows a read error as plain text, and draws nothing when closed', () => {
    expect(logLines({ kind: 'loading', request: 1, pending: [] }, nameOf)).toContainEqual({ role: 'info', text: '讀取紀錄…' });
    expect(logLines({ kind: 'failed', error: '<b>no</b>' }, nameOf)).toContainEqual({ role: 'error', text: '<b>no</b>' });
    expect(logLines({ kind: 'closed' }, nameOf)).toEqual([]);
  });
});

describe('a click outside the log (12/10 第 8 點)', () => {
  it('closes it, loaded or not', async () => {
    const t = await opened(entries(3));
    expect(dismiss(t.log)).toBe(true);
    expect(t.log.isOpen).toBe(false);
    const loading = setup();
    loading.log.open();
    expect(dismiss(loading.log)).toBe(true);
  });
});
