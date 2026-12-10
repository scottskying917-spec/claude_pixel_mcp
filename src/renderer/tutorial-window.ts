/**
 * The tutorial window (12/10 第 7 點): one picture a page with at most two lines under it. ←→ turn the page, Enter goes
 * on, Escape closes; on the last page Enter opens the full manual in the file cabinet. Like the other windows it never
 * takes focus or the mouse, so the scene's single keydown handler feeds it every key while it is open. It asks main
 * for nothing: the pages are fixed, and the pictures ship with the app.
 */
import { TUTORIAL_IMAGE, TUTORIAL_PAGES, tutorialImage, type TutorialPage } from '../shared/tutorial.ts';
import type { TutorialDump } from '../shared/types.ts';
import { hasModifier, isConfirm, type KeyInput } from './model-switch-menu.ts';

export type TutorialAction = 'prev' | 'next' | 'confirm' | 'close';

/** `page` counts from 0. */
export type TutorialState = { kind: 'closed' } | { kind: 'open'; page: number };

export const TUTORIAL_TEXT = {
  title: '新手教學',
  keys: '←→ 換頁 · Enter 下一頁 · Esc 關閉',
  lastKeys: '← 上一頁 · Enter 打開完整使用說明 · Esc 關閉',
} as const;

// A Map, so no key can find a prototype entry. `code` catches the key with a Chinese IME on, where `key` reads `Process`.
const TURNS: ReadonlyMap<string, TutorialAction> = new Map([
  ['ArrowLeft', 'prev'],
  ['ArrowRight', 'next'],
]);

/** One press each: a held arrow turns one page, never a run of them. */
export function tutorialKeyAction(e: KeyInput): TutorialAction | null {
  if (hasModifier(e) || e.repeat) return null;
  const turn = TURNS.get(e.key) ?? TURNS.get(e.code);
  if (turn) return turn;
  if (isConfirm(e)) return 'confirm';
  if (e.key === 'Escape' || e.code === 'Escape') return 'close';
  return null;
}

const LAST = TUTORIAL_PAGES.length - 1;

/** The state after `action`; `manual` is set when it opens the full manual. */
function reduce(state: TutorialState, action: TutorialAction): { state: TutorialState; manual: boolean } {
  if (state.kind === 'closed') return { state, manual: false };
  const to = (page: number) => ({ state: page === state.page ? state : { kind: 'open' as const, page }, manual: false });
  switch (action) {
    case 'prev':
      return to(Math.max(0, state.page - 1));
    case 'next':
      return to(Math.min(LAST, state.page + 1));
    case 'confirm':
      return state.page === LAST ? { state: { kind: 'closed' }, manual: true } : to(state.page + 1);
    case 'close':
      return { state: { kind: 'closed' }, manual: false };
  }
}

/** Runs the window; `show` gets every new state, and `openManual` runs once Enter on the last page closed it. */
export class TutorialWindow {
  private readonly show: (state: TutorialState) => void;
  private readonly openManual: () => void;
  private state: TutorialState = { kind: 'closed' };

  constructor(show: (state: TutorialState) => void, openManual: () => void) {
    this.show = show;
    this.openManual = openManual;
  }

  get isOpen(): boolean {
    return this.state.kind !== 'closed';
  }

  /** What `state()` reports: null while closed. */
  dump(): TutorialDump | null {
    if (this.state.kind === 'closed') return null;
    const { id } = TUTORIAL_PAGES[this.state.page];
    return { page: this.state.page + 1, pages: TUTORIAL_PAGES.length, id, image: tutorialImage(id) };
  }

  /** Opens on the first page. */
  open(): void {
    if (this.isOpen) return;
    this.set({ kind: 'open', page: 0 });
  }

  handleKey(e: KeyInput): void {
    const action = tutorialKeyAction(e);
    if (action === null) return;
    const { state, manual } = reduce(this.state, action);
    this.set(state);
    if (manual) this.openManual();
  }

  private set(state: TutorialState): void {
    if (state === this.state) return;
    this.state = state;
    this.show(state);
  }
}

/** What the window shows: the page's title, picture and lines, and where it is with its keys. */
export interface TutorialView {
  title: string;
  image: string;
  alt: string;
  lines: TutorialPage['lines'];
  footer: string;
}

export function tutorialView(state: TutorialState): TutorialView | null {
  if (state.kind === 'closed') return null;
  const page = TUTORIAL_PAGES[state.page];
  const keys = state.page === LAST ? TUTORIAL_TEXT.lastKeys : TUTORIAL_TEXT.keys;
  return { title: `${TUTORIAL_TEXT.title} · ${page.title}`, image: tutorialImage(page.id), alt: page.alt, lines: page.lines, footer: `${state.page + 1} / ${TUTORIAL_PAGES.length}　${keys}` };
}

/** Hidden while closed; else the title, the picture, its lines and the footer, all text set with `textContent`. */
export function renderTutorial(el: HTMLElement, view: TutorialView | null): void {
  el.hidden = view === null;
  if (view === null) return el.replaceChildren();
  const line = (className: string, text: string) => {
    const div = document.createElement('div');
    div.className = className;
    div.textContent = text;
    return div;
  };
  const img = document.createElement('img');
  img.alt = view.alt;
  img.width = TUTORIAL_IMAGE.width;
  img.height = TUTORIAL_IMAGE.height;
  // A picture that does not load leaves a box of its size saying what it shows, so the lines stay put (審查 F5).
  img.addEventListener('error', () => img.replaceWith(line('missing', view.alt)), { once: true });
  img.src = `./${view.image}`;
  el.replaceChildren(line('title', view.title), img, ...view.lines.map((text) => line('line', text)), line('hint', view.footer));
}

/**
 * What a start opens by itself: the setup window when main asks for it, and the tutorial until it has been seen, once
 * the setup window has closed when that one opened. A setup window that could not open (another window was open) is
 * not waited for (審查 F3). The tutorial opens at most once; `markSeen` runs when it did. Returns what the setup
 * window's closing calls.
 */
export function openAtStart(
  { setupPrompt, tutorialSeen }: { setupPrompt: boolean; tutorialSeen: boolean },
  open: { setup(): boolean; tutorial(): boolean },
  markSeen: () => void,
): { setupClosed(): void } {
  let waiting = !tutorialSeen;
  const tutorial = () => {
    if (!waiting) return;
    waiting = false;
    if (open.tutorial()) markSeen();
  };
  if (!(setupPrompt && open.setup())) tutorial();
  return { setupClosed: tutorial };
}
