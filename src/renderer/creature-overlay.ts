/**
 * The status drawn on and around one seated creature: the quota bar on its desk, the `AGY` badge beside it,
 * the cue over its head, and the sprite's tint and bounce. Every glyph is a tiny bitmap drawn pixel by pixel, so it stays crisp at any zoom.
 */
import * as Phaser from 'phaser';
import { QUOTA_COLOR } from '../shared/types.ts';
import type { Creature } from '../shared/world.ts';
import { QUOTA_TINT, STATE_CUE, formatDuration, quotaBar, type CreatureBadge, type Cue } from './visuals.ts';

type Bitmap = readonly string[];

/** Bitmap characters; `.` and anything unlisted stay transparent. */
const PALETTE: Readonly<Record<string, number>> = {
  k: 0x1d1b26,
  w: 0xfffaf0,
  r: 0xe8413c,
  g: 0x5fd068,
  o: 0xffa94d,
  y: 0xffd23f,
  s: 0xb8b8c4,
};

const FONT: Readonly<Record<string, Bitmap>> = {
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '.##', '..#', '###'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '..#', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'],
  ':': ['.', '#', '.', '#', '.'],
  m: ['.....', '####.', '#.#.#', '#.#.#', '#.#.#'],
  '?': ['###', '..#', '.##', '...', '.#.'],
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  G: ['.##', '#..', '#.#', '#.#', '.##'],
  Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
};

const ICON: Readonly<Record<'sparkle' | 'check' | 'handoff' | 'bubble', Bitmap>> = {
  // Typing away; the creature also bounces, but a screenshot cannot show that.
  sparkle: [
    '.kkkkkkk.',
    'kkkkykkkk',
    'kkkyyykkk',
    'kyyyyyyyk',
    'kkkyyykkk',
    'kkkkykkkk',
    '.kkkkkkk.',
  ],
  check: [
    '.kkkkkkk.',
    'kkkkkkkgk',
    'kkkkkkggk',
    'kgkkkggkk',
    'kggkggkkk',
    'kkgggkkkk',
    'kkkgkkkkk',
    '.kkkkkkk.',
  ],
  // A sheet of paper going out, arrow first.
  handoff: [
    '.kkkkkkk.',
    'kwwwkkkkk',
    'kwkwkkokk',
    'kwwwooook',
    'kwkwkkokk',
    'kwwwkkkkk',
    '.kkkkkkk.',
  ],
  bubble: [
    '.kkkkkkkkk.',
    'kwwwwwwwwwk',
    'kwwwwrrwwwk',
    'kwwwwrrwwwk',
    'kwwwwrrwwwk',
    'kwwwwrrwwwk',
    'kwwwwwwwwwk',
    'kwwwwrrwwwk',
    'kwwwwwwwwwk',
    '.kkkkkkkkk.',
    '.kwwk......',
    '.kk........',
  ],
};

/** The dark badge over the head for each busy cue; the bubble and the countdown draw themselves. */
const BADGE: Partial<Record<Cue, 'sparkle' | 'check' | 'handoff'>> = { bounce: 'sparkle', handoff: 'handoff', check: 'check' };

const DEPTH = 10_000;
const BAR_WIDTH = 14;
const BAR_HEIGHT = 4;
const AGY_TEAL = 0x4ecdc4;

function drawBitmap(g: Phaser.GameObjects.Graphics, bitmap: Bitmap, x: number, y: number, color?: number): void {
  bitmap.forEach((row, dy) => {
    [...row].forEach((ch, dx) => {
      const fill = color ?? PALETTE[ch];
      if (ch === '.' || fill === undefined) return;
      g.fillStyle(fill).fillRect(x + dx, y + dy, 1, 1);
    });
  });
}

const textWidth = (text: string) => [...text].reduce((w, ch) => w + FONT[ch][0].length + 1, -1);

/** `text` on a dark plate, top left at (x, y). */
function drawLabel(g: Phaser.GameObjects.Graphics, text: string, x: number, y: number, color: number): void {
  g.fillStyle(PALETTE.k, 0.85).fillRect(x, y, textWidth(text) + 2, 7);
  let cx = x + 1;
  for (const ch of text) {
    drawBitmap(g, FONT[ch], cx, y + 1, color);
    cx += FONT[ch][0].length + 1;
  }
}

export class CreatureOverlay {
  private readonly sprite: Phaser.GameObjects.Sprite;
  private readonly scene: Phaser.Scene;
  private readonly baseY: number;
  /** Bar, icons and countdown, redrawn when what they show changes. */
  private readonly marks: Phaser.GameObjects.Graphics;
  /** The `!` bubble, separate so it can bob without moving the rest. */
  private readonly bubble: Phaser.GameObjects.Graphics;
  private bounce: Phaser.Tweens.Tween | null = null;
  private shown = '';

  constructor(scene: Phaser.Scene, sprite: Phaser.GameObjects.Sprite) {
    this.scene = scene;
    this.sprite = sprite;
    this.baseY = sprite.y;
    this.marks = scene.add.graphics().setDepth(DEPTH);
    this.bubble = scene.add.graphics().setDepth(DEPTH).setVisible(false);
    drawBitmap(this.bubble, ICON.bubble, sprite.x + 1, this.baseY - sprite.height - ICON.bubble.length);
    scene.tweens.add({ targets: this.bubble, y: -2, duration: 260, yoyo: true, repeat: -1, ease: 'Stepped' });
  }

  /** Draws `creature` as the snapshot has it. Cheap when nothing changed, so the scene calls it every frame. */
  sync(creature: Creature, badge: CreatureBadge): void {
    const cue = STATE_CUE[creature.state];
    const color = QUOTA_COLOR[creature.quota.status];
    const countdown = creature.countdownSec === null ? null : formatDuration(creature.countdownSec);
    const key = `${cue}|${color}|${creature.quota.remainingPct}|${countdown}|${badge}`;
    if (key === this.shown) return;
    this.shown = key;

    const tint = QUOTA_TINT[color];
    if (tint === null) this.sprite.clearTint();
    else this.sprite.setTint(tint);
    this.setBounce(cue === 'bounce');
    this.bubble.setVisible(cue === 'bubble');

    const g = this.marks.clear();
    const x = Math.round(this.sprite.x);
    const head = this.baseY - this.sprite.height;
    const bar = quotaBar(color, creature.quota.remainingPct);
    if (bar.kind === 'unknown') drawLabel(g, '?', x - 3, this.baseY + 1, PALETTE.s);
    if (bar.kind === 'level') {
      const left = x - BAR_WIDTH / 2;
      const inner = BAR_WIDTH - 2;
      g.fillStyle(bar.color).fillRect(left, this.baseY + 2, BAR_WIDTH, BAR_HEIGHT);
      g.fillStyle(PALETTE.k).fillRect(left + 1, this.baseY + 3, inner, BAR_HEIGHT - 2);
      // A sliver left still shows: only a true 0 draws an empty bar.
      g.fillStyle(bar.color).fillRect(left + 1, this.baseY + 3, Math.ceil(bar.fill * inner), BAR_HEIGHT - 2);
    }
    // Left of the bar, on the floor beside the desk: clear of the face, the bar and the cues over the head.
    if (badge === 'agy') drawLabel(g, 'AGY', x - BAR_WIDTH / 2 - 2 - (textWidth('AGY') + 2), this.baseY + 1, AGY_TEAL);
    const icon = BADGE[cue];
    if (icon) drawBitmap(g, ICON[icon], x + 3, head - 9);
    if (cue === 'countdown' && countdown !== null) drawLabel(g, countdown, x - Math.ceil((textWidth(countdown) + 2) / 2), head - 9, 0xff6b6b);
  }

  private setBounce(on: boolean): void {
    if (on === (this.bounce !== null)) return;
    this.bounce?.remove();
    this.bounce = null;
    this.sprite.y = this.baseY;
    if (on) this.bounce = this.scene.tweens.add({ targets: this.sprite, y: this.baseY - 2, duration: 180, yoyo: true, repeat: -1, repeatDelay: 120, ease: 'Quad.easeOut' });
  }
}
