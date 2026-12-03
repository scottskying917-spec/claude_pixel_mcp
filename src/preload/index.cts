// Sandboxed preloads cannot load ES modules, so this file compiles to CommonJS (index.cjs).
import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('pixelApi', {
  versions: { electron: process.versions.electron, chrome: process.versions.chrome },
});
