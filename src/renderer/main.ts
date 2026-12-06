import * as Phaser from 'phaser';
import { idleSettings } from '../shared/idle-settings.ts';
import { OFFICE_ROWS, parseOffice } from '../shared/office.ts';
import type { FindMeEvent, ModelId, OfficeSnapshot } from '../shared/types.ts';
import type { Visits } from '../shared/visits.ts';
import { answerFindMe, applySnapshot, createWorld, dumpState } from '../shared/world.ts';
import { FileCabinet, cabinetLines } from './file-cabinet.ts';
import { FindMeLogView, logLines } from './find-me-log-view.ts';
import { BANNER_MS, countFindMe } from './find-me.ts';
import { InspectPopup } from './inspect-popup.ts';
import { ModelSwitchMenu, renderLines, renderMenu } from './model-switch-menu.ts';
import { OfficeScene } from './office-scene.ts';
import { projectHud } from './visuals.ts';

const ZOOM = 3;
/** Synthesized by scripts/build-sfx.ts and served from assets/. */
const FIND_ME_SOUND = './sfx/find-me.wav';
const office = parseOffice(OFFICE_ROWS);
const world = createWorld(office);
const visits: Visits = new Map();
const names = new Map<string, string>();
const nameOf = (id: ModelId) => names.get(`creature_${id}`) ?? id;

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
const menu: ModelSwitchMenu = new ModelSwitchMenu(window.pixelApi, (state) => {
  renderMenu(menuEl, state);
  world.modelMenu = menu.dump();
});

const logEl = document.getElementById('find-me-log')!;
const log: FindMeLogView = new FindMeLogView(window.pixelApi, (state) => {
  renderLines(logEl, logLines(state, nameOf));
  world.logView = log.dump();
});

const cabinetEl = document.getElementById('file-cabinet')!;
const cabinet: FileCabinet = new FileCabinet(window.pixelApi, (state) => {
  renderLines(cabinetEl, cabinetLines(state));
  world.cabinet = cabinet.dump();
});

const bannerEl = document.getElementById('find-me-banner')!;
let bannerTimer: number | undefined;

/** The in-window stand-in for the toast (D6): `<name>：<summary>` at the bottom right for BANNER_MS. */
function showBanner({ model, summary }: FindMeEvent): void {
  bannerEl.textContent = `${nameOf(model)}：${summary}`;
  bannerEl.hidden = false;
  world.banner = { model, summary };
  window.clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => {
    bannerEl.hidden = true;
    world.banner = null;
  }, BANNER_MS);
}

/** Counted only once it really plays. A test data dir plays it at volume 0 (D7). */
function playSound(): void {
  const audio = new Audio(FIND_ME_SOUND);
  audio.volume = window.pixelApi.isolated ? 0 : 1;
  audio.play().then(
    () => (world.notifications.sound += 1),
    () => undefined,
  );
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
  playSound();
});

// The test API appears only once the scene has drawn its first frame and listens for keys,
// so its presence is the ready signal. A restarted scene must not try to define it twice.
const publishTestApi = () => {
  if ('__pixelOffice' in window) return;
  Object.defineProperty(window, '__pixelOffice', { value: Object.freeze({ state: () => dumpState(world) }) });
};

new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  width: 320,
  height: 224,
  zoom: ZOOM,
  pixelArt: true,
  roundPixels: true,
  backgroundColor: '#1d1b26',
  scene: new OfficeScene({
    office,
    world,
    popup: new InspectPopup(document.getElementById('inspect-popup')!, ZOOM),
    menu,
    log,
    cabinet,
    visits,
    idle: idleSettings(window.pixelApi.isolated, window.pixelApi.idleArgs),
    names,
    labelLayer: document.getElementById('label-layer')!,
    speechLayer: document.getElementById('speech-layer')!,
    onReady: publishTestApi,
  }),
});
