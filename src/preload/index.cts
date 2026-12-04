// Sandboxed preloads cannot load ES modules, so this file compiles to CommonJS (index.cjs).
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { OfficeSnapshot } from '../shared/types.ts';

// The native window's focus, owned by the main process. Playwright's focus emulation keeps
// `document.hasFocus()` true even when another window has focus, so the page cannot ask the DOM.
// Asked once at startup (fail closed if main does not answer), then kept current by pushes.
let windowFocused: boolean = ipcRenderer.sendSync('window-focus-get') === true;
ipcRenderer.on('window-focus', (_event, focused: boolean) => (windowFocused = focused));

contextBridge.exposeInMainWorld('pixelApi', {
  versions: { electron: process.versions.electron, chrome: process.versions.chrome },
  isWindowFocused: () => windowFocused,
  getSnapshot: (): Promise<OfficeSnapshot> => ipcRenderer.invoke('office:get-snapshot'),
  /** Returns the unsubscribe function. */
  onSnapshot(listener: (snapshot: OfficeSnapshot) => void): () => void {
    const relay = (_event: IpcRendererEvent, snapshot: OfficeSnapshot) => listener(snapshot);
    ipcRenderer.on('office:snapshot', relay);
    return () => ipcRenderer.removeListener('office:snapshot', relay);
  },
});
