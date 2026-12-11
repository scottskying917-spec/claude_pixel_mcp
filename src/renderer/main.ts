import * as Phaser from 'phaser';
import { idleSettings } from '../shared/idle-settings.ts';
import { manualChapters } from '../shared/manual.ts';
import { opensModelMenu } from '../shared/model-switch.ts';
import { opensWorkflowBoard } from '../shared/workflow.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../shared/office.ts';
import { spriteKey } from '../shared/looks.ts';
import type { SetupData } from '../shared/setup.ts';
import { MODEL_IDS, type FindMeEvent, type Look, type OfficeSnapshot, type RoomSwitch, type UpdateState } from '../shared/types.ts';
import { bannerShown, updateBannerText, updateStartable } from '../shared/update.ts';
import type { Visits } from '../shared/visits.ts';
import { answerFindMe, applySnapshot, changesRoom, createWorld, dumpState, enterRoom, type RoomLayouts } from '../shared/world.ts';
import { AccountsWindow, accountsLines } from './accounts-window.ts';
import { listenForClickOutside, windowBoxes, type Dismissable } from './click-outside.ts';
import { FileCabinet, cabinetLines } from './file-cabinet.ts';
import { FindMeLogView, logLines } from './find-me-log-view.ts';
import { BANNER_MS, countFindMe } from './find-me.ts';
import { InspectPopup } from './inspect-popup.ts';
import { ModelSwitchMenu, renderLines, renderMenu } from './model-switch-menu.ts';
import { OfficeScene } from './office-scene.ts';
import { SetupWindow, setupLines } from './setup-window.ts';
import { SubagentList } from './subagent-list.ts';
import { TutorialWindow, openAtStart, renderTutorial, tutorialView } from './tutorial-window.ts';
import { NO_PROJECT_ROOM, roomTabs, type RoomTab } from './visuals.ts';
import { WorkflowBoard, boardLines } from './workflow-board.ts';

const ZOOM = 3;
/** Synthesized by scripts/build-sfx.ts and served from assets/. */
const FIND_ME_SOUND = './sfx/find-me.wav';
const office = parseOffice(OFFICE_ROWS);
const world = createWorld(office);
const visits: Visits = new Map();
/** Each room left, as it looked then: going back shows its creatures where they were (12/11 第 5 點). */
const layouts: RoomLayouts = new Map();
const names = new Map<string, string>();
const nameOf = (look: Look) => names.get(spriteKey(look)) ?? look;

const tabsEl = document.getElementById('room-tabs')!;
/** The tabs as last drawn, so a snapshot that changes none of them leaves the page alone. */
let tabsShown = '';

/**
 * Applies a snapshot, the room it shows entered first when it is another (12/10 第 11 點), and draws the tabs at the
 * top. An older snapshot is ignored.
 */
function show(snapshot: OfficeSnapshot): void {
  if (snapshot.seq < world.snapshotSeq) return;
  if (changesRoom(world, snapshot)) enterRoom(world, office, visits, snapshot, Date.now(), layouts);
  applySnapshot(world, office, snapshot);
  drawTabs(roomTabs(world.rooms));
}

/**
 * One tab per room: a swatch of its colour (12/10 分頁顏色, the one its terminals' tabs show), its number key, its
 * folder's name, 「!」 and 「✕」 when they apply, then 「＋」. Plain text only.
 */
function drawTabs(tabs: RoomTab[]): void {
  const key = JSON.stringify(tabs);
  if (key === tabsShown) return;
  tabsShown = key;
  const span = (className: string, text: string, title?: string) => {
    const el = document.createElement('span');
    el.className = className;
    el.textContent = text;
    if (title) el.title = title;
    return el;
  };
  tabsEl.replaceChildren(
    ...tabs.map((tab) => {
      const el = document.createElement('div');
      el.className = `tab${tab.current ? ' current' : ''}`;
      el.dataset.room = String(tab.id);
      if (tab.color !== null) {
        const swatch = span('swatch', '');
        swatch.style.backgroundColor = tab.color;
        el.append(swatch);
      }
      if (tab.key !== null) el.append(span('num', String(tab.key)));
      el.append(span('name', tab.label));
      if (tab.attention) el.append(span('mark', '!'));
      if (tab.closable) el.append(span('close', '✕', '取消釘選'));
      el.title = tab.label;
      return el;
    }),
    span('add', '＋', '加一個專案'),
  );
}

// Subscribe before asking, so a push that lands meanwhile is not missed.
window.pixelApi.onSnapshot(show);
void window.pixelApi.getSnapshot().then(show);

/** The current room's id, as main numbers the rooms. */
const currentRoom = () => world.rooms.find((r) => r.current)?.id ?? null;

/** Main switched rooms: the new one shows, and the calls that waited there walk over now. Its banner goes. */
function entered({ snapshot, calls }: RoomSwitch): void {
  show(snapshot);
  const nowMs = Date.now();
  for (const call of calls) answerFindMe(world, office, visits, call, nowMs);
  if (world.banner && world.banner.offersRoom !== null && world.banner.offersRoom === currentRoom()) hideBanner();
}

/** A tab, a number key, a banner or a toast: to room `id`, unless a window is open. */
async function goToRoom(id: number | undefined): Promise<void> {
  if (id === undefined || scene.isWindowOpen()) return;
  const result = await window.pixelApi.switchRoom(id);
  if (result) entered(result);
}

const menuEl = document.getElementById('model-switch-menu')!;
// 「使用說明」 on the menu's home step closes it and opens the tutorial (12/10 第 7 點); 「模型 hook 設定」 the setup window;
// 「串接模型」 the accounts window (12/9 第 4 點).
const menu: ModelSwitchMenu = new ModelSwitchMenu(
  window.pixelApi,
  (state) => {
    renderMenu(menuEl, state);
    world.modelMenu = menu.dump();
  },
  () => tutorial.open(),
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

// The tutorial (12/10 第 7 點): Enter on its last page closes it and opens the full manual in the cabinet.
const tutorialEl = document.getElementById('tutorial')!;
const tutorial: TutorialWindow = new TutorialWindow(
  (state) => {
    renderTutorial(tutorialEl, tutorialView(state));
    world.tutorial = tutorial.dump();
  },
  () => cabinet.open('manual'),
);

const setupEl = document.getElementById('setup-window')!;
/** What a start opens by itself, once main has answered: the tutorial waits for the setup window to close. */
let atStart: { setupClosed(): void } | undefined;
/** What main last said of the Codex item, for Codex's line on the controller's card (12/10 第 6 點 F6). */
const noteCodexSetup = (data: SetupData) => {
  world.codexInstalled = data.items.some((i) => i.id === 'codex' && i.status === 'installed');
};
const setupWindow: SetupWindow = new SetupWindow(window.pixelApi, (state) => {
  renderLines(setupEl, setupLines(state));
  world.setup = setupWindow.dump();
  if ('data' in state) noteCodexSetup(state.data);
  if (state.kind === 'closed') atStart?.setupClosed();
});

const accountsEl = document.getElementById('accounts-window')!;
const accountsWindow: AccountsWindow = new AccountsWindow(window.pixelApi, (state) => {
  renderLines(accountsEl, accountsLines(state));
  world.accounts = accountsWindow.dump();
});
// Back from logging in in the terminal or the browser: the window shows the new login at once.
window.addEventListener('focus', () => accountsWindow.recheckNow());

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

const ROOM_HINT = '→ 點這裡切過去';

/**
 * The in-window stand-in for the toast (D6): `<name>：<summary>` at the bottom right for BANNER_MS. For Opus running
 * out it adds a hint line and takes a click, which opens the model switch menu (M5); for a workflow that ran out it takes
 * a click that opens the workflow board (M8 D6). A call from another room (`room`, 12/10 第 11 點) says who looks for
 * the player there and takes a click that switches to it. Every other banner ignores the mouse.
 */
function showBanner(event: FindMeEvent, room: number | null): void {
  const { model, look, summary } = event;
  const offersRoom = room;
  const offersSwitch = offersRoom === null && opensModelMenu(event);
  const offersWorkflow = offersRoom === null && opensWorkflowBoard(event);
  const text = document.createTextNode(offersRoom === null ? `${nameOf(look)}：${summary}` : `${event.project ?? NO_PROJECT_ROOM}：${nameOf(look)} 找你`);
  const hintText = offersRoom !== null ? ROOM_HINT : offersSwitch ? SWITCH_HINT : null;
  if (hintText !== null) {
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = hintText;
    bannerEl.replaceChildren(text, hint);
  } else {
    bannerEl.replaceChildren(text);
  }
  bannerEl.classList.toggle('switch', offersSwitch || offersWorkflow || offersRoom !== null);
  bannerEl.hidden = false;
  world.banner = { model, summary, offersSwitch, offersWorkflow, offersRoom };
  window.clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(hideBanner, BANNER_MS);
}

function hideBanner(): void {
  window.clearTimeout(bannerTimer);
  bannerEl.hidden = true;
  world.banner = null;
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

/** The id of the room a call came from, when that is not the current one: its creature walks over only once the player goes there. */
const elsewhere = (event: FindMeEvent): number | null => (event.room !== null && event.room !== currentRoom() ? event.room : null);

// 「AI 找我」: the creature walks over (a finished subagent then leaves by a door) and the log window gains a row; a
// Tier 1 call also gets the banner and the sound. One from another room (12/10 第 11 點) only says so, on the banner.
window.pixelApi.onFindMe((event) => {
  const { toast, ...entry } = event;
  const room = elsewhere(event);
  if (room === null) answerFindMe(world, office, visits, event, Date.now());
  world.notifications = countFindMe(world.notifications, event);
  log.add(entry);
  if (!toast) return;
  showBanner(event, room);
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
  tutorial,
  visits,
  idle: idleSettings(window.pixelApi.isolated, window.pixelApi.idleArgs),
  names,
  speechLayer: document.getElementById('speech-layer')!,
  onReady: publishTestApi,
  onUpdateBox: startUpdate,
  onRoomKey: (index) => void goToRoom(world.rooms[index]?.id),
});

// Opus running out: a click on its banner, or on its toast (main brings the office forward first), opens the menu. A
// call from another room: to that room.
bannerEl.addEventListener('click', () => {
  if (world.banner && world.banner.offersRoom !== null) void goToRoom(world.banner.offersRoom);
  else if (world.banner?.offersSwitch) scene.openModelMenu();
  else if (world.banner?.offersWorkflow) scene.openWorkflowBoard();
});
window.pixelApi.onOpenRoom((id) => void goToRoom(id));
// The update banner sits over every window, but like the box it waits for an open one to close.
updateEl.addEventListener('click', () => {
  if (!scene.isWindowOpen()) startUpdate();
});
window.pixelApi.onOpenModelMenu(() => scene.openModelMenu());
// One-click setup (12/9 第 1 點): main says when the window opens by itself, on a first start or after the install moved.
// The tutorial opens by itself on the first start (12/10 第 7 點), after the setup window when that one opens.
const setupPrompt = window.pixelApi.getSetup().then(
  (data) => {
    noteCodexSetup(data);
    return data.prompt;
  },
  () => false,
);
const tutorialSeen = window.pixelApi.getTutorialSeen().catch(() => true);
void Promise.all([setupPrompt, tutorialSeen]).then(([prompt, seen]) => {
  atStart = openAtStart({ setupPrompt: prompt, tutorialSeen: seen }, { setup: () => scene.openSetup(), tutorial: () => scene.openTutorial() }, () => void window.pixelApi.markTutorialSeen().catch(() => undefined));
});
window.pixelApi.onOpenWorkflowBoard(() => scene.openWorkflowBoard());
// The tabs (12/10 第 11 點): a tab switches to its room, its 「✕」 unpins it, and 「＋」 adds a project's room. Not while a
// window is open, which takes every click.
tabsEl.addEventListener('click', (event) => {
  if (scene.isWindowOpen()) return;
  const target = event.target as HTMLElement;
  const tab = target.closest<HTMLElement>('.tab');
  if (target.closest('.add')) {
    void window.pixelApi.addRoom().then((result) => result && entered(result));
  } else if (tab && target.closest('.close')) {
    void window.pixelApi.unpinRoom(Number(tab.dataset.room));
  } else if (tab) {
    void goToRoom(Number(tab.dataset.room));
  }
});

// A left click outside the open window closes it, and does nothing else (12/10 第 8 點). Each of the scene's windows and
// the box it draws in: a window the scene gets without one here stops the office at start (審查 F4).
listenForClickOutside(
  window,
  windowBoxes(
    scene.allWindows,
    new Map<Dismissable, HTMLElement>([
      [menu, menuEl],
      [log, logEl],
      [subagents, subagentsEl],
      [cabinet, cabinetEl],
      [board, boardEl],
      [setupWindow, setupEl],
      [accountsWindow, accountsEl],
      [tutorial, tutorialEl],
    ]),
  ),
  () => window.pixelApi.isWindowFocused(),
);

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
