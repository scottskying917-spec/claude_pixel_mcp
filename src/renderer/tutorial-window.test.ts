import { describe, expect, it } from 'vitest';
import { TUTORIAL_PAGE_IDS, TUTORIAL_PAGES } from '../shared/tutorial.ts';
import { dismiss } from './click-outside.ts';
import type { KeyInput } from './model-switch-menu.ts';
import { TutorialWindow, openAtStart, tutorialKeyAction, tutorialView, type TutorialState } from './tutorial-window.ts';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, code: '', repeat: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });
const LAST = TUTORIAL_PAGE_IDS.length;

function tutorial() {
  const shown: TutorialState[] = [];
  let manuals = 0;
  const win = new TutorialWindow(
    (state) => shown.push(state),
    () => manuals++,
  );
  const press = (k: string, extra?: Partial<KeyInput>) => win.handleKey(key(k, extra));
  return { win, press, shown, page: () => win.dump()?.page ?? null, manuals: () => manuals };
}

describe('TutorialWindow', () => {
  it('opens on the first page, its picture named after it', () => {
    const t = tutorial();
    expect(t.win.isOpen).toBe(false);
    expect(t.win.dump()).toBeNull();
    t.win.open();
    expect(t.win.dump()).toEqual({ page: 1, pages: LAST, id: 'welcome', image: 'tutorial/01-welcome.png' });
  });

  it('turns pages with ← and →, and stops at both ends', () => {
    const t = tutorial();
    t.win.open();
    t.press('ArrowLeft');
    expect(t.page()).toBe(1);
    t.press('ArrowRight');
    t.press('ArrowRight');
    expect(t.win.dump()).toMatchObject({ page: 3, id: 'status', image: 'tutorial/03-status.png' });
    t.press('ArrowLeft');
    expect(t.page()).toBe(2);
    for (let i = 0; i < LAST + 3; i++) t.press('ArrowRight');
    expect(t.win.dump()).toMatchObject({ page: LAST, id: 'console' });
    expect(t.win.isOpen).toBe(true);
  });

  it('a held arrow turns one page, and a modifier or another key turns none', () => {
    const t = tutorial();
    t.win.open();
    t.press('ArrowRight');
    t.press('ArrowRight', { repeat: true });
    t.press('ArrowRight', { ctrlKey: true });
    t.press('ArrowDown');
    t.press('a');
    expect(t.page()).toBe(2);
  });

  it('reads the arrows by code too, with an IME on', () => {
    const t = tutorial();
    t.win.open();
    t.press('Process', { code: 'ArrowRight' });
    expect(t.page()).toBe(2);
  });

  it('Enter goes on a page; on the last it closes and opens the full manual, once', () => {
    const t = tutorial();
    t.win.open();
    t.press('Enter');
    expect(t.page()).toBe(2);
    for (let i = 2; i < LAST; i++) t.press(' ');
    expect(t.page()).toBe(LAST);
    expect(t.manuals()).toBe(0);
    t.press('Enter');
    expect(t.win.isOpen).toBe(false);
    expect(t.manuals()).toBe(1);
    t.press('Enter');
    expect(t.manuals()).toBe(1);
  });

  it('Escape closes it on any page, opening nothing', () => {
    for (const page of [1, 4, LAST]) {
      const t = tutorial();
      t.win.open();
      for (let i = 1; i < page; i++) t.press('ArrowRight');
      t.press('Escape');
      expect(t.win.isOpen).toBe(false);
      expect(t.shown.at(-1)).toEqual({ kind: 'closed' });
      expect(t.manuals()).toBe(0);
    }
  });

  it('opens again on the first page', () => {
    const t = tutorial();
    t.win.open();
    t.press('ArrowRight');
    t.press('Escape');
    t.win.open();
    expect(t.page()).toBe(1);
  });

  it('a click outside closes it (12/10 第 8 點), opening nothing', () => {
    const t = tutorial();
    t.win.open();
    t.press('ArrowRight');
    expect(dismiss(t.win)).toBe(true);
    expect(t.manuals()).toBe(0);
  });
});

describe('tutorialView', () => {
  it('shows nothing while closed', () => {
    expect(tutorialView({ kind: 'closed' })).toBeNull();
  });

  it("shows the page's title, picture and lines, where it is, and the keys; the last page offers the full manual", () => {
    expect(tutorialView({ kind: 'open', page: 1 })).toEqual({
      title: '新手教學 · 走路',
      image: 'tutorial/02-walking.png',
      alt: '人走向下方的終端機',
      lines: ['方向鍵走路，按住不放就一直走。', '用滑鼠點地板或東西，會走過去並打開它。'],
      footer: `2 / ${LAST}　←→ 換頁 · Enter 下一頁 · Esc 關閉`,
    });
    expect(tutorialView({ kind: 'open', page: LAST - 1 })?.footer).toBe(`${LAST} / ${LAST}　← 上一頁 · Enter 打開完整使用說明 · Esc 關閉`);
  });

  it('every page has a title, a picture of its own, words for it, and one or two short lines', () => {
    const width = (text: string) => [...text].reduce((n, ch) => n + (ch.codePointAt(0)! >= 0x1100 ? 2 : 1), 0);
    const views = TUTORIAL_PAGES.map((_, page) => tutorialView({ kind: 'open', page })!);
    expect(new Set(views.map((v) => v.image)).size).toBe(LAST);
    for (const v of views) {
      expect(v.title).not.toBe('新手教學 · ');
      expect(v.alt.trim()).not.toBe('');
      expect(v.lines.length).toBeGreaterThanOrEqual(1);
      expect(v.lines.length).toBeLessThanOrEqual(2);
      // About thirty CJK characters at most, so a line fits the window's width.
      for (const line of v.lines) expect(width(line), line).toBeLessThanOrEqual(60);
    }
  });
});

describe('tutorialKeyAction', () => {
  it('maps the arrows, Enter or Space, and Escape; nothing else', () => {
    expect(['ArrowLeft', 'ArrowRight', 'Enter', ' ', 'Escape', 'ArrowUp', 'm'].map((k) => tutorialKeyAction(key(k)))).toEqual(['prev', 'next', 'confirm', 'confirm', 'close', null, null]);
  });
});

describe('openAtStart', () => {
  function start(setupPrompt: boolean, tutorialSeen: boolean, opens = true, setupOpens = true) {
    const opened: string[] = [];
    let marked = 0;
    const at = openAtStart(
      { setupPrompt, tutorialSeen },
      {
        setup: () => (opened.push('setup'), setupOpens),
        tutorial: () => (opened.push('tutorial'), opens),
      },
      () => marked++,
    );
    return { at, opened, marked: () => marked };
  }

  it('the first start opens the tutorial once, and remembers it', () => {
    const t = start(false, false);
    expect(t.opened).toEqual(['tutorial']);
    expect(t.marked()).toBe(1);
    t.at.setupClosed();
    expect(t.opened).toEqual(['tutorial']);
    expect(t.marked()).toBe(1);
  });

  it('with the setup window opening by itself, the tutorial waits until it closes, then opens once', () => {
    const t = start(true, false);
    expect(t.opened).toEqual(['setup']);
    expect(t.marked()).toBe(0);
    t.at.setupClosed();
    expect(t.opened).toEqual(['setup', 'tutorial']);
    t.at.setupClosed();
    expect(t.opened).toEqual(['setup', 'tutorial']);
    expect(t.marked()).toBe(1);
  });

  it('a setup window that could not open is not waited for: the tutorial tries at once (審查 F3)', () => {
    const t = start(true, false, true, false);
    expect(t.opened).toEqual(['setup', 'tutorial']);
    expect(t.marked()).toBe(1);
    t.at.setupClosed();
    expect(t.opened).toEqual(['setup', 'tutorial']);
  });

  it('a start after the tutorial was seen opens only what main asks for', () => {
    for (const prompt of [false, true]) {
      const t = start(prompt, true);
      t.at.setupClosed();
      expect(t.opened).toEqual(prompt ? ['setup'] : []);
      expect(t.marked()).toBe(0);
    }
  });

  it('a tutorial that could not open (another window was open) is not remembered as seen', () => {
    const t = start(false, false, false);
    expect(t.opened).toEqual(['tutorial']);
    expect(t.marked()).toBe(0);
  });
});
