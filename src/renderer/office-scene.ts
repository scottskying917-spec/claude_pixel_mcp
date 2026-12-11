import * as Phaser from 'phaser';
import { clickTarget, planRoute } from '../shared/click-walk.ts';
import { TILES, TILE_SIZE, type Office } from '../shared/office.ts';
import { inspectPopup, isAdjacentToBoard, isAdjacentToCabinet, isAdjacentToConsole, isAdjacentToFile, isAdjacentToTerminal, isByDoor, isByUpdateBox, noteSeenWaits } from '../shared/proximity.ts';
import type { CreatureKey, Facing, ModelId, ObjectKind, Tile } from '../shared/types.ts';
import { createIdle } from '../shared/idle.ts';
import { idleRng, type IdleSettings } from '../shared/idle-settings.ts';
import { facingOf, sendHome, type Visits } from '../shared/visits.ts';
import { STEP_MS } from '../shared/motion.ts';
import { currentDeskLabels, shownBubble, shownLook, stepTarget, tickCreatures, walkFrame, type World } from '../shared/world.ts';
import { showFrame, tileToPixel } from './actor.ts';
import type { Dismissable } from './click-outside.ts';
import { opensAccounts, type AccountsWindow } from './accounts-window.ts';
import { CreatureOverlay, drawMonitor } from './creature-overlay.ts';
import { opensCabinet, type FileCabinet } from './file-cabinet.ts';
import { opensLog, type FindMeLogView } from './find-me-log-view.ts';
import { headsBackForNewWork, speechOf, type SeenActivity } from './find-me.ts';
import type { InspectPopup } from './inspect-popup.ts';
import { spriteKey } from '../shared/looks.ts';
import { parseManifest } from '../shared/manifest.ts';
import { hasModifier, isConfirm, opensMenu, type KeyInput, type ModelSwitchMenu } from './model-switch-menu.ts';
import type { SetupWindow } from './setup-window.ts';
import { opensSubagentList, type SubagentList } from './subagent-list.ts';
import type { TutorialWindow } from './tutorial-window.ts';
import { creatureBadge } from './visuals.ts';
import { opensBoard, type WorkflowBoard } from './workflow-board.ts';

const TILE_CHARS = Object.keys(TILES);
const KEY_FACING: Readonly<Record<string, Facing>> = { ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up' };

const cssColor = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

/**
 * The model switch menu, the log, the subagent list, the file cabinet, the workflow board, the setup window, the
 * accounts window and the tutorial: only one is ever open, and an open one takes every key.
 */
/** A window of the scene: it opens, and as a `Dismissable` a click outside closes it (審查 F4). */
interface SceneWindow extends Dismissable {
  open(): void;
}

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

/**
 * The control panel (12/9 第 4 點), an arcade-style console on the floor: a slanted panel of coloured buttons and a
 * joystick over a cabinet base, unlike the terminal's monitor.
 */
const CONSOLE_ART = [
  '................',
  '..kkkkkkkkkkkk..',
  '..kggggggggggk..',
  '..kgddddddddgk..',
  '..kgdlldllddgk..',
  '..kgddddddddgk..',
  '..kggggggggggk..',
  '.kkkkkkkkkkkkkk.',
  '.kmmmmmmmmmmmmk.',
  '.kmrmmymmbmmskk.',
  '.kmmmmmmmmmmsmk.',
  '.kkkkkkkkkkkkkk.',
  '..kppppppppppk..',
  '..kpkkkkkkkkpk..',
  '..kppppppppppk..',
  '..kkkkkkkkkkkk..',
];
const CONSOLE_PALETTE: Readonly<Record<string, string>> = {
  '.': cssColor(TILES['.'].color),
  k: '#23212e',
  g: '#8a8a96',
  d: '#1d3b2a',
  l: '#6bd88a',
  m: '#4a4458',
  r: '#e05050',
  y: '#ffe066',
  b: '#4ecdc4',
  s: '#c8c8d0',
  p: '#6a6278',
};

/** The floor tiles drawn with a picture of their own: the terminal and the control panel. */
const TILE_ART: ReadonlyMap<string, readonly [readonly string[], Readonly<Record<string, string>>]> = new Map([
  ['terminal', [TERMINAL_ART, TERMINAL_PALETTE]],
  ['console', [CONSOLE_ART, CONSOLE_PALETTE]],
]);

/** The new version, a gift box with a red ribbon and bow, drawn over the floor ('.' stays clear) while one waits. */
const UPDATE_BOX_ART = [
  '................',
  '....kkk..kkk....',
  '...krrrkkrrrk...',
  '....kkrrrrkk....',
  '.kkkkkkrrkkkkkk.',
  '.kyyyyyrryyyyyk.',
  '.kyyyyyrryyyyyk.',
  '.kkkkkkrrkkkkkk.',
  '..kwoooorrooook.',
  '..kwoooorrooook.',
  '..kwoooorrooook.',
  '..kwoooorrooook.',
  '..kooooorrooook.',
  '..kooooorrooook.',
  '..kkkkkkkkkkkkk.',
  '................',
];
const UPDATE_BOX_PALETTE: Readonly<Record<string, string>> = { k: '#23212e', y: '#ffe066', o: '#e0a030', w: '#fff3b0', r: '#e05050' };

/** The workflow board (M8 D9), two tiles wide: a whiteboard with three boxes joined by coloured flow lines, notes, and a tray. */
const BOARD_ART = [
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwk',
  'kwbbbbbwwwwwwwwwwwwwwwwwwppppppk',
  'kwbwwwbwwwwwwgggggwwwwwwwpwwwwpk',
  'kwbwwwbrrrrrrgwwwgrrrrrrrpwwwwpk',
  'kwbbbbbwwwwwwgwwwgwwwwwwwppppppk',
  'kwwwrwwwwwwwwgggggwwwwwwwwwwwwwk',
  'kwwwrwwwwwwwwwwwwwwwwwwwwwwwwwwk',
  'kwwwrrrrrrrrryyyyyywwwwwwwwwwwwk',
  'kwwwwwwwwwwwwywwwwywwwwwwwwwwwwk',
  'kwttttwtttwwwyyyyyywwttttwtttwwk',
  'kwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwk',
  'kwtttwttttwwwwwwwwwwwtttwttttwwk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  '.sssssssssssssssssssssssssssss..',
  '.s............................s.',
];
const BOARD_PALETTE: Readonly<Record<string, string>> = { k: '#23212e', w: '#fbfaf5', b: '#4ecdc4', g: '#5ec26a', p: '#a070e0', r: '#e05050', y: '#ffb347', t: '#8a8a96', s: '#8a6a4a' };

export interface OfficeSceneParts {
  office: Office;
  world: World;
  popup: InspectPopup;
  menu: ModelSwitchMenu;
  log: FindMeLogView;
  /** Every live subagent, opened from 「+N」 at the doors (12/9 第 3 點). */
  subagents: SubagentList;
  /** 「+N」 over the doors: how many live subagents are not drawn; hidden with none. */
  overflowLabel: HTMLElement;
  /** Under each fixed desk, the workflow roles it covers (12/9 第 3 點): placed by main, filled by the scene. */
  deskLabels: ReadonlyMap<ModelId, HTMLElement>;
  cabinet: FileCabinet;
  board: WorkflowBoard;
  /** One-click setup (12/9 第 1 點): opened by main's say-so at start, or from the model menu. */
  setup: SetupWindow;
  /** The accounts window (12/9 第 4 點): opened at the control panel, or from the model menu's 「串接模型」. */
  accounts: AccountsWindow;
  /** The tutorial (12/10 第 7 點): opened from the menu's 「使用說明」, and by itself on the first start. */
  tutorial: TutorialWindow;
  /** Started by 「AI 找我」 pushes; the scene walks them every frame. */
  visits: Visits;
  /** When idle creatures doze or head for the pantry (M4 D5), and the dice they roll. */
  idle: IdleSettings;
  /** Sprite key to character name: the scene fills it from the manifest. */
  names: Map<string, string>;
  /** Where the creatures' speech bubbles go, over the canvas. */
  speechLayer: HTMLElement;
  /** Runs once the office is drawn and listens for keys. */
  onReady: () => void;
  /** A click on the update box, or Enter or Space next to it, while it stands. */
  onUpdateBox: () => void;
  /** A number key 1 to 9 with no window open (12/10 第 11 點): the room of that tab, counted from 0. */
  onRoomKey: (index: number) => void;
}

export class OfficeScene extends Phaser.Scene {
  private readonly office: Office;
  private readonly world: World;
  private readonly onReady: () => void;
  private readonly onUpdateBox: () => void;
  private readonly onRoomKey: (index: number) => void;
  private readonly popup: InspectPopup;
  private readonly menu: ModelSwitchMenu;
  private readonly log: FindMeLogView;
  private readonly subagents: SubagentList;
  private readonly overflowLabel: HTMLElement;
  private readonly deskLabels: ReadonlyMap<ModelId, HTMLElement>;
  private readonly cabinet: FileCabinet;
  private readonly board: WorkflowBoard;
  private readonly setup: SetupWindow;
  private readonly accounts: AccountsWindow;
  private readonly tutorial: TutorialWindow;
  private readonly windows: readonly SceneWindow[];
  private readonly visits: Visits;
  private readonly idle: IdleSettings;
  private readonly rng: () => number;
  private readonly names: Map<string, string>;
  private readonly speechLayer: HTMLElement;
  /** The room whose creatures are drawn: when the world's changes, they are all drawn again where it has them. */
  private roomShown: number | null = null;
  /** Each creature's activity on the last frame, to see new work begin (D5: new work calls a visitor back). */
  private activity = new Map<CreatureKey, SeenActivity>();
  /**
   * Each room left, its `activity` as last seen (12/11 第 5 點, 審查第 2 點): back there, a visitor whose creature took
   * new work meanwhile still heads back, as it would have in the room.
   */
  private readonly roomActivity = new Map<number, Map<CreatureKey, SeenActivity>>();
  /** One per `world.creatures` entry: a subagent's comes and goes with it. */
  private readonly overlays = new Map<CreatureKey, CreatureOverlay>();
  /** Arrow keys currently down, most recent last. */
  private held: Facing[] = [];
  /** A tap that arrived between frames, so a quick press still steps once. */
  private queued: Facing | null = null;
  private player!: Phaser.GameObjects.Sprite;
  /** The update box and its pulsing glow, shown while `world.update` has a version. */
  private updateBox!: Phaser.GameObjects.Image;
  private updateGlow!: Phaser.GameObjects.Arc;
  /**
   * Phaser replays every key event of the current frame each time another one arrives, so a quick burst of
   * presses hands us the same event more than once. Walking shrugs that off; a menu cursor or a toggle does not.
   */
  private readonly seenKeys = new WeakSet<KeyboardEvent>();

  constructor({ office, world, popup, menu, log, subagents, overflowLabel, deskLabels, cabinet, board, setup, accounts, tutorial, visits, idle, names, speechLayer, onReady, onUpdateBox, onRoomKey }: OfficeSceneParts) {
    super('office');
    this.office = office;
    this.world = world;
    this.popup = popup;
    this.menu = menu;
    this.log = log;
    this.subagents = subagents;
    this.overflowLabel = overflowLabel;
    this.deskLabels = deskLabels;
    this.cabinet = cabinet;
    this.board = board;
    this.setup = setup;
    this.accounts = accounts;
    this.tutorial = tutorial;
    this.windows = [menu, log, subagents, cabinet, board, setup, accounts, tutorial];
    this.visits = visits;
    this.idle = idle;
    this.rng = idleRng(idle);
    this.names = names;
    this.speechLayer = speechLayer;
    this.onReady = onReady;
    this.onUpdateBox = onUpdateBox;
    this.onRoomKey = onRoomKey;
  }

  preload(): void {
    this.load.json('manifest', 'sprites/manifest.json');
    this.load.once('filecomplete-json-manifest', (_key: string, _type: string, data: unknown) => {
      const sheets = parseManifest(data);
      for (const sheet of sheets) {
        this.names.set(sheet.id, sheet.name);
        this.load.spritesheet(sheet.id, `sprites/${sheet.file}`, { frameWidth: sheet.frameWidth, frameHeight: sheet.frameHeight });
      }
    });
  }

  create(): void {
    this.createFloor();
    // The guest desks' monitors stay dark while nobody sits there (M4 D2), just under the depth of the desk's front edge,
    // where a subagent sitting there draws its own: equal depths would leave the order to the display list's history.
    for (const seat of this.office.guestSeats) {
      const { x, y } = tileToPixel(seat);
      drawMonitor(this.add.graphics().setDepth(y + TILE_SIZE - 1), 'off', x, y);
    }
    this.createUpdateBox();
    this.createBoard();
    this.matchOverlays();
    this.player = this.addActor('player', this.world.player.tile, this.world.player.facing);

    const keyboard = this.input.keyboard!;
    keyboard.on('keydown', (event: KeyboardEvent) => {
      if (this.seenKeys.has(event)) return;
      this.seenKeys.add(event);
      // Only the focused window may act on a key, whatever else delivers it.
      if (!window.pixelApi.isWindowFocused()) return;
      // An open window takes every key, so arrows move its cursor and never the player, and only one is ever open.
      const open = this.openOne();
      if (open) return open.handleKey(event);
      const player = this.world.player;
      // Enter or Space at the terminal uses it, which opens the model step (12/9 D7); M anywhere opens the home step (12/10 第 9 點).
      if (opensMenu(event, !player.moving && isAdjacentToTerminal(this.office, player.tile))) return this.openMenu(isConfirm(event));
      if (opensLog(event, !player.moving && isAdjacentToFile(this.office, player.tile))) return this.openWindow(this.log);
      if (opensCabinet(event, !player.moving && isAdjacentToCabinet(this.office, player.tile))) return this.openWindow(this.cabinet);
      if (opensBoard(event, !player.moving && isAdjacentToBoard(this.office, player.tile))) return this.openWindow(this.board);
      if (opensAccounts(event, !player.moving && isAdjacentToConsole(this.office, player.tile))) return this.openWindow(this.accounts);
      if (opensSubagentList(event, !player.moving && this.overflow() > 0 && isByDoor(this.office, player.tile))) return this.openWindow(this.subagents);
      if (isConfirm(event) && !event.repeat && !hasModifier(event) && !player.moving && this.updateBoxStands() && isByUpdateBox(this.office, player.tile)) return this.onUpdateBox();
      if (/^[1-9]$/.test(event.key) && !event.repeat && !hasModifier(event)) return this.onRoomKey(Number(event.key) - 1);
      const facing = KEY_FACING[event.key];
      // Ctrl/Alt/Win + arrow belong to the OS (window snapping, etc.), and their keyup may never reach us.
      if (!facing || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      // An arrow takes over from a click walk (D4).
      player.route = null;
      this.held = [...this.held.filter((f) => f !== facing), facing];
      this.queued = facing;
    });
    // A left click walks the player there, step by step like the arrows, and then uses what it clicked (D1-D5): only in
    // the focused window with nothing else open. A second click changes where it goes; one it cannot reach does nothing.
    this.input.on(Phaser.Input.Events.POINTER_DOWN, (pointer: Phaser.Input.Pointer) => {
      if (pointer.button !== 0 || !window.pixelApi.isWindowFocused() || this.openOne()) return;
      const tile = { x: Math.floor(pointer.worldX / TILE_SIZE), y: Math.floor(pointer.worldY / TILE_SIZE) };
      const target = clickTarget(this.office, this.world, tile);
      const plan = target && planRoute(this.office, this.world, target);
      if (!target || !plan) return;
      this.dropInput();
      this.world.player.route = { target, to: plan.to };
    });
    keyboard.on('keyup', (event: KeyboardEvent) => {
      this.held = this.held.filter((f) => f !== KEY_FACING[event.key]);
    });
    // Switching to the terminal must not leave a held key, a buffered tap or a click walk that walks on its own.
    this.game.events.on(Phaser.Core.Events.BLUR, () => this.dropInput());
    // Ready means the first frame is on screen, so a screenshot taken right away is never blank. The idle clocks start
    // then, never from a replayed event's time (M4 D5).
    this.game.events.once(Phaser.Core.Events.POST_RENDER, () => {
      this.world.idle = createIdle(this.office, Date.now(), this.idle.thresholdMs);
      this.onReady();
    });
  }

  update(_time: number, delta: number): void {
    if (this.world.room !== this.roomShown) this.showRoom();
    const stands = this.updateBoxStands();
    this.updateBox.setVisible(stands);
    this.updateGlow.setVisible(stands);
    this.moveCreatures();
    this.showStatus(delta);
    this.showOverflow();
    this.showDeskLabels();
    this.subagents.refresh(Date.now());
    const player = this.world.player;
    if (player.moving) {
      player.walkMs += delta;
      showFrame(this.player, player.facing, walkFrame(player.walkMs));
      return;
    }
    this.walkOn();
  }

  /**
   * Another room (12/10 第 11 點): every creature is drawn anew where the world has it (where it stood when the player
   * left, for a room seen before, 12/11 第 5 點), with nothing kept of the last room's sprites, and the player stands
   * still on the tile `enterRoom` left it on, a step under way cut short.
   */
  private showRoom(): void {
    const left = this.roomShown;
    this.roomShown = this.world.room;
    if (left === null) return;
    for (const overlay of this.overlays.values()) overlay.destroy();
    this.overlays.clear();
    this.roomActivity.set(left, this.activity);
    const open = new Set(this.world.rooms.map((r) => r.id));
    for (const id of this.roomActivity.keys()) if (!open.has(id)) this.roomActivity.delete(id);
    this.activity = (this.world.room === null ? undefined : this.roomActivity.get(this.world.room)) ?? new Map();
    if (this.world.room !== null) this.roomActivity.delete(this.world.room);
    this.dropInput();
    this.tweens.killTweensOf(this.player);
    const player = this.world.player;
    Object.assign(player, { moving: false, walkMs: 0 });
    const { x, y } = tileToPixel(player.tile);
    this.player.setPosition(x, y).setDepth(y);
    showFrame(this.player, player.facing, 0);
  }

  /** Live subagents not drawn: every guest seat and waiting tile is taken. */
  private overflow(): number {
    return this.world.offstage.length;
  }

  /**
   * 「+N」 over the doors while some live subagents are not drawn; a click on it or Enter beside a door opens the list.
   * Hidden while a window is open: it sits over the canvas, so it would sit over the window too.
   */
  private showOverflow(): void {
    const n = this.overflow();
    this.overflowLabel.hidden = n === 0 || this.isWindowOpen();
    const text = `+${n}`;
    if (n > 0 && this.overflowLabel.textContent !== text) this.overflowLabel.textContent = text;
  }

  /**
   * Each fixed desk's roles in the workflow written last, hidden while a window is open, as 「+N」 is. One line while
   * someone is on the guest seat below the desk: a second would cover the cues over that one's head.
   */
  private showDeskLabels(): void {
    const labels = currentDeskLabels(this.world);
    const open = this.isWindowOpen();
    for (const [id, el] of this.deskLabels) {
      el.hidden = open || labels[id] === '';
      if (el.textContent !== labels[id]) el.textContent = labels[id];
      const seat = this.office.seats[id];
      const below = { x: seat.x, y: seat.y + 3 };
      const taken = this.office.guestSeats.some((g) => g.x === below.x && g.y === below.y) && this.world.creatures.some((c) => c.tile.x === below.x && c.tile.y === below.y);
      el.classList.toggle('crowded', taken);
    }
  }

  /** Every window of the scene: the one list a click outside closes from (審查 F4). */
  get allWindows(): readonly Dismissable[] {
    return this.windows;
  }

  /** The window that is open, if any. */
  private openOne(): SceneWindow | undefined {
    return this.windows.find((w) => w.isOpen);
  }

  private updateBoxStands(): boolean {
    return this.world.update.phase !== 'none';
  }

  /** Draws the update box and a glow that pulses behind it, both hidden until a version is on offer. */
  private createUpdateBox(): void {
    const texture = this.textures.createCanvas('update_box', TILE_SIZE, TILE_SIZE)!;
    UPDATE_BOX_ART.forEach((row, y) =>
      [...row].forEach((px, x) => {
        if (px === '.') return;
        texture.context.fillStyle = UPDATE_BOX_PALETTE[px];
        texture.context.fillRect(x, y, 1, 1);
      }),
    );
    texture.refresh();
    const { x, y } = tileToPixel(this.office.updateBox);
    // Under anyone standing on the tile above (their depth is that tile's bottom), over the floor.
    this.updateGlow = this.add.circle(x, y - TILE_SIZE / 2, TILE_SIZE * 0.75, 0xffe066).setBlendMode(Phaser.BlendModes.ADD).setDepth(y - TILE_SIZE - 1).setVisible(false);
    this.updateBox = this.add.image(x, y, 'update_box').setOrigin(0.5, 1).setDepth(y).setVisible(false);
    this.tweens.add({ targets: this.updateGlow, alpha: { from: 0.15, to: 0.7 }, scale: { from: 0.85, to: 1.15 }, duration: 700, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
  }

  /** Draws the workflow board's picture over its tiles, standing on their bottom edge. */
  private createBoard(): void {
    const width = BOARD_ART[0].length;
    const texture = this.textures.createCanvas('workflow_board', width, TILE_SIZE)!;
    BOARD_ART.forEach((row, y) =>
      [...row].forEach((px, x) => {
        if (px === '.') return;
        texture.context.fillStyle = BOARD_PALETTE[px];
        texture.context.fillRect(x, y, 1, 1);
      }),
    );
    texture.refresh();
    const [first] = this.office.board;
    const { y } = tileToPixel(first);
    this.add.image(first.x * TILE_SIZE + width / 2, y, 'workflow_board').setOrigin(0.5, 1).setDepth(y);
  }

  /** Whether a window (the menu, the log, the cabinet or the board) is open: a click elsewhere waits for it to close. */
  isWindowOpen(): boolean {
    return this.openOne() !== undefined;
  }

  /** Opens the menu's model step from outside the keyboard (a banner or toast click, M5), unless a window is open. */
  openModelMenu(): void {
    if (!this.openOne()) this.openMenu(true);
  }

  /** Opens the workflow board with the standard workflow ready to write (the expiry notice's banner or toast, M8 D6), unless a window is open. */
  openWorkflowBoard(): void {
    if (this.openOne()) return;
    this.dropInput();
    this.board.open(true);
  }

  /** Opens the accounts window (the menu's 「串接模型」 closed the menu first), unless a window is open. */
  openAccounts(): void {
    if (this.openOne()) return;
    this.dropInput();
    this.accounts.open();
  }

  /** Opens the setup window (main asked at start), unless a window is open; returns whether it opened. */
  openSetup(): boolean {
    if (this.openOne()) return false;
    this.dropInput();
    this.setup.open();
    return true;
  }

  /** Opens the tutorial (the first start), unless a window is open; returns whether it opened. */
  openTutorial(): boolean {
    if (this.openOne()) return false;
    this.dropInput();
    this.tutorial.open();
    return true;
  }

  /** A held arrow or a click walk must not walk on once the window closes, and the inspect card must not sit under it. */
  private openWindow(modal: SceneWindow): void {
    this.dropInput();
    modal.open();
  }

  /** `models`: straight to the model step, where Escape closes the menu (the terminal, the Opus banner); else the home step. */
  private openMenu(models: boolean): void {
    this.dropInput();
    if (models) this.menu.openModels();
    else this.menu.open();
  }

  /** Forgets every arrow held or tapped and the click walk under way; a step already started still ends on its tile. */
  private dropInput(): void {
    this.held = [];
    this.queued = null;
    this.world.player.route = null;
  }

  /** What each object does once a click walk reaches it (D5), as Enter beside it does. */
  private use(kind: ObjectKind): void {
    if (kind === 'update_box') return this.onUpdateBox();
    if (kind === 'terminal') return this.openMenu(true);
    this.openWindow({ file: this.log, door: this.subagents, cabinet: this.cabinet, board: this.board, console: this.accounts }[kind]);
  }

  /**
   * Moves every visit and idle walk on by a step at most, and puts each creature where they have it. A visitor that
   * starts new work heads back first; the idle state sees the new work itself.
   */
  private moveCreatures(): void {
    const { world, visits } = this;
    for (const c of world.creatures) {
      const now: SeenActivity = { state: c.activityState, startedAtEpochMs: c.startedAtEpochMs };
      if (headsBackForNewWork(this.activity.get(c.key), now, c.leaving === null)) {
        sendHome(visits, c.key);
        // Back to work: it looks like the new work, not the call.
        c.callLook = null;
      }
      this.activity.set(c.key, now);
    }
    tickCreatures(world, this.office, visits, Date.now(), this.rng);
    this.matchOverlays();
    for (const c of world.creatures) c.speech = speechOf(visits.get(c.key));
  }

  /**
   * A subagent that came in gets its sprite where the world put it, in its own look; one that walked out of the door is
   * taken off the screen, its last step already drawn, and the scene forgets what it saw of it.
   */
  private matchOverlays(): void {
    const drawn = new Set(this.world.creatures.map((c) => c.key));
    for (const [key, overlay] of this.overlays) {
      if (drawn.has(key)) continue;
      overlay.destroy();
      this.overlays.delete(key);
      this.activity.delete(key);
    }
    for (const c of this.world.creatures) {
      if (!this.overlays.has(c.key)) this.overlays.set(c.key, new CreatureOverlay(this, this.addActor(spriteKey(shownLook(c)), c.tile, c.facing), c.tile, this.speechLayer));
    }
  }

  /**
   * Draws what the world says, a wait's 「!」 gone once the player has stood by it and left, and opens the inspect card
   * next to a busy creature unless a window is open.
   */
  private showStatus(delta: number): void {
    noteSeenWaits(this.office, this.world);
    for (const c of this.world.creatures) this.overlays.get(c.key)!.sync(c, creatureBadge(c.id, this.world.controller), shownBubble(this.world, c) !== null, delta);
    const popup = this.openOne() ? null : inspectPopup(this.office, this.world, Date.now());
    // The dump and the card change in the same frame, so a test never sees one without the other.
    this.world.popup = popup;
    if (!popup) return this.popup.hide();
    // Anchored where the creature stands now, so a visitor's card opens next to the player.
    const at = this.world.creatures.find((c) => c.instanceId === popup.instanceId)!.tile;
    this.popup.show(popup, this.names.get(spriteKey(popup.look)) ?? popup.look, at, { installed: this.world.codexInstalled, hooked: this.world.codexHooked });
  }

  private takeDirection(): Facing | undefined {
    // Native focus can drop without a DOM blur (another window takes it): drop every pending key and the click walk then too.
    if (!window.pixelApi.isWindowFocused()) {
      this.dropInput();
      return undefined;
    }
    const facing = this.queued ?? this.held.at(-1);
    this.queued = null;
    return facing;
  }

  /** On a tile and standing: the arrows first, then the click walk's next step. Returns whether a step started. */
  private walkOn(): boolean {
    const facing = this.takeDirection();
    if (facing) return this.startStep(facing);
    const player = this.world.player;
    if (!player.route) return false;
    // Planned again on each tile, so a target that moved is still caught; one gone or out of reach ends the walk.
    const { target } = player.route;
    const plan = planRoute(this.office, this.world, target);
    if (plan && plan.path.length > 0) {
      player.route.to = plan.to;
      if (this.startStep(facingOf(player.tile, plan.path[0]))) return true;
    }
    player.route = null;
    if (!plan || plan.path.length > 0) return false;
    // Arrived: face the target, then use it. A creature needs nothing more: facing it shows its card (D6).
    if (plan.facing) {
      player.facing = plan.facing;
      showFrame(this.player, plan.facing, 0);
    }
    if (target.kind !== 'floor' && target.kind !== 'creature') this.use(target.kind);
    return false;
  }

  /** Turns toward `facing`, then walks one tile if it is free. Returns whether a step started. */
  private startStep(facing: Facing): boolean {
    const player = this.world.player;
    player.facing = facing;
    const target = stepTarget(this.office, this.world, facing);
    if (!target) {
      showFrame(this.player, facing, 0);
      return false;
    }
    player.moving = true;
    showFrame(this.player, facing, walkFrame(player.walkMs));
    this.tweens.add({
      targets: this.player,
      ...tileToPixel(target),
      duration: STEP_MS,
      onUpdate: () => this.player.setDepth(this.player.y),
      onComplete: () => {
        player.tile = target;
        if (this.walkOn()) return;
        player.moving = false;
        player.walkMs = 0;
        showFrame(this.player, player.facing, 0);
      },
    });
    return true;
  }

  private createFloor(): void {
    const sheet = this.textures.createCanvas('tiles', TILE_SIZE * TILE_CHARS.length, TILE_SIZE)!;
    TILE_CHARS.forEach((ch, i) => {
      sheet.context.fillStyle = cssColor(TILES[ch].color);
      sheet.context.fillRect(i * TILE_SIZE, 0, TILE_SIZE, TILE_SIZE);
      const art = TILE_ART.get(TILES[ch].kind);
      if (!art) return;
      const [rows, palette] = art;
      rows.forEach((row, y) =>
        [...row].forEach((px, x) => {
          sheet.context.fillStyle = palette[px];
          sheet.context.fillRect(i * TILE_SIZE + x, y, 1, 1);
        }),
      );
    });
    sheet.refresh();
    const data = this.office.rows.map((row) => [...row].map((ch) => TILE_CHARS.indexOf(ch)));
    const map = this.make.tilemap({ data, tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    map.createLayer(0, map.addTilesetImage('tiles')!, 0, 0);
  }

  private addActor(key: string, tile: Tile, facing: Facing): Phaser.GameObjects.Sprite {
    const { x, y } = tileToPixel(tile);
    const sprite = this.add.sprite(x, y, key).setOrigin(0.5, 1).setDepth(y);
    showFrame(sprite, facing, 0);
    return sprite;
  }
}
