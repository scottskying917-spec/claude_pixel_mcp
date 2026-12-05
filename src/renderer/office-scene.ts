import * as Phaser from 'phaser';
import { TILES, TILE_SIZE, type Office } from '../shared/office.ts';
import { inspectPopup } from '../shared/proximity.ts';
import { FACINGS, type Facing, type Tile } from '../shared/types.ts';
import { STEP_MS, stepTarget, walkFrame, type World } from '../shared/world.ts';
import { CreatureOverlay } from './creature-overlay.ts';
import type { InspectPopup } from './inspect-popup.ts';
import { parseManifest } from './manifest.ts';

const COLUMNS_PER_ROW = 3;
const TILE_CHARS = Object.keys(TILES);
const KEY_FACING: Readonly<Record<string, Facing>> = { ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up' };

const tileToPixel = (tile: Tile) => ({ x: tile.x * TILE_SIZE + TILE_SIZE / 2, y: (tile.y + 1) * TILE_SIZE });

export class OfficeScene extends Phaser.Scene {
  private readonly office: Office;
  private readonly world: World;
  private readonly onReady: () => void;
  private readonly popup: InspectPopup;
  /** Sprite key to character name, from the manifest. */
  private names = new Map<string, string>();
  /** One per `world.creatures` entry, same order. */
  private overlays: CreatureOverlay[] = [];
  /** Arrow keys currently down, most recent last. */
  private held: Facing[] = [];
  /** A tap that arrived between frames, so a quick press still steps once. */
  private queued: Facing | null = null;
  private player!: Phaser.GameObjects.Sprite;

  /** `onReady` runs once the office is drawn and listens for keys. */
  constructor(office: Office, world: World, popup: InspectPopup, onReady: () => void) {
    super('office');
    this.office = office;
    this.world = world;
    this.popup = popup;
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
      const facing = KEY_FACING[event.key];
      // Ctrl/Alt/Win + arrow belong to the OS (window snapping, etc.), and their keyup may never reach us.
      if (!facing || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      // Only the focused window may walk the player, whatever else delivers a key.
      if (!window.pixelApi.isWindowFocused()) return;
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

  /** Draws what the last snapshot says, and opens the inspect card next to a busy creature. */
  private showStatus(): void {
    this.world.creatures.forEach((c, i) => this.overlays[i].sync(c));
    const popup = inspectPopup(this.office, this.world, Date.now());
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
      sheet.context.fillStyle = `#${TILES[ch].color.toString(16).padStart(6, '0')}`;
      sheet.context.fillRect(i * TILE_SIZE, 0, TILE_SIZE, TILE_SIZE);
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
