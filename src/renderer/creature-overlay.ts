/**
 * One creature on screen: its sprite, which walks from tile to tile on a visit to the player or an idle walk to the
 * pantry, and the status drawn around it. The quota bar, the `AGY` badge and the monitor stay on its desk; the tint,
 * the cue over its head, the `zzz` of a dozing one and the speech bubble go with it. Every glyph is a tiny bitmap
 * drawn pixel by pixel, so it stays crisp at any zoom. The speech bubble is a DOM element over the canvas instead:
 * Chinese needs more pixels than the canvas has.
 */
import * as Phaser from 'phaser';
import { TILE_SIZE } from '../shared/office.ts';
import { QUOTA_COLOR, type MonitorColor, type Tile } from '../shared/types.ts';
import { STEP_MS } from '../shared/motion.ts';
import { walkFrame, type Creature } from '../shared/world.ts';
import { showFrame, tileToPixel } from './actor.ts';
import { MONITOR_SCREEN, QUOTA_TINT, STATE_CUE, ZZZ, formatDuration, quotaBar, type CreatureBadge, type Cue } from './visuals.ts';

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

/**
 * The monitor on the desk's lower half, `x` its center and `deskTop` the desk's top edge: a 10x6 frame around an 8x4
 * screen on a short stand, clear of the quota bar and the `?` above it. A lit screen glows one pixel past its frame.
 */
export function drawMonitor(g: Phaser.GameObjects.Graphics, color: MonitorColor, x: number, deskTop: number): void {
  const screen = MONITOR_SCREEN[color];
  if (color !== 'off') g.fillStyle(screen, 0.4).fillRect(x - 6, deskTop + 8, 12, 8);
  g.fillStyle(PALETTE.k).fillRect(x - 5, deskTop + 9, 10, 6).fillRect(x - 1, deskTop + 15, 2, 1);
  g.fillStyle(screen).fillRect(x - 4, deskTop + 10, 8, 4);
}

const sameTile = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;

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
  /** Where the sprite stands at its seat. Everything below is drawn there; the head layer is then moved with the sprite. */
  private readonly seatX: number;
  private readonly baseY: number;
  /** The quota bar and the AGY badge, which stay on the desk. */
  private readonly desk: Phaser.GameObjects.Graphics;
  /** The monitor on the desk, redrawn only when its colour changes. */
  private readonly monitor: Phaser.GameObjects.Graphics;
  private monitorShown: MonitorColor | null = null;
  /** What goes with the creature: icons, countdown and the `!` bubble. */
  private readonly head: Phaser.GameObjects.Container;
  /** Icons and countdown, redrawn when what they show changes. */
  private readonly marks: Phaser.GameObjects.Graphics;
  /** The `!` bubble, separate so it can bob without moving the rest. */
  private readonly bubble: Phaser.GameObjects.Graphics;
  /** Plain text only, never focused or clicked. */
  private readonly speech: HTMLElement;
  private bounce: Phaser.Tweens.Tween | null = null;
  /** The step under way, one tile per STEP_MS. */
  private step: Phaser.Tweens.Tween | null = null;
  /** Its own seat, where the bounce may run and the head layer stays put. */
  private readonly seat: Tile;
  /** The tile the sprite stands on, or walks to. */
  private tile: Tile;
  private walkMs = 0;
  private shown = '';

  /** `sprite` stands on `seat`; its speech bubble goes in `speechLayer`, over the canvas. */
  constructor(scene: Phaser.Scene, sprite: Phaser.GameObjects.Sprite, seat: Tile, speechLayer: HTMLElement) {
    this.scene = scene;
    this.sprite = sprite;
    this.seat = { ...seat };
    this.tile = { ...seat };
    this.seatX = Math.round(sprite.x);
    this.baseY = sprite.y;
    this.desk = scene.add.graphics().setDepth(DEPTH);
    // At the depth of the desk's front edge: a sprite standing in front of the desk covers it, as it covers the desk.
    this.monitor = scene.add.graphics().setDepth(this.baseY + TILE_SIZE);
    this.marks = scene.add.graphics();
    this.bubble = scene.add.graphics().setVisible(false);
    drawBitmap(this.bubble, ICON.bubble, this.seatX + 1, this.baseY - sprite.height - ICON.bubble.length);
    scene.tweens.add({ targets: this.bubble, y: -2, duration: 260, yoyo: true, repeat: -1, ease: 'Stepped' });
    this.head = scene.add.container(0, 0, [this.marks, this.bubble]).setDepth(DEPTH);
    this.speech = speechLayer.appendChild(document.createElement('div'));
    this.speech.className = 'speech';
    this.speech.hidden = true;
  }

  /** Draws `creature` as the world has it. Cheap when nothing changed, so the scene calls it every frame. */
  sync(creature: Creature, badge: CreatureBadge, deltaMs: number): void {
    this.walk(creature, deltaMs);
    // Seated and still: the bounce may run, and the head layer stays put while the sprite bobs.
    const home = creature.visit === 'seated' && sameTile(creature.tile, this.seat) && this.step === null;
    this.head.setPosition(this.sprite.x - this.seatX, home ? 0 : this.sprite.y - this.baseY);
    this.placeSpeech(creature.speech);
    if (creature.monitorColor !== this.monitorShown) {
      this.monitorShown = creature.monitorColor;
      drawMonitor(this.monitor.clear(), creature.monitorColor, this.seatX, this.baseY);
    }

    const cue = STATE_CUE[creature.state];
    const color = QUOTA_COLOR[creature.quota.status];
    const countdown = creature.countdownSec === null ? null : formatDuration(creature.countdownSec);
    const dozing = creature.idle === 'dozing';
    const key = `${cue}|${color}|${creature.quota.remainingPct}|${countdown}|${badge}|${home}|${creature.speech}|${dozing}`;
    if (key === this.shown) return;
    this.shown = key;

    const tint = QUOTA_TINT[color];
    if (tint === null) this.sprite.clearTint();
    else this.sprite.setTint(tint);
    this.setBounce(cue === 'bounce' && home);
    // While it talks, the speech bubble says it all.
    const talking = creature.speech !== null;
    this.bubble.setVisible(cue === 'bubble' && !talking);

    const x = this.seatX;
    const head = this.baseY - this.sprite.height;
    const g = this.desk.clear();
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

    const m = this.marks.clear();
    const icon = BADGE[cue];
    if (icon && !talking) drawBitmap(m, ICON[icon], x + 3, head - 9);
    if (cue === 'countdown' && countdown !== null && !talking) drawLabel(m, countdown, x - Math.ceil((textWidth(countdown) + 2) / 2), head - 9, 0xff6b6b);
    if (dozing) drawBitmap(m, ZZZ, x - ZZZ[0].length / 2, head - ZZZ.length - 1);
  }

  /** Starts a step whenever the world moves the creature to another tile, and shows the walk frames while it steps. */
  private walk(creature: Creature, deltaMs: number): void {
    if (creature.tile.x !== this.tile.x || creature.tile.y !== this.tile.y) {
      this.tile = { ...creature.tile };
      this.setBounce(false);
      this.step?.remove();
      this.step = this.scene.tweens.add({
        targets: this.sprite,
        ...tileToPixel(creature.tile),
        duration: STEP_MS,
        onUpdate: () => this.sprite.setDepth(this.sprite.y),
        onComplete: () => (this.step = null),
      });
    }
    // The walk cycle runs on between steps, so a long walk shows every frame of it.
    const walking = creature.visit === 'going' || creature.visit === 'returning' || creature.idle === 'to_pantry' || creature.idle === 'returning';
    this.walkMs = this.step || walking ? this.walkMs + deltaMs : 0;
    showFrame(this.sprite, creature.facing, this.step ? walkFrame(this.walkMs) : 0);
  }

  /** The speech bubble over the head, its tail on the sprite's top center; hidden with nothing to say. */
  private placeSpeech(text: string | null): void {
    this.speech.hidden = text === null;
    if (text === null) return;
    if (this.speech.textContent !== text) this.speech.textContent = text;
    const zoom = this.scene.scale.zoom;
    this.speech.style.left = `${Math.round(this.sprite.x * zoom)}px`;
    this.speech.style.top = `${Math.round((this.sprite.y - this.sprite.height) * zoom)}px`;
  }

  private setBounce(on: boolean): void {
    if (on === (this.bounce !== null)) return;
    this.bounce?.remove();
    this.bounce = null;
    this.sprite.y = this.baseY;
    if (on) this.bounce = this.scene.tweens.add({ targets: this.sprite, y: this.baseY - 2, duration: 180, yoyo: true, repeat: -1, repeatDelay: 120, ease: 'Quad.easeOut' });
  }
}
