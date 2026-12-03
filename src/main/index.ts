import { app, BrowserWindow } from 'electron';
import { join, resolve } from 'node:path';

const APP_ROOT = resolve(import.meta.dirname, '..', '..');

/** Tests set PIXEL_OFFICE_DATA_DIR so a run never shares a profile or the lock with the user's window. */
const dataDir = process.env.PIXEL_OFFICE_DATA_DIR;
if (dataDir) app.setPath('userData', join(resolve(dataDir), 'electron-user-data'));
const isPrimary = dataDir ? true : app.requestSingleInstanceLock();

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 960,
    height: 672,
    useContentSize: true,
    resizable: false,
    autoHideMenuBar: true,
    title: 'Pixel Office',
    backgroundColor: '#1d1b26',
    webPreferences: {
      preload: join(APP_ROOT, 'dist-electron', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // The office is the only page this window shows: no popups, no drag-and-drop or link navigation.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.on('closed', () => (mainWindow = null));
  void mainWindow.loadFile(join(APP_ROOT, 'dist', 'index.html'));
}

if (!isPrimary) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(createWindow);
}
