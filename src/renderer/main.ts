import * as Phaser from 'phaser';
import { OFFICE_ROWS, parseOffice } from '../shared/office.ts';
import { applySnapshot, createWorld, dumpState } from '../shared/world.ts';
import { InspectPopup } from './inspect-popup.ts';
import { ModelSwitchMenu, renderMenu } from './model-switch-menu.ts';
import { OfficeScene } from './office-scene.ts';

const ZOOM = 3;
const office = parseOffice(OFFICE_ROWS);
const world = createWorld(office);

// Subscribe before asking, so a push that lands meanwhile is not missed; an older snapshot is ignored.
window.pixelApi.onSnapshot((snapshot) => applySnapshot(world, snapshot));
void window.pixelApi.getSnapshot().then((snapshot) => applySnapshot(world, snapshot));

const menuEl = document.getElementById('model-switch-menu')!;
const menu: ModelSwitchMenu = new ModelSwitchMenu(window.pixelApi, (state) => {
  renderMenu(menuEl, state);
  world.modelMenu = menu.dump();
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
  scene: new OfficeScene(office, world, new InspectPopup(document.getElementById('inspect-popup')!, ZOOM), menu, publishTestApi),
});

