// Sandboxed preloads cannot load ES modules, so this file compiles to CommonJS (index.cjs).
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { CabinetListData, CabinetReadResult, ControllerId, ConversationMenuData, CustomSoundData, FindMeEntry, FindMeEvent, ModelSwitchMenuData, ModelSwitchResult, OfficeSnapshot, SwitchLaunchChoice, UpdateState } from '../shared/types.ts';

// The native window's focus, owned by the main process. Playwright's focus emulation keeps
// `document.hasFocus()` true even when another window has focus, so the page cannot ask the DOM.
// Asked once at startup (fail closed if main does not answer), then kept current by pushes.
let windowFocused: boolean = ipcRenderer.sendSync('window-focus-get') === true;
ipcRenderer.on('window-focus', (_event, focused: boolean) => (windowFocused = focused));

contextBridge.exposeInMainWorld('pixelApi', {
  versions: { electron: process.versions.electron, chrome: process.versions.chrome },
  /** Main adds this argument when it runs on a test data dir (PIXEL_OFFICE_DATA_DIR). */
  isolated: process.argv.includes('--pixel-office-isolated'),
  /** `PIXEL_OFFICE_IDLE_MS` and `PIXEL_OFFICE_IDLE_SEED` as main passed them, in isolated mode only; the renderer parses them. */
  idleArgs: process.argv.filter((arg) => arg.startsWith('--pixel-office-idle-')),
  isWindowFocused: () => windowFocused,
  getSnapshot: (): Promise<OfficeSnapshot> => ipcRenderer.invoke('office:get-snapshot'),
  /** Returns the unsubscribe function. */
  onSnapshot(listener: (snapshot: OfficeSnapshot) => void): () => void {
    const relay = (_event: IpcRendererEvent, snapshot: OfficeSnapshot) => listener(snapshot);
    ipcRenderer.on('office:snapshot', relay);
    return () => ipcRenderer.removeListener('office:snapshot', relay);
  },
  listModelOptions: (): Promise<ModelSwitchMenuData> => ipcRenderer.invoke('model-switch:list'),
  /** The menu's second step for `controller`: which conversation to open (12/8). */
  listConversations: (controller: ControllerId): Promise<ConversationMenuData> => ipcRenderer.invoke('model-switch:conversations', controller),
  /** Opens a new terminal for `controller` in the bound project, as `choice` asks; main checks both and ignores anything else. */
  switchController: (controller: ControllerId, choice?: SwitchLaunchChoice): Promise<ModelSwitchResult> => ipcRenderer.invoke('model-switch:select', controller, choice),
  /** A creature coming to find the player. Returns the unsubscribe function. */
  onFindMe(listener: (event: FindMeEvent) => void): () => void {
    const relay = (_event: IpcRendererEvent, event: FindMeEvent) => listener(event);
    ipcRenderer.on('office:find-me', relay);
    return () => ipcRenderer.removeListener('office:find-me', relay);
  },
  listFindMe: (): Promise<FindMeEntry[]> => ipcRenderer.invoke('find-me:list'),
  /** A toast click for Opus running out: open the model switch menu (M5). Returns the unsubscribe function. */
  onOpenModelMenu(listener: () => void): () => void {
    const relay = () => listener();
    ipcRenderer.on('office:open-model-menu', relay);
    return () => ipcRenderer.removeListener('office:open-model-menu', relay);
  },
  /** Custom Tier 1 notification sound bytes and MIME, or null when none is configured. Never returns a path. */
  getCustomSound: (): Promise<CustomSoundData | null> => ipcRenderer.invoke('find-me:sound'),
  listCabinet: (): Promise<CabinetListData> => ipcRenderer.invoke('cabinet:list'),
  /** By an id from `listCabinet` only; main refuses anything else. */
  readCabinetItem: (id: string): Promise<CabinetReadResult> => ipcRenderer.invoke('cabinet:read', id),
  /** A click on the project name: main asks for the folder and restarts the app there. Resolves whether it switched. */
  switchProject: (): Promise<boolean> => ipcRenderer.invoke('project:switch'),
  /** The new version on offer and how its update goes; main owns it. */
  getUpdate: (): Promise<UpdateState> => ipcRenderer.invoke('update:get'),
  /** Returns the unsubscribe function. */
  onUpdate(listener: (state: UpdateState) => void): () => void {
    const relay = (_event: IpcRendererEvent, state: UpdateState) => listener(state);
    ipcRenderer.on('office:update', relay);
    return () => ipcRenderer.removeListener('office:update', relay);
  },
  /** Downloads and installs the version on offer; main ignores it unless one is offered or failed. */
  startUpdate: (): Promise<void> => ipcRenderer.invoke('update:start'),
});
