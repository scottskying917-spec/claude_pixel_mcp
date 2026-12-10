/**
 * The semi-transparent inspect card over the canvas. It never takes focus or the mouse, and it is built with
 * `textContent` only: its plain task text comes from descriptions in hook payloads.
 */
import { TILE_SIZE } from '../shared/office.ts';
import type { PopupDump, Tile } from '../shared/types.ts';
import { popupLines, type CodexProgress } from './visuals.ts';

const MARGIN = 8;

export class InspectPopup {
  private readonly el: HTMLElement;
  private readonly zoom: number;
  private shown = '';

  constructor(el: HTMLElement, zoom: number) {
    this.el = el;
    this.zoom = zoom;
  }

  /**
   * Shows `popup` for the creature standing on `at`: two rows below it, under the tile in front of a seat's desk.
   * A visitor near the bottom wall gets it above its head instead, clear of its speech bubble and the player.
   * `codex`: where Codex's hook stands, for Codex's line.
   */
  show(popup: PopupDump, name: string, at: Tile, codex: CodexProgress): void {
    const lines = popupLines(popup, name, codex);
    const key = [`${at.x},${at.y}`, ...lines].join('\n');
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
    // Below, it never covers the creature or the player standing next to it.
    const page = this.el.parentElement!;
    const row = TILE_SIZE * this.zoom;
    const centerX = (at.x + 0.5) * row;
    const left = Math.min(Math.max(MARGIN, centerX - this.el.offsetWidth / 2), page.clientWidth - this.el.offsetWidth - MARGIN);
    const below = (at.y + 3) * row + MARGIN;
    const above = Math.max(MARGIN, (at.y - 2) * row - this.el.offsetHeight - MARGIN);
    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${below + this.el.offsetHeight + MARGIN <= page.clientHeight ? below : above}px`;
  }

  hide(): void {
    if (this.shown === '') return;
    this.shown = '';
    this.el.hidden = true;
  }
}
