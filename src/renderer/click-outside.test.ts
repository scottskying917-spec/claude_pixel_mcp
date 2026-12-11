import { describe, expect, it } from 'vitest';
import { clickOutside, dismiss, inBox, listenForClickOutside, windowBoxes, type Dismissable, type WindowBox } from './click-outside.ts';
import type { KeyInput } from './model-switch-menu.ts';

/** A window that closes after `steps` Escapes, or never while `busy`; it records every key it gets. */
function fakeWindow(steps = 1, busy = false) {
  let left = steps;
  const keys: string[] = [];
  const w: Dismissable & { keys: string[]; open: () => void } = {
    get isOpen() {
      return left > 0;
    },
    handleKey(e: KeyInput) {
      keys.push(e.key);
      if (e.key === 'Escape' && !busy && left > 0) left--;
    },
    keys,
    open: () => (left = steps),
  };
  return w;
}

type Rect = { left: number; top: number; right: number; bottom: number };
/** An element with box `r` and the lines `children`, each with its own box and `data-*`. */
const element = (r: Rect, children: HTMLElement[] = []) => ({ getBoundingClientRect: () => r, children, dataset: {} }) as unknown as HTMLElement;
const line = (top: number, dataset: Record<string, string> = {}) => ({ getBoundingClientRect: () => ({ left: 100, top, right: 300, bottom: top + 20 }), dataset }) as unknown as HTMLElement;
/** An element whose box is 100 to 300 across and 50 to 150 down. */
const box = element({ left: 100, top: 50, right: 300, bottom: 150 });

describe('dismiss', () => {
  it('presses Escape until the window closes, and no more', () => {
    for (const steps of [1, 3]) {
      const w = fakeWindow(steps);
      expect(dismiss(w)).toBe(true);
      expect(w.keys).toEqual(Array(steps).fill('Escape'));
    }
  });

  it('a busy window stays open, and so reports', () => {
    const w = fakeWindow(1, true);
    expect(dismiss(w)).toBe(false);
    expect(w.isOpen).toBe(true);
  });

  it('a closed window gets no key', () => {
    const w = fakeWindow(0);
    expect(dismiss(w)).toBe(true);
    expect(w.keys).toEqual([]);
  });
});

describe('inBox', () => {
  it('takes the border as inside', () => {
    const r = { left: 100, top: 50, right: 300, bottom: 150 };
    expect([inBox(r, 100, 50), inBox(r, 300, 150), inBox(r, 200, 100)]).toEqual([true, true, true]);
    expect([inBox(r, 99, 100), inBox(r, 301, 100), inBox(r, 200, 49), inBox(r, 200, 151)]).toEqual([false, false, false, false]);
  });
});

describe('clickOutside', () => {
  it('passes with no window open, or with the office not focused', () => {
    const closed = fakeWindow(0);
    expect(clickOutside([[closed, box]], true, 10, 10)).toBe('pass');
    const open = fakeWindow();
    expect(clickOutside([[open, box]], false, 10, 10)).toBe('pass');
    expect(open.isOpen).toBe(true);
  });

  it('a click in the open window\'s box does nothing to it; one outside closes it', () => {
    const w = fakeWindow();
    const boxes: WindowBox[] = [[fakeWindow(0), box], [w, box]];
    expect(clickOutside(boxes, true, 200, 100)).toBe('inside');
    expect(w.isOpen).toBe(true);
    expect(clickOutside(boxes, true, 20, 100)).toBe('closed');
    expect(w.isOpen).toBe(false);
  });

  it('a busy window is kept', () => {
    const w = fakeWindow(1, true);
    expect(clickOutside([[w, box]], true, 20, 100)).toBe('kept');
    expect(w.isOpen).toBe(true);
  });

  it("a click on a line that stands for a row hands its row to the window's choose (12/11 第 3 點); any other line, or a window with no choose, gets nothing", () => {
    const menu = element({ left: 100, top: 50, right: 300, bottom: 150 }, [line(50), line(70, { row: '0', enter: 'true' }), line(90, { row: '3', enter: 'false' })]);
    const chosen: [number, boolean][] = [];
    const w = Object.assign(fakeWindow(), { choose: (row: number, enter: boolean) => chosen.push([row, enter]) });
    expect(clickOutside([[w, menu]], true, 200, 60)).toBe('inside');
    expect(clickOutside([[w, menu]], true, 200, 80)).toBe('inside');
    expect(clickOutside([[w, menu]], true, 200, 100)).toBe('inside');
    expect(clickOutside([[w, menu]], true, 200, 140)).toBe('inside');
    expect(chosen).toEqual([
      [0, true],
      [3, false],
    ]);
    expect(w.keys).toEqual([]);
    const plain = fakeWindow();
    expect(clickOutside([[plain, menu]], true, 200, 80)).toBe('inside');
    expect(plain.isOpen).toBe(true);
  });
});

describe('listenForClickOutside', () => {
  /** A pointer event as the page gets it, with a record of what was done to it. */
  function mouse(type: string, x: number, y: number, button = 0) {
    const e = new Event(type, { cancelable: true });
    Object.assign(e, { clientX: x, clientY: y, button });
    return e;
  }
  /** Dispatches a whole left click at `x`, `y` on `target`, and says which of its events reached a listener after the capture one. */
  function click(target: EventTarget, x: number, y: number, button = 0): string[] {
    const reached: string[] = [];
    const types = ['pointerdown', 'mousedown', 'mouseup', 'click'];
    for (const type of types) target.addEventListener(type, () => reached.push(type));
    for (const type of types) target.dispatchEvent(mouse(type, x, y, button));
    return reached;
  }

  it('swallows the whole click that closes a window, and lets a click with no window through', () => {
    const target = new EventTarget();
    const w = fakeWindow();
    listenForClickOutside(target as unknown as Window, [[w, box]], () => true);
    expect(click(target, 20, 100)).toEqual([]);
    expect(w.isOpen).toBe(false);
    // The next click on the same target, with no window open, goes through whole.
    expect(click(target, 20, 100)).toEqual(['pointerdown', 'mousedown', 'mouseup', 'click']);
  });

  it('pairs each window of the scene with its element, and stops on a window with none (審查 F4)', () => {
    const a = fakeWindow();
    const b = fakeWindow();
    expect(windowBoxes([a, b], new Map([[a, box], [b, box]]))).toEqual([[a, box], [b, box]]);
    expect(() => windowBoxes([a, b], new Map([[a, box]]))).toThrow(/window 1/);
  });

  it('swallows only the one click: a click with no pointerdown of its own after it goes through (審查 F2)', async () => {
    const target = new EventTarget();
    const w = fakeWindow();
    listenForClickOutside(target as unknown as Window, [[w, box]], () => true);
    expect(click(target, 20, 100)).toEqual([]);
    // A click a key or a script makes: no pointerdown before it.
    const reached: string[] = [];
    target.addEventListener('click', () => reached.push('click'));
    target.dispatchEvent(mouse('click', 20, 100, 0));
    expect(reached).toEqual(['click']);
    // A button let go outside the office: no click comes, and the task after the mouseup ends the swallowing.
    w.open();
    const lost: string[] = [];
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) target.addEventListener(type, () => lost.push(type));
    for (const type of ['pointerdown', 'mousedown', 'mouseup']) target.dispatchEvent(mouse(type, 20, 100, 0));
    expect(lost).toEqual([]);
    await new Promise((done) => setTimeout(done, 0));
    target.dispatchEvent(mouse('click', 20, 100, 0));
    expect(lost).toEqual(['click']);
  });

  it('swallows a click inside the window or on a busy one, and leaves the right button and an unfocused office alone', () => {
    const target = new EventTarget();
    const w = fakeWindow(1, true);
    let focused = true;
    listenForClickOutside(target as unknown as Window, [[w, box]], () => focused);
    expect(click(target, 200, 100)).toEqual([]);
    expect(click(target, 20, 100)).toEqual([]);
    expect(click(target, 20, 100, 2)).toEqual(['pointerdown', 'mousedown', 'mouseup', 'click']);
    focused = false;
    expect(click(target, 20, 100)).toEqual(['pointerdown', 'mousedown', 'mouseup', 'click']);
    expect(w.isOpen).toBe(true);
  });
});
