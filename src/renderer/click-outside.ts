/**
 * A left click outside the open window closes it (12/10 第 8 點), as Escape pressed until it closes would: the menu
 * from its conversation step, the setup window from its confirm step. A window that is busy (a switch, a terminal
 * opening, a write) ignores Escape, so it stays. The click does nothing else, inside the window or out: no walk, no tab,
 * no banner. A click that only brings the office window back to the front does nothing at all. Inside, a click on a
 * line that stands for a row (`data-row`, the menu's since 12/11 第 3 點) hands it to the window's `choose`.
 */
import type { KeyInput } from './model-switch-menu.ts';

/** What the click needs of a window: whether it is open, its keys, and a click on one of its rows if it takes one. */
export interface Dismissable {
  readonly isOpen: boolean;
  handleKey(e: KeyInput): void;
  choose?(row: number, enter: boolean): void;
}

const ESCAPE: KeyInput = { key: 'Escape', code: 'Escape', repeat: false, ctrlKey: false, altKey: false, metaKey: false };

/** The deepest window, the menu's conversation step, takes three Escapes to close. */
const MOST_STEPS = 4;

/** Presses Escape until `window` closes; false when it stays open (busy). */
export function dismiss(window: Dismissable): boolean {
  for (let i = 0; i < MOST_STEPS && window.isOpen; i++) window.handleKey(ESCAPE);
  return !window.isOpen;
}

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;

/** Whether the point lies on `box`, its border included. */
export const inBox = (box: Box, x: number, y: number): boolean => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

/** A window and the element it draws in: the file cabinet's manual draws in the cabinet's. */
export type WindowBox = readonly [Dismissable, HTMLElement];

/**
 * Every one of the scene's windows with the element it draws in (審查 F4): the scene's list is the one list of windows,
 * so a window added there without a box here fails at start instead of never closing on a click outside.
 */
export function windowBoxes(windows: readonly Dismissable[], elements: ReadonlyMap<Dismissable, HTMLElement>): WindowBox[] {
  return windows.map((w, i) => {
    const el = elements.get(w);
    if (el === undefined) throw new Error(`window ${i} of the scene has no element for a click outside`);
    return [w, el] as const;
  });
}

/**
 * What a left click at `x`, `y` does: nothing of its own with no window open or the office not focused (`pass`), else
 * it is swallowed, and outside the open window's box it closes it first (`closed`, or `kept` when it is busy).
 */
export function clickOutside(boxes: readonly WindowBox[], focused: boolean, x: number, y: number): 'pass' | 'inside' | 'closed' | 'kept' {
  const open = boxes.find(([w]) => w.isOpen);
  if (open === undefined || !focused) return 'pass';
  const [window, el] = open;
  if (!inBox(el.getBoundingClientRect(), x, y)) return dismiss(window) ? 'closed' : 'kept';
  const line = rowAt(el, x, y);
  if (line && window.choose) window.choose(Number(line.dataset.row), line.dataset.enter === 'true');
  return 'inside';
}

/** The line of `el` at `x`, `y` that stands for a row, if any. */
function rowAt(el: HTMLElement, x: number, y: number): HTMLElement | undefined {
  for (const child of Array.from(el.children) as HTMLElement[]) {
    if (child.dataset?.row !== undefined && inBox(child.getBoundingClientRect(), x, y)) return child;
  }
  return undefined;
}

/**
 * Listens on `target` before anything under it: a left click a window takes (`clickOutside` other than `pass`) never
 * reaches the scene, a tab or a banner. Its `mousedown`, `mouseup` and `click` follow the pointer event and are
 * swallowed with it: Phaser walks on `mousedown`, the tabs and banners act on `click`.
 */
export function listenForClickOutside(target: Pick<Window, 'addEventListener'>, boxes: readonly WindowBox[], focused: () => boolean): void {
  /**
   * Set by a swallowed pointerdown, for the rest of that one click only (審查 F2): its `click` ends it, and with none
   * (the button let go somewhere else) the task after its `mouseup` does, so a later click with no pointerdown of its
   * own is never taken for its tail.
   */
  let swallowing = false;
  const stop = () => (swallowing = false);
  // Immediate: no other listener on `target` itself gets it either.
  const swallow = (event: Event) => {
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  const capture = { capture: true };
  target.addEventListener(
    'pointerdown',
    (event) => {
      swallowing = event.button === 0 && clickOutside(boxes, focused(), event.clientX, event.clientY) !== 'pass';
      if (swallowing) swallow(event);
    },
    capture,
  );
  target.addEventListener('mousedown', (event) => swallowing && swallow(event), capture);
  target.addEventListener(
    'mouseup',
    (event) => {
      if (!swallowing) return;
      swallow(event);
      setTimeout(stop, 0);
    },
    capture,
  );
  target.addEventListener(
    'click',
    (event) => {
      if (!swallowing) return;
      swallow(event);
      stop();
    },
    capture,
  );
}
