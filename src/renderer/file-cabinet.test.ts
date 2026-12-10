import { describe, expect, it } from 'vitest';
import { MANUAL_CHAPTER_IDS, manualChapters } from '../shared/manual.ts';
import type { CabinetItem, CabinetListData, CabinetReadResult } from '../shared/types.ts';
import { FileCabinet, LIST_ROWS, READ_COLS, READ_ROWS, cabinetKeyAction, cabinetLines, opensCabinet, wrapText, type CabinetApi, type CabinetState } from './file-cabinet.ts';
import type { KeyInput } from './model-switch-menu.ts';
import { dismiss } from './click-outside.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });

const HOME_FILE = '~\\.claude\\CLAUDE.md';
const ITEMS: CabinetItem[] = [
  { id: 'md-global', tab: 'claude_md', scope: 'global', name: 'CLAUDE.md', description: null, displayPath: HOME_FILE },
  { id: 'md-project', tab: 'claude_md', scope: 'project', name: 'CLAUDE.md', description: null, displayPath: '~\\work\\demo\\CLAUDE.md' },
  { id: 'sk-review', tab: 'skills', scope: 'global', name: 'demo-review', description: 'Reviews a pretend diff.', displayPath: '~\\.claude\\skills\\demo-review\\SKILL.md' },
  { id: 'sk-deploy', tab: 'skills', scope: 'project', name: 'demo-deploy', description: null, displayPath: '~\\work\\demo\\.claude\\skills\\demo-deploy\\SKILL.md' },
  { id: 'pl-lint', tab: 'plugins', plugin: 'demo-toolkit', name: 'demo-lint', description: 'Lints a pretend file.' },
];
const DATA: CabinetListData = { items: ITEMS, projectName: 'demo', warnings: [] };
const MANUAL = manualChapters((id) => `name-${id}`);
const ABOUT = '看 Claude Code 的設定檔、技能，和辦公室的使用說明（只能看，不能改）';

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
  const lists: ReturnType<typeof deferred<CabinetListData>>[] = [];
  const reads: { id: string; reply: ReturnType<typeof deferred<CabinetReadResult>> }[] = [];
  const api: CabinetApi = {
    listCabinet: () => {
      const d = deferred<CabinetListData>();
      lists.push(d);
      return d.promise;
    },
    readCabinetItem: (id: string) => {
      const d = deferred<CabinetReadResult>();
      reads.push({ id, reply: d });
      return d.promise;
    },
  };
  const shown: CabinetState[] = [];
  const cabinet = new FileCabinet(api, (state) => shown.push(state), () => MANUAL);
  const press = (k: string, extra?: Partial<KeyInput>) => cabinet.handleKey(key(k, extra));
  const text = () => cabinetLines(shown.at(-1) ?? { kind: 'closed' }).map((l) => l.text);
  return { cabinet, lists, reads, shown, press, text, dump: () => cabinet.dump() };
}

async function opened(data: CabinetListData = DATA) {
  const t = setup();
  t.cabinet.open();
  t.lists[0].resolve(data);
  await flush();
  return t;
}

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');

/** Opened, on the skills tab, reading demo-review whose body is `content`. */
async function reading(content: string, truncated = false) {
  const t = await opened();
  t.press('ArrowRight');
  t.press('Enter');
  t.reads[0].reply.resolve({ ok: true, id: 'sk-review', title: 'demo-review', content, truncated });
  await flush();
  return t;
}

describe('opensCabinet (the cabinet is closed)', () => {
  it('Enter and Space open it only next to a cabinet, also with a Chinese IME on', () => {
    for (const k of [key('Enter'), key(' '), key('Process', { code: 'Space' }), key('Process', { code: 'Enter' }), key('Process', { code: 'NumpadEnter' })]) {
      expect(opensCabinet(k, true)).toBe(true);
      expect(opensCabinet(k, false)).toBe(false);
    }
  });

  it('a held key, any modifier, a letter or an arrow does nothing', () => {
    expect(opensCabinet(key('Enter', { repeat: true }), true)).toBe(false);
    for (const mod of ['ctrlKey', 'altKey', 'metaKey'] as const) expect(opensCabinet(key('Enter', { [mod]: true }), true)).toBe(false);
    for (const k of ['c', 'C', 'f', 'm', 'ArrowUp', 'Escape', 'Backspace', 'Tab']) expect(opensCabinet(key(k), true)).toBe(false);
  });
});

describe('cabinetKeyAction (the cabinet is open)', () => {
  it('arrows and page keys move, even held; by key or, with an IME on, by physical key', () => {
    const moves: [string, string][] = [
      ['ArrowLeft', 'left'],
      ['ArrowRight', 'right'],
      ['ArrowUp', 'up'],
      ['ArrowDown', 'down'],
      ['PageUp', 'page-up'],
      ['PageDown', 'page-down'],
    ];
    for (const [k, action] of moves) {
      expect(cabinetKeyAction(key(k))).toBe(action);
      expect(cabinetKeyAction(key(k, { repeat: true }))).toBe(action);
      expect(cabinetKeyAction(key('Process', { code: k }))).toBe(action);
    }
  });

  it('Enter and Space open, Escape and Backspace step back, one press each, also by physical key', () => {
    for (const k of [key('Enter'), key(' '), key('Process', { code: 'Space' }), key('Process', { code: 'NumpadEnter' })]) expect(cabinetKeyAction(k)).toBe('open');
    for (const k of [key('Escape'), key('Process', { code: 'Escape' })]) expect(cabinetKeyAction(k)).toBe('escape');
    for (const k of [key('Backspace'), key('Process', { code: 'Backspace' })]) expect(cabinetKeyAction(k)).toBe('back');
    for (const k of ['Enter', ' ', 'Escape', 'Backspace']) expect(cabinetKeyAction(key(k, { repeat: true }))).toBeNull();
  });

  it('ignores modifiers and keys it does not use, letters included', () => {
    expect(cabinetKeyAction(key('ArrowDown', { ctrlKey: true }))).toBeNull();
    expect(cabinetKeyAction(key('Enter', { altKey: true }))).toBeNull();
    for (const k of ['c', 'm', 'f', 'Tab', 'Home']) expect(cabinetKeyAction(key(k))).toBeNull();
  });
});

describe('FileCabinet: opening and the list', () => {
  it('asks main for the list on every open and shows 讀取中… meanwhile', async () => {
    const t = setup();
    expect(t.dump()).toBeNull();
    t.cabinet.open();
    expect(t.cabinet.isOpen).toBe(true);
    expect(t.lists).toHaveLength(1);
    expect(t.text()).toContain('讀取中…');
    expect(t.dump()).toEqual({ tab: 'claude_md', selectedIndex: 0, selectedId: null, viewingId: null, itemCount: 0, error: null, scrollTop: 0 });
    t.cabinet.open();
    expect(t.lists).toHaveLength(1);
    t.lists[0].resolve(DATA);
    await flush();
    expect(t.dump()).toEqual({ tab: 'claude_md', selectedIndex: 0, selectedId: 'md-global', viewingId: null, itemCount: 2, error: null, scrollTop: 0 });
    t.press('Escape');
    expect(t.dump()).toBeNull();
    t.cabinet.open();
    expect(t.lists).toHaveLength(2);
  });

  it('drops a list that comes back after the window closed, or after a newer open', async () => {
    const t = setup();
    t.cabinet.open();
    t.press('Escape');
    t.cabinet.open();
    t.lists[0].resolve({ ...DATA, projectName: 'stale' });
    await flush();
    expect(t.dump()?.itemCount).toBe(0);
    expect(t.text()).toContain('讀取中…');
    t.lists[1].resolve(DATA);
    await flush();
    expect(t.dump()?.itemCount).toBe(2);
    expect(t.text()).toContain('專案：demo');
    t.press('Escape');
    t.cabinet.open();
    t.press('Escape');
    t.lists[2].resolve(DATA);
    await flush();
    expect(t.dump()).toBeNull();
  });

  it('a failed list says so in plain words; Escape closes it', async () => {
    const t = setup();
    t.cabinet.open();
    t.lists[0].reject(new Error('ipc broke'));
    await flush();
    expect(t.dump()).toMatchObject({ error: expect.stringContaining('ipc broke'), itemCount: 0 });
    expect(t.text()).toContain('讀不到檔案櫃');
    expect(t.text().join('\n')).not.toContain('ipc broke');
    t.press('Enter');
    expect(t.reads).toHaveLength(0);
    t.press('Escape');
    expect(t.cabinet.isOpen).toBe(false);
  });

  it('←/→ switch tabs in order, stopping at either end, and each switch selects the first row', async () => {
    const t = await opened();
    t.press('ArrowDown');
    expect(t.dump()?.selectedIndex).toBe(1);
    t.press('ArrowLeft');
    expect(t.dump()).toMatchObject({ tab: 'claude_md', selectedIndex: 1 });
    t.press('ArrowRight');
    expect(t.dump()).toMatchObject({ tab: 'skills', selectedIndex: 0, selectedId: 'sk-review', itemCount: 2 });
    t.press('ArrowDown');
    t.press('ArrowRight');
    expect(t.dump()).toMatchObject({ tab: 'plugins', selectedIndex: 0, selectedId: 'pl-lint', itemCount: 1 });
    t.press('ArrowRight', { repeat: true });
    expect(t.dump()).toMatchObject({ tab: 'manual', selectedIndex: 0, selectedId: 'walking', itemCount: MANUAL_CHAPTER_IDS.length });
    t.press('ArrowRight');
    expect(t.dump()?.tab).toBe('manual');
    t.press('ArrowLeft');
    t.press('ArrowLeft');
    expect(t.dump()).toMatchObject({ tab: 'skills', selectedIndex: 0 });
  });

  it('↑/↓ select rows, stopping at either end', async () => {
    const t = await opened();
    t.press('ArrowUp');
    expect(t.dump()?.selectedIndex).toBe(0);
    t.press('ArrowDown');
    t.press('ArrowDown', { repeat: true });
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ selectedIndex: 1, selectedId: 'md-project' });
    t.press('ArrowUp');
    expect(t.dump()).toMatchObject({ selectedIndex: 0, selectedId: 'md-global' });
  });

  it('rows show the scope, the name and the description, a plugin skill its plugin; never a path', async () => {
    const t = await opened();
    expect(t.text()).toEqual(['檔案櫃', ABOUT, '【CLAUDE.md】  技能  外掛技能  使用說明', '專案：demo', '▶ 全域 · CLAUDE.md', '  專案 · CLAUDE.md', CABINET_HINT]);
    t.press('ArrowRight');
    expect(t.text().slice(4, 6)).toEqual(['▶ 全域 · demo-review · Reviews a pretend diff.', '  專案 · demo-deploy']);
    expect(t.text()[2]).toBe('CLAUDE.md  【技能】  外掛技能  使用說明');
    t.press('ArrowRight');
    expect(t.text()[4]).toBe('▶ demo-toolkit · demo-lint · Lints a pretend file.');
    for (const line of cabinetLines(t.shown.at(-1)!)) expect(line.text).not.toMatch(/\\|~|SKILL\.md/);
    const rows = cabinetLines(t.shown.at(-1)!).filter((l) => l.role === 'selected' || l.role === 'row');
    expect(rows).toHaveLength(1);
  });

  it('no bound project says so', async () => {
    const t = await opened({ ...DATA, projectName: null });
    expect(t.text()[3]).toBe('沒有綁定專案');
  });

  it('an empty tab says there is nothing there, and Enter on it does nothing', async () => {
    const t = await opened({ ...DATA, items: ITEMS.filter((i) => i.tab !== 'plugins') });
    t.press('ArrowRight');
    t.press('ArrowRight');
    expect(t.dump()).toMatchObject({ tab: 'plugins', selectedIndex: 0, selectedId: null, itemCount: 0 });
    expect(t.text()).toContain('這裡沒有檔案');
    t.press('Enter');
    t.press('ArrowDown');
    expect(t.dump()).toMatchObject({ viewingId: null, selectedIndex: 0 });
    expect(t.reads).toHaveLength(0);
  });

  it('warnings become one plain line with their count, never their text', async () => {
    const t = await opened({ ...DATA, warnings: ['C:\\Users\\demo\\.claude\\skills\\x: cannot read (EACCES)', 'plugins: bad json'] });
    expect(t.text()).toContain('有 2 個項目讀不到，已略過');
    expect(t.text().join('\n')).not.toMatch(/EACCES|bad json|Users/);
  });

  it('a long list shows at most LIST_ROWS rows around the selected one', async () => {
    const many: CabinetItem[] = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, tab: 'skills', scope: 'global', name: `skill-${i}`, description: null, displayPath: `~\\s${i}` }));
    const t = await opened({ ...DATA, items: many });
    t.press('ArrowRight');
    for (let i = 0; i < 20; i++) t.press('ArrowDown');
    const rows = cabinetLines(t.shown.at(-1)!).filter((l) => l.role === 'selected' || l.role === 'row');
    expect(rows).toHaveLength(LIST_ROWS);
    expect(rows.some((r) => r.text === '▶ 全域 · skill-20')).toBe(true);
  });
});

const CABINET_HINT = '←→ 分頁 · ↑↓ 選擇 · Enter 打開 · Esc 關閉';

describe('FileCabinet: the manual tab (12/9 第 5 點)', () => {
  /** Opened straight on the manual, as the model switch menu's 「使用說明」 row does. */
  async function onManual(data: CabinetListData = DATA) {
    const t = setup();
    t.cabinet.open('manual');
    expect(t.dump()).toMatchObject({ tab: 'manual', itemCount: 0 });
    t.lists[0].resolve(data);
    await flush();
    return t;
  }

  it('opens straight on the manual when asked, still asking main for the list, and the other tabs are one ← away', async () => {
    const t = await onManual();
    expect(t.lists).toHaveLength(1);
    expect(t.dump()).toEqual({ tab: 'manual', selectedIndex: 0, selectedId: 'walking', viewingId: null, itemCount: MANUAL_CHAPTER_IDS.length, error: null, scrollTop: 0 });
    t.press('ArrowLeft');
    expect(t.dump()).toMatchObject({ tab: 'plugins', selectedId: 'pl-lint' });
  });

  it('lists every chapter by title and summary, with the title and what the window is for on top', async () => {
    const t = await onManual();
    expect(t.text().slice(0, 3)).toEqual(['檔案櫃', ABOUT, `CLAUDE.md  技能  外掛技能  【使用說明】`]);
    expect(t.text().filter((l) => l.startsWith('▶ ') || l.startsWith('  '))).toEqual(MANUAL.map((c, i) => `${i === 0 ? '▶' : ' '} ${c.title} · ${c.summary}`));
    expect(t.text().at(-1)).toBe(CABINET_HINT);
  });

  it('Enter reads a chapter at once, never asking main, wrapped to the window; Esc goes back to the same row', async () => {
    const t = await onManual();
    t.press('ArrowDown');
    t.press('ArrowDown');
    t.press('Enter');
    const chapter = MANUAL[2];
    expect(t.reads).toHaveLength(0);
    expect(t.dump()).toMatchObject({ tab: 'manual', selectedId: chapter.id, viewingId: chapter.id, error: null, scrollTop: 0 });
    const shown = cabinetLines(t.shown.at(-1)!);
    expect(shown[0]).toEqual({ role: 'title', text: chapter.title });
    expect(shown.at(-1)).toEqual({ role: 'hint', text: '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單' });
    const body = shown.filter((l) => l.role === 'text').map((l) => l.text);
    expect(body).toEqual(wrapText(chapter.body, READ_COLS).slice(0, READ_ROWS));
    expect(shown.some((l) => l.role === 'path')).toBe(false);
    t.press('Escape');
    expect(t.dump()).toEqual({ tab: 'manual', selectedIndex: 2, selectedId: chapter.id, viewingId: null, itemCount: MANUAL_CHAPTER_IDS.length, error: null, scrollTop: 0 });
    t.press('Escape');
    expect(t.cabinet.isOpen).toBe(false);
  });

  it('a long chapter scrolls like a file', async () => {
    const t = await onManual();
    const longest = MANUAL.reduce((a, b) => (wrapText(a.body, READ_COLS).length >= wrapText(b.body, READ_COLS).length ? a : b));
    const total = wrapText(longest.body, READ_COLS).length;
    expect(total).toBeGreaterThan(READ_ROWS);
    for (let i = 0; i < MANUAL.indexOf(longest); i++) t.press('ArrowDown');
    t.press('Enter');
    t.press('PageDown');
    t.press('PageDown');
    t.press('PageDown');
    expect(t.dump()).toMatchObject({ viewingId: longest.id, scrollTop: total - READ_ROWS });
  });

  it('opened on the manual, it still shows the manual when main cannot list the files; the other tabs are empty', async () => {
    const t = setup();
    t.cabinet.open('manual');
    t.lists[0].reject(new Error('EACCES'));
    await flush();
    expect(t.dump()).toMatchObject({ tab: 'manual', selectedId: 'walking', itemCount: MANUAL_CHAPTER_IDS.length, error: null });
    t.press('Enter');
    expect(t.dump()).toMatchObject({ viewingId: 'walking' });
    t.press('Escape');
    t.press('ArrowLeft');
    expect(t.text()).toContain('這裡沒有檔案');
  });

  it('opened on another tab, a failed list still says so', async () => {
    const t = setup();
    t.cabinet.open();
    t.lists[0].reject(new Error('EACCES'));
    await flush();
    expect(t.dump()?.error).toMatch(/could not list the cabinet/);
  });

  it('the manual is there even when main lists no file at all', async () => {
    const t = await onManual({ items: [], projectName: null, warnings: [] });
    expect(t.dump()?.itemCount).toBe(MANUAL_CHAPTER_IDS.length);
    t.press('ArrowLeft');
    expect(t.text()).toContain('這裡沒有檔案');
  });
});

describe('FileCabinet: reading', () => {
  it('Enter on a file reads it by id: 讀取中…, then the title, its ~ path and the body', async () => {
    const t = await opened();
    t.press('ArrowDown');
    t.press('Enter');
    expect(t.reads.map((r) => r.id)).toEqual(['md-project']);
    expect(t.dump()).toMatchObject({ viewingId: 'md-project', selectedId: 'md-project', selectedIndex: 1, error: null, scrollTop: 0 });
    expect(t.text()).toContain('讀取中…');
    t.reads[0].reply.resolve({ ok: true, id: 'md-project', title: 'CLAUDE.md', content: '# Demo\r\n\r\n- tidy', truncated: false });
    await flush();
    expect(t.text()).toEqual(['CLAUDE.md', '~\\work\\demo\\CLAUDE.md', '# Demo', '', '- tidy', '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單']);
  });

  it('keys other than the scroll and back keys do nothing while reading', async () => {
    const t = await reading('short');
    t.press('Enter');
    t.press('ArrowRight');
    expect(t.reads).toHaveLength(1);
    expect(t.dump()).toMatchObject({ tab: 'skills', viewingId: 'sk-review' });
  });

  it('drops a read that comes back after going back to the list, or after a newer read', async () => {
    const t = await opened();
    t.press('Enter');
    t.press('Backspace');
    t.press('ArrowDown');
    t.press('Enter');
    t.reads[0].reply.resolve({ ok: true, id: 'md-global', title: 'CLAUDE.md', content: 'OLD BODY', truncated: false });
    await flush();
    expect(t.text()).toContain('讀取中…');
    t.reads[1].reply.resolve({ ok: true, id: 'md-project', title: 'CLAUDE.md', content: 'NEW BODY', truncated: false });
    await flush();
    expect(t.text()).toContain('NEW BODY');
    expect(t.text()).not.toContain('OLD BODY');
    t.press('Escape');
    t.press('Escape');
    t.cabinet.open();
    t.lists[1].resolve(DATA);
    await flush();
    t.press('Enter');
    t.press('Escape');
    t.press('Escape');
    t.reads[2].reply.resolve({ ok: true, id: 'md-global', title: 'CLAUDE.md', content: 'LATE', truncated: false });
    await flush();
    expect(t.dump()).toBeNull();
  });

  it('Enter on a plugin skill never reads: only its name and description, and why', async () => {
    const t = await opened();
    t.press('ArrowRight');
    t.press('ArrowRight');
    t.press('Enter');
    expect(t.reads).toHaveLength(0);
    expect(t.dump()).toMatchObject({ tab: 'plugins', viewingId: 'pl-lint', error: null });
    expect(t.text()).toEqual(['demo-lint', 'demo-toolkit', 'Lints a pretend file.', '外掛技能只顯示名稱和說明', '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單']);
  });

  it("a plugin skill's long or multi-line description wraps to the window and scrolls like a file, still never read", async () => {
    const many = Array.from({ length: 40 }, (_, i) => `part ${i + 1} of a long plugin description`).join('\n');
    const wide = 'w'.repeat(READ_COLS * 2);
    const t = await opened({ ...DATA, items: [{ id: 'pl-long', tab: 'plugins', plugin: 'demo-toolkit', name: 'demo-long', description: `${wide}\n${many}` }] });
    t.press('ArrowRight');
    t.press('ArrowRight');
    t.press('Enter');
    const body = () => cabinetLines(t.shown.at(-1)!).filter((l) => l.role === 'text').map((l) => l.text);
    expect(body()).toHaveLength(READ_ROWS);
    expect(body().slice(0, 3)).toEqual(['w'.repeat(READ_COLS), 'w'.repeat(READ_COLS), 'part 1 of a long plugin description']);
    t.press('PageDown');
    expect(t.dump()?.scrollTop).toBe(READ_ROWS);
    expect(body()[0]).toBe('part 17 of a long plugin description');
    expect(t.reads).toHaveLength(0);
  });

  it('a row, and a title, stay one line when a name or description holds line breaks or tabs', async () => {
    const t = await opened({ ...DATA, items: [{ id: 'sk-multi', tab: 'skills', scope: 'global', name: 'demo\tmulti', description: 'First line.\nSecond  line.\r\n', displayPath: '~\\m' }] });
    t.press('ArrowRight');
    expect(t.text()[4]).toBe('▶ 全域 · demo multi · First line. Second line.');
    t.press('Enter');
    expect(t.text()[0]).toBe('demo multi');
  });

  it('only a page with text offers the scroll keys; a page that loads or failed offers only the way back', async () => {
    const t = await opened();
    t.press('Enter');
    expect(t.text().at(-1)).toBe('Esc 或 Backspace 回清單');
    t.reads[0].reply.resolve({ ok: false, error: 'the file could not be read' });
    await flush();
    expect(t.text().at(-1)).toBe('Esc 或 Backspace 回清單');
  });

  it('Escape or Backspace goes back to the list with the same row selected', async () => {
    for (const back of ['Escape', 'Backspace']) {
      const t = await opened();
      t.press('ArrowRight');
      t.press('ArrowDown');
      t.press('Enter');
      t.reads[0].reply.resolve({ ok: true, id: 'sk-deploy', title: 'demo-deploy', content: lines(40), truncated: false });
      await flush();
      t.press('PageDown');
      t.press(back);
      expect(t.cabinet.isOpen).toBe(true);
      expect(t.dump()).toEqual({ tab: 'skills', selectedIndex: 1, selectedId: 'sk-deploy', viewingId: null, itemCount: 2, error: null, scrollTop: 0 });
      expect(t.text()).toContain('▶ 專案 · demo-deploy');
    }
  });

  it('Backspace on the list does nothing; Escape on it closes', async () => {
    const t = await opened();
    t.press('Backspace');
    expect(t.cabinet.isOpen).toBe(true);
    t.press('Escape');
    expect(t.cabinet.isOpen).toBe(false);
  });

  it('↑/↓ scroll a line and PageUp/PageDown a page, stopping at either end', async () => {
    const t = await reading(lines(50));
    const shownLines = () => t.text().filter((l) => l.startsWith('line '));
    expect(shownLines()).toHaveLength(READ_ROWS);
    expect(shownLines()[0]).toBe('line 1');
    t.press('ArrowUp');
    expect(t.dump()?.scrollTop).toBe(0);
    t.press('ArrowDown');
    expect(t.dump()?.scrollTop).toBe(1);
    expect(shownLines()[0]).toBe('line 2');
    t.press('PageDown');
    expect(t.dump()?.scrollTop).toBe(1 + READ_ROWS);
    t.press('PageDown');
    t.press('PageDown', { repeat: true });
    expect(t.dump()?.scrollTop).toBe(50 - READ_ROWS);
    expect(shownLines().at(-1)).toBe('line 50');
    t.press('ArrowDown');
    expect(t.dump()?.scrollTop).toBe(50 - READ_ROWS);
    t.press('PageUp');
    expect(t.dump()?.scrollTop).toBe(50 - 2 * READ_ROWS);
    t.press('PageUp');
    expect(t.dump()?.scrollTop).toBe(0);
  });

  it('a short file does not scroll', async () => {
    const t = await reading(lines(3));
    t.press('PageDown');
    t.press('ArrowDown');
    expect(t.dump()?.scrollTop).toBe(0);
  });

  it('a truncated file adds the 256 KB note', async () => {
    const t = await reading('big', true);
    expect(t.text()).toContain('檔案太大，只顯示前 256 KB');
    const t2 = await reading('small');
    expect(t2.text()).not.toContain('檔案太大，只顯示前 256 KB');
  });

  it('a read error shows in plain words, keeps the raw reason in the dump, and Backspace still goes back', async () => {
    const t = await opened();
    t.press('Enter');
    t.reads[0].reply.resolve({ ok: false, error: 'the file could not be read' });
    await flush();
    expect(t.text()).toContain('讀不到這個檔案');
    expect(t.text().join('\n')).not.toContain('could not');
    expect(t.dump()).toMatchObject({ viewingId: 'md-global', error: 'the file could not be read' });
    t.press('Backspace');
    expect(t.dump()).toMatchObject({ viewingId: null, error: null, selectedId: 'md-global' });
  });

  it('a rejected read says it could not read, with the reason in the dump only', async () => {
    const t = await opened();
    t.press('Enter');
    t.reads[0].reply.reject(new Error('ipc broke'));
    await flush();
    expect(t.text()).toContain('讀不到這個檔案');
    expect(t.text().join('\n')).not.toContain('ipc broke');
    expect(t.dump()?.error).toContain('ipc broke');
  });
});

describe('wrapText', () => {
  it('splits lines on LF or CRLF and keeps empty lines', () => {
    expect(wrapText('a\r\n\nb\n', 10)).toEqual(['a', '', 'b', '']);
  });

  it('wraps a long line at the column count, a CJK character counting two', () => {
    expect(wrapText('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    expect(wrapText('一二三四五', 4)).toEqual(['一二', '三四', '五']);
    expect(wrapText('ab一二', 4)).toEqual(['ab一', '二']);
  });

  it('breaks between words, keeping a word, a path or a command whole when it fits on the next line', () => {
    expect(wrapText('run npm test', 9)).toEqual(['run npm ', 'test']);
    expect(wrapText('用 ~/.claude/settings.json', 16)).toEqual(['用 ', '~/.claude/settin', 'gs.json']);
    expect(wrapText('改看 agy 的額度', 8)).toEqual(['改看 agy', '的額度']);
  });

  it('never starts a line with a closing mark: the character before it goes down too', () => {
    expect(wrapText('一二三。', 6)).toEqual(['一二', '三。']);
    expect(wrapText('共用 agy，', 7)).toEqual(['共用 ', 'agy，']);
    expect(wrapText('。。。。', 4)).toEqual(['。', '。', '。。']);
  });

  it('turns a tab into spaces, and every line fits READ_COLS', () => {
    expect(wrapText('\tx', 10)).toEqual(['    x']);
    for (const line of wrapText('字'.repeat(200) + 'x'.repeat(200), READ_COLS)) expect([...line].reduce((n, ch) => n + (ch === 'x' ? 1 : 2), 0)).toBeLessThanOrEqual(READ_COLS);
  });
});

describe('a click outside the cabinet (12/10 第 8 點)', () => {
  it('closes it from a file being read, and from the list', async () => {
    const t = await reading(lines(3));
    expect(dismiss(t.cabinet)).toBe(true);
    expect(t.cabinet.isOpen).toBe(false);
    const list = await opened();
    expect(dismiss(list.cabinet)).toBe(true);
  });
});
