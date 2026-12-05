import * as Phaser from 'phaser';
import { TILES, TILE_SIZE, type Office } from '../shared/office.ts';
import { inspectPopup, isAdjacentToTerminal } from '../shared/proximity.ts';
import { FACINGS, type Facing, type Tile } from '../shared/types.ts';
import { STEP_MS, stepTarget, walkFrame, type World } from '../shared/world.ts';
import { CreatureOverlay } from './creature-overlay.ts';
import type { InspectPopup } from './inspect-popup.ts';
import { parseManifest } from '../shared/manifest.ts';
import { opensMenu, type ModelSwitchMenu } from './model-switch-menu.ts';
import { creatureBadge } from './visuals.ts';

const COLUMNS_PER_ROW = 3;
const TILE_CHARS = Object.keys(TILES);
const KEY_FACING: Readonly<Record<string, Facing>> = { ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up' };

const cssColor = (color: number) => `#${color.toString(16).padStart(6, '0')}`;
const tileToPixel = (tile: Tile) => ({ x: tile.x * TILE_SIZE + TILE_SIZE / 2, y: (tile.y + 1) * TILE_SIZE });

/** The model switch terminal, a small computer on the floor: monitor with a cyan screen, stand, keyboard. */
const TERMINAL_ART = [
  '................',
  '.kkkkkkkkkkkkkk.',
  '.kcccccccccccck.',
  '.kcbcbbbbbcccck.',
  '.kcccccccccccck.',
  '.kcbbbbbbbbbcck.',
  '.kcccccccccccck.',
  '.kcbbcwccccccck.',
  '.kcccccccccccck.',
  '.kkkkkkkkkkkkkk.',
  '......kkkk......',
  '....kkkkkkkk....',
  '................',
  '.kkkkkkkkkkkkkk.',
  '.kwkwkwkwkwkwkk.',
  '.kkkkkkkkkkkkkk.',
];
const TERMINAL_PALETTE: Readonly<Record<string, string>> = { '.': cssColor(TILES['.'].color), k: '#23212e', c: '#5ee8f0', b: '#1f7f8c', w: '#f4ecd8' };

export class OfficeScene extends Phaser.Scene {
  private readonly office: Office;
  private readonly world: World;
  private readonly onReady: () => void;
  private readonly popup: InspectPopup;
  private readonly menu: ModelSwitchMenu;
  /** Sprite key to character name, from the manifest. */
  private names = new Map<string, string>();
  /** One per `world.creatures` entry, same order. */
  private overlays: CreatureOverlay[] = [];
  /** Arrow keys currently down, most recent last. */
  private held: Facing[] = [];
  /** A tap that arrived between frames, so a quick press still steps once. */
  private queued: Facing | null = null;
  private player!: Phaser.GameObjects.Sprite;
  /**
   * Phaser replays every key event of the current frame each time another one arrives, so a quick burst of
   * presses hands us the same event more than once. Walking shrugs that off; a menu cursor or a toggle does not.
   */
  private readonly seenKeys = new WeakSet<KeyboardEvent>();

  /** `onReady` runs once the office is drawn and listens for keys. */
  constructor(office: Office, world: World, popup: InspectPopup, menu: ModelSwitchMenu, onReady: () => void) {
    super('office');
    this.office = office;
    this.world = world;
    this.popup = popup;
    this.menu = menu;
    this.onReady = onReady;
  }

  preload(): void {
    this.load.json('manifest', 'sprites/manifest.json');
    this.load.once('filecomplete-json-manifest', (_key: string, _type: string, data: unknown) => {
      const sheets = parseManifest(data);
      this.names = new Map(sheets.map((s) => [s.id, s.name]));
      for (const sheet of sheets) {
        this.load.spritesheet(sheet.id, `sprites/${sheet.file}`, { frameWidth: sheet.frameWidth, frameHeight: sheet.frameHeight });
      }
    });
  }

  create(): void {
    this.createFloor();
    this.overlays = this.world.creatures.map((c) => new CreatureOverlay(this, this.addActor(`creature_${c.id}`, c.tile, c.facing)));
    this.player = this.addActor('player', this.world.player.tile, this.world.player.facing);

    const keyboard = this.input.keyboard!;
    keyboard.on('keydown', (event: KeyboardEvent) => {
      if (this.seenKeys.has(event)) return;
      this.seenKeys.add(event);
      // Only the focused window may act on a key, whatever else delivers it.
      if (!window.pixelApi.isWindowFocused()) return;
      // An open menu takes every key, so arrows move its cursor and never the player.
      if (this.menu.isOpen) return this.menu.handleKey(event);
      const player = this.world.player;
      if (opensMenu(event, !player.moving && isAdjacentToTerminal(this.office, player.tile))) return this.openMenu();
      const facing = KEY_FACING[event.key];
      // Ctrl/Alt/Win + arrow belong to the OS (window snapping, etc.), and their keyup may never reach us.
      if (!facing || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      this.held = [...this.held.filter((f) => f !== facing), facing];
      this.queued = facing;
    });
    keyboard.on('keyup', (event: KeyboardEvent) => {
      this.held = this.held.filter((f) => f !== KEY_FACING[event.key]);
    });
    // Switching to the terminal must not leave a held key or a buffered tap that walks on its own.
    this.game.events.on(Phaser.Core.Events.BLUR, () => {
      this.held = [];
      this.queued = null;
    });
    // Ready means the first frame is on screen, so a screenshot taken right away is never blank.
    this.game.events.once(Phaser.Core.Events.POST_RENDER, () => this.onReady());
  }

  update(_time: number, delta: number): void {
    this.showStatus();
    const player = this.world.player;
    if (player.moving) {
      player.walkMs += delta;
      this.showFrame(this.player, player.facing, walkFrame(player.walkMs));
      return;
    }
    const facing = this.takeDirection();
    if (facing) this.startStep(facing);
  }

  /** A held arrow must not walk on once the menu closes, and the inspect card must not sit under the menu. */
  private openMenu(): void {
    this.held = [];
    this.queued = null;
    this.menu.open();
  }

  /** Draws what the last snapshot says, and opens the inspect card next to a busy creature unless the menu is open. */
  private showStatus(): void {
    this.world.creatures.forEach((c, i) => this.overlays[i].sync(c, creatureBadge(c.id, this.world.controller)));
    const popup = this.menu.isOpen ? null : inspectPopup(this.office, this.world, Date.now());
    // The dump and the card change in the same frame, so a test never sees one without the other.
    this.world.popup = popup;
    if (popup) this.popup.show(popup, this.names.get(`creature_${popup.id}`) ?? popup.id, this.office.seats[popup.id]);
    else this.popup.hide();
  }

  private takeDirection(): Facing | undefined {
    // Native focus can drop without a DOM blur (another window takes it): drop every pending key then too.
    if (!window.pixelApi.isWindowFocused()) {
      this.held = [];
      this.queued = null;
      return undefined;
    }
    const facing = this.queued ?? this.held.at(-1);
    this.queued = null;
    return facing;
  }

  /** Turns toward `facing`, then walks one tile if it is free. Returns whether a step started. */
  private startStep(facing: Facing): boolean {
    const player = this.world.player;
    player.facing = facing;
    const target = stepTarget(this.office, this.world, facing);
    if (!target) {
      this.showFrame(this.player, facing, 0);
      return false;
    }
    player.moving = true;
    this.showFrame(this.player, facing, walkFrame(player.walkMs));
    this.tweens.add({
      targets: this.player,
      ...tileToPixel(target),
      duration: STEP_MS,
      onUpdate: () => this.player.setDepth(this.player.y),
      onComplete: () => {
        player.tile = target;
        const next = this.takeDirection();
        if (next && this.startStep(next)) return;
        player.moving = false;
        player.walkMs = 0;
        this.showFrame(this.player, player.facing, 0);
      },
    });
    return true;
  }

  private createFloor(): void {
    const sheet = this.textures.createCanvas('tiles', TILE_SIZE * TILE_CHARS.length, TILE_SIZE)!;
    TILE_CHARS.forEach((ch, i) => {
      sheet.context.fillStyle = cssColor(TILES[ch].color);
      sheet.context.fillRect(i * TILE_SIZE, 0, TILE_SIZE, TILE_SIZE);
      if (TILES[ch].kind !== 'terminal') return;
      TERMINAL_ART.forEach((row, y) =>
        [...row].forEach((px, x) => {
          sheet.context.fillStyle = TERMINAL_PALETTE[px];
          sheet.context.fillRect(i * TILE_SIZE + x, y, 1, 1);
        }),
      );
    });
    sheet.refresh();
    const data = this.office.rows.map((row) => [...row].map((ch) => TILE_CHARS.indexOf(ch)));
    const map = this.make.tilemap({ data, tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    map.createLayer(0, map.addTilesetImage('tiles')!, 0, 0);
  }

  /** Art still in production has no texture yet; Phaser then draws its missing-texture box. */
  private addActor(key: string, tile: Tile, facing: Facing): Phaser.GameObjects.Sprite {
    const { x, y } = tileToPixel(tile);
    const sprite = this.add.sprite(x, y, key).setOrigin(0.5, 1).setDepth(y);
    this.showFrame(sprite, facing, 0);
    return sprite;
  }

  private showFrame(sprite: Phaser.GameObjects.Sprite, facing: Facing, column: number): void {
    if (sprite.texture.key !== '__MISSING') sprite.setFrame(FACINGS.indexOf(facing) * COLUMNS_PER_ROW + column);
  }
}
