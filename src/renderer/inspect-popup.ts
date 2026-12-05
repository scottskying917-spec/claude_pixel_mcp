/**
 * The semi-transparent inspect card over the canvas. It never takes focus or the mouse, and it is built with
 * `textContent` only: its plain task text comes from descriptions in hook payloads.
 */
import { TILE_SIZE } from '../shared/office.ts';
import type { PopupDump, Tile } from '../shared/types.ts';
import { popupLines } from './visuals.ts';

const MARGIN = 8;

export class InspectPopup {
  private readonly el: HTMLElement;
  private readonly zoom: number;
  private shown = '';

  constructor(el: HTMLElement, zoom: number) {
    this.el = el;
    this.zoom = zoom;
  }

  /** Shows `popup` for the creature at `seat`, below the tile in front of its desk. */
  show(popup: PopupDump, name: string, seat: Tile): void {
    const lines = popupLines(popup, name);
    const key = [`${seat.x},${seat.y}`, ...lines].join('\n');
    if (key === this.shown) return;
    this.shown = key;
    this.el.replaceChildren(
      ...lines.map((line) => {
        const div = document.createElement('div');
        div.textContent = line;
        return div;
      }),
    );
    this.el.hidden = false;
    // Measured at the left edge, where nothing squeezes its width.
    this.el.style.left = '0px';
    // Under the tile in front of the desk, so it never covers a creature or the player standing there.
    const pageWidth = this.el.parentElement!.clientWidth;
    const centerX = (seat.x + 0.5) * TILE_SIZE * this.zoom;
    const left = Math.min(Math.max(MARGIN, centerX - this.el.offsetWidth / 2), pageWidth - this.el.offsetWidth - MARGIN);
    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${(seat.y + 3) * TILE_SIZE * this.zoom + MARGIN}px`;
  }

  hide(): void {
    if (this.shown === '') return;
    this.shown = '';
    this.el.hidden = true;
  }
}
