import * as Phaser from 'phaser';
import { idleSettings } from '../shared/idle-settings.ts';
import { manualChapters } from '../shared/manual.ts';
import { opensModelMenu } from '../shared/model-switch.ts';
import { opensWorkflowBoard } from '../shared/workflow.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../shared/office.ts';
import { spriteKey } from '../shared/looks.ts';
import { MODEL_IDS, type FindMeEvent, type Look, type OfficeSnapshot, type UpdateState } from '../shared/types.ts';
import { bannerShown, updateBannerText, updateStartable } from '../shared/update.ts';
import type { Visits } from '../shared/visits.ts';
import { answerFindMe, applySnapshot, createWorld, dumpState } from '../shared/world.ts';
import { AccountsWindow, accountsLines } from './accounts-window.ts';
import { FileCabinet, cabinetLines } from './file-cabinet.ts';
import { FindMeLogView, logLines } from './find-me-log-view.ts';
import { BANNER_MS, countFindMe } from './find-me.ts';
import { InspectPopup } from './inspect-popup.ts';
import { ModelSwitchMenu, renderLines, renderMenu } from './model-switch-menu.ts';
import { OfficeScene } from './office-scene.ts';
import { SetupWindow, setupLines } from './setup-window.ts';
import { SubagentList } from './subagent-list.ts';
import { projectHud } from './visuals.ts';
import { WorkflowBoard, boardLines } from './workflow-board.ts';

const ZOOM = 3;
/** Synthesized by scripts/build-sfx.ts and served from assets/. */
const FIND_ME_SOUND = './sfx/find-me.wav';
const office = parseOffice(OFFICE_ROWS);
const world = createWorld(office);
const visits: Visits = new Map();
const names = new Map<string, string>();
const nameOf = (look: Look) => names.get(spriteKey(look)) ?? look;

const hudEl = document.getElementById('project-hud')!;

/** Applies a snapshot, and lists the projects it names on the HUD at the top (M4 D7) as plain text. */
function show(snapshot: OfficeSnapshot): void {
  applySnapshot(world, office, snapshot);
  const text = projectHud(world.projects);
  hudEl.hidden = text === null;
  if (text !== null && hudEl.textContent !== text) hudEl.textContent = text;
}

// Subscribe before asking, so a push that lands meanwhile is not missed; an older snapshot is ignored.
window.pixelApi.onSnapshot(show);
void window.pixelApi.getSnapshot().then(show);

const menuEl = document.getElementById('model-switch-menu')!;
// 「使用說明」 in the menu closes it and opens the cabinet on the manual; 「一鍵設定」 the setup window; 「新增模型」 the
// accounts window (12/9 第 4 點).
const menu: ModelSwitchMenu = new ModelSwitchMenu(
  window.pixelApi,
  (state) => {
    renderMenu(menuEl, state);
    world.modelMenu = menu.dump();
  },
  () => cabinet.open('manual'),
  () => setupWindow.open(),
  () => accountsWindow.open(),
);

const logEl = document.getElementById('find-me-log')!;
const log: FindMeLogView = new FindMeLogView(window.pixelApi, (state) => {
  renderLines(logEl, logLines(state, nameOf));
  world.logView = log.dump();
});

const cabinetEl = document.getElementById('file-cabinet')!;
const cabinet: FileCabinet = new FileCabinet(
  window.pixelApi,
  (state) => {
    renderLines(cabinetEl, cabinetLines(state));
    world.cabinet = cabinet.dump();
  },
  () => manualChapters(nameOf),
);

const setupEl = document.getElementById('setup-window')!;
const setupWindow: SetupWindow = new SetupWindow(window.pixelApi, (state) => {
  renderLines(setupEl, setupLines(state));
  world.setup = setupWindow.dump();
});

const accountsEl = document.getElementById('accounts-window')!;
const accountsWindow: AccountsWindow = new AccountsWindow(window.pixelApi, (state) => {
  renderLines(accountsEl, accountsLines(state));
  world.accounts = accountsWindow.dump();
});

const subagentsEl = document.getElementById('subagent-list')!;
const subagents: SubagentList = new SubagentList(world, nameOf, (lines) => {
  renderLines(subagentsEl, lines);
  world.subagentList = subagents.dump();
});

// Under each fixed desk, on the floor row below it, the workflow roles it covers (12/9 第 3 點); the scene fills them.
const deskLabelsEl = document.getElementById('desk-labels')!;
const deskLabels = new Map(
  MODEL_IDS.map((id) => {
    const el = deskLabelsEl.appendChild(document.createElement('div'));
    el.className = 'desk-label';
    el.dataset.desk = id;
    el.hidden = true;
    const seat = office.seats[id];
    el.style.left = `${(seat.x + 0.5) * TILE_SIZE * ZOOM}px`;
    el.style.top = `${(seat.y + 2) * TILE_SIZE * ZOOM + 3}px`;
    return [id, el];
  }),
);

// 「+N」 centred over the doors, a little below their top edge.
const overflowEl = document.getElementById('subagent-overflow')!;
const doorXs = office.doors.map((d) => d.x);
overflowEl.style.left = `${((Math.min(...doorXs) + Math.max(...doorXs) + 1) / 2) * TILE_SIZE * ZOOM}px`;
overflowEl.style.top = `${office.doors[0].y * TILE_SIZE * ZOOM + 6}px`;

const boardEl = document.getElementById('workflow-board')!;
const board: WorkflowBoard = new WorkflowBoard(window.pixelApi, (state) => {
  renderLines(boardEl, boardLines(state));
  world.workflowBoard = board.dump();
});

// The workflow last written (M8 D11): asked once, then followed. An answer that comes after a push is older than it.
let workflowPushed = false;
window.pixelApi.onWorkflow((status) => {
  workflowPushed = true;
  world.workflow = status;
});
void window.pixelApi.getWorkflowStatus().then((status) => {
  if (!workflowPushed) world.workflow = status;
});

const updateEl = document.getElementById('update-banner')!;
const updateTextEl = updateEl.querySelector<HTMLElement>('.text')!;
const updateCloseEl = updateEl.querySelector<HTMLElement>('.close')!;
const boxLabelEl = document.getElementById('update-box-label')!;
// 「新版本」 sits on the wall just under the box's tile.
boxLabelEl.style.left = `${(office.updateBox.x + 0.5) * TILE_SIZE * ZOOM}px`;
boxLabelEl.style.top = `${(office.updateBox.y + 1) * TILE_SIZE * ZOOM + 4}px`;
let update: UpdateState = { phase: 'none' };
/** The version whose banner the player closed with ✕: it stays away this run while it only offers or failed. */
let closedVersion: string | null = null;

/** Shows the update as main pushes it: the banner, the box (the scene draws it from `world.update`) and its label. */
function showUpdate(state: UpdateState): void {
  update = state;
  const shown = bannerShown(state, closedVersion);
  world.update = { ...state, bannerShown: shown };
  updateEl.hidden = !shown;
  updateTextEl.textContent = updateBannerText(state) ?? '';
  updateEl.classList.toggle('startable', updateStartable(state));
  updateEl.classList.toggle('failed', state.phase === 'failed');
  boxLabelEl.hidden = state.phase === 'none';
}

/** A click on the banner or the box, or Enter by the box: main downloads and installs, if one is offered or failed. */
function startUpdate(): void {
  if (!updateStartable(update)) return;
  closedVersion = null;
  void window.pixelApi.startUpdate();
}

// Subscribe before asking; an answer that comes after a push is older than it.
let updatePushed = false;
window.pixelApi.onUpdate((state) => {
  updatePushed = true;
  showUpdate(state);
});
void window.pixelApi.getUpdate().then((state) => {
  if (!updatePushed) showUpdate(state);
});
updateCloseEl.addEventListener('click', (event) => {
  event.stopPropagation();
  if (update.phase === 'none') return;
  closedVersion = update.version;
  showUpdate(update);
});

const bannerEl = document.getElementById('find-me-banner')!;
const SWITCH_HINT = '點這裡（或按 M）打開切換選單';
let bannerTimer: number | undefined;

/**
 * The in-window stand-in for the toast (D6): `<name>：<summary>` at the bottom right for BANNER_MS. For Opus running
 * out it adds a hint line and takes a click, which opens the model switch menu (M5); for a workflow that ran out it takes
 * a click that opens the workflow board (M8 D6); every other banner ignores the mouse.
 */
function showBanner(event: FindMeEvent): void {
  const { model, look, summary } = event;
  const offersSwitch = opensModelMenu(event);
  const offersWorkflow = opensWorkflowBoard(event);
  const text = document.createTextNode(`${nameOf(look)}：${summary}`);
  if (offersSwitch) {
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = SWITCH_HINT;
    bannerEl.replaceChildren(text, hint);
  } else {
    bannerEl.replaceChildren(text);
  }
  bannerEl.classList.toggle('switch', offersSwitch || offersWorkflow);
  bannerEl.hidden = false;
  world.banner = { model, summary, offersSwitch, offersWorkflow };
  window.clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => {
    bannerEl.hidden = true;
    world.banner = null;
  }, BANNER_MS);
}

/** Plays `src` at volume 0 in isolated mode (D7); returns whether `play()` resolved. */
async function playOne(src: string, revoke?: () => void): Promise<boolean> {
  const audio = new Audio(src);
  audio.volume = window.pixelApi.isolated ? 0 : 1;
  if (revoke) {
    audio.addEventListener('ended', revoke, { once: true });
    audio.addEventListener('error', revoke, { once: true });
  }
  try {
    await audio.play();
    return true;
  } catch {
    revoke?.();
    return false;
  }
}

/** Counted only once it really plays. Uses the optional custom sound when present and playable, else the default. */
async function playSound(): Promise<void> {
  const custom = await window.pixelApi.getCustomSound().catch(() => null);
  if (custom) {
    const url = URL.createObjectURL(new Blob([new Uint8Array(custom.bytes)], { type: custom.mime }));
    if (await playOne(url, () => URL.revokeObjectURL(url))) {
      world.notifications.sound += 1;
      world.notifications.lastSound = 'custom';
      return;
    }
  }
  if (await playOne(FIND_ME_SOUND)) {
    world.notifications.sound += 1;
    world.notifications.lastSound = 'default';
  }
}

// 「AI 找我」: the creature walks over (a finished subagent then leaves by a door) and the log window gains a row; a
// Tier 1 call also gets the banner and the sound.
window.pixelApi.onFindMe((event) => {
  const { toast, ...entry } = event;
  answerFindMe(world, office, visits, event, Date.now());
  world.notifications = countFindMe(world.notifications, event);
  log.add(entry);
  if (!toast) return;
  showBanner(event);
  void playSound();
});

// The test API appears only once the scene has drawn its first frame and listens for keys,
// so its presence is the ready signal. A restarted scene must not try to define it twice.
const publishTestApi = () => {
  if ('__pixelOffice' in window) return;
  Object.defineProperty(window, '__pixelOffice', { value: Object.freeze({ state: () => dumpState(world) }) });
};

const scene = new OfficeScene({
  office,
  world,
  popup: new InspectPopup(document.getElementById('inspect-popup')!, ZOOM),
  menu,
  log,
  subagents,
  overflowLabel: overflowEl,
  deskLabels,
  cabinet,
  board,
  setup: setupWindow,
  accounts: accountsWindow,
  visits,
  idle: idleSettings(window.pixelApi.isolated, window.pixelApi.idleArgs),
  names,
  labelLayer: document.getElementById('label-layer')!,
  speechLayer: document.getElementById('speech-layer')!,
  onReady: publishTestApi,
  onUpdateBox: startUpdate,
});

// Opus running out: a click on its banner, or on its toast (main brings the office forward first), opens the menu.
bannerEl.addEventListener('click', () => {
  if (world.banner?.offersSwitch) scene.openModelMenu();
  else if (world.banner?.offersWorkflow) scene.openWorkflowBoard();
});
// The update banner sits over every window, but like the box it waits for an open one to close.
updateEl.addEventListener('click', () => {
  if (!scene.isWindowOpen()) startUpdate();
});
window.pixelApi.onOpenModelMenu(() => scene.openModelMenu());
// One-click setup (12/9 第 1 點): main says when the window opens by itself, on a first start or after the install moved.
void window.pixelApi.getSetup().then(
  (data) => {
    if (data.prompt) scene.openSetup();
  },
  () => undefined,
);
window.pixelApi.onOpenWorkflowBoard(() => scene.openWorkflowBoard());
// A click on the project name switches the project: main asks for the folder and restarts there. Not while a window is
// open, nor while an update downloads or installs, which the restart would cut short.
hudEl.addEventListener('click', () => {
  if (!scene.isWindowOpen() && update.phase !== 'downloading' && update.phase !== 'installing') void window.pixelApi.switchProject();
});

new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  width: 320,
  height: 224,
  zoom: ZOOM,
  pixelArt: true,
  roundPixels: true,
  backgroundColor: '#1d1b26',
  scene,
});
