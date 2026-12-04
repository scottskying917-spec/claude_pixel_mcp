import { app, BrowserWindow, ipcMain } from 'electron';
import { readdirSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { displayPath, redactHome, resolveDataPaths } from '../shared/data-paths.ts';
import { checkDataDir, formatDoctor, runDoctor, type FsReader } from '../shared/doctor.ts';
import type { OfficeStateDump } from '../shared/types.ts';

const APP_ROOT = resolve(import.meta.dirname, '..', '..');
const HOME = homedir();
const DUMP_TIMEOUT_MS = 20_000;

const diskReader: FsReader = {
  stat(path) {
    try {
      const s = statSync(path);
      return { isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs };
    } catch {
      return null;
    }
  },
  readText: (path) => readFileSync(path, 'utf8'),
  readDir: (path) => readdirSync(path),
};

/** Prints a one-line error to stderr and exits right away (2: usage or config, 1: runtime). */
function die(message: string, code: number): never {
  writeSync(2, `pixel-office: ${redactHome(message, HOME)}\n`);
  process.exit(code);
}

/** The value after `name`, or undefined when the flag is absent. A flag with no value is a usage error. */
const flagValue = (name: string): string | undefined => {
  const at = process.argv.indexOf(name);
  if (at < 0) return undefined;
  const value = process.argv[at + 1];
  return value === undefined || value.startsWith('--') ? die(`${name} needs a value`, 2) : value;
};

const outFile = flagValue('--out');

/** Prints `text` (or writes it to `--out <file>`) and exits once it is flushed, so a one-shot command never loses its output. */
function finish(text: string, code: number): void {
  if (outFile === undefined) {
    process.stdout.write(`${text}\n`, () => app.exit(code));
    return;
  }
  try {
    writeFileSync(resolve(outFile), `${text}\n`);
  } catch (error) {
    die(`cannot write --out file: ${(error as Error).message}`, 1);
  }
  app.exit(code);
}

/** Tests set PIXEL_OFFICE_DATA_DIR so a run never shares a profile, the lock, or a data file with the user's window. */
const rawDataDir = process.env.PIXEL_OFFICE_DATA_DIR;
const dataDir = rawDataDir ? resolve(rawDataDir) : undefined;
const project = flagValue('--project') ?? process.env.PIXEL_OFFICE_PROJECT;
const paths = resolveDataPaths({
  dataDir,
  homeDir: HOME,
  userDataDir: app.getPath('userData'),
  projectDir: project ? resolve(project) : undefined,
});

let mainWindow: BrowserWindow | null = null;

// The preload asks once at startup; later changes are pushed as 'window-focus'.
ipcMain.on('window-focus-get', (event) => {
  event.returnValue = BrowserWindow.fromWebContents(event.sender)?.isFocused() ?? false;
});

function createWindow(show: boolean): BrowserWindow {
  const window = new BrowserWindow({
    show,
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
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  const sendFocus = () => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('window-focus', window.isFocused());
  };
  window.on('focus', sendFocus);
  window.on('blur', sendFocus);
  window.webContents.on('did-finish-load', sendFocus);
  void window.loadFile(join(APP_ROOT, 'dist', 'index.html'));
  return window;
}

/** Boots the office in a hidden window and prints its state once the test API is published. */
async function dumpState(): Promise<void> {
  const window = createWindow(false);
  // A missing or broken dist/ fails now, not after the full timeout.
  window.webContents.once('did-fail-load', (_event, _code, description) => die(`the office page failed to load: ${description}`, 1));
  const office: OfficeStateDump = await window.webContents.executeJavaScript(`new Promise((done) => {
    const poll = () => (window.__pixelOffice ? done(window.__pixelOffice.state()) : setTimeout(poll, 50));
    poll();
  })`);
  finish(JSON.stringify({ office, dataDir: paths.dataDir && displayPath(paths.dataDir, HOME), mode: paths.mode }), 0);
}

const fatal = checkDataDir(dataDir, HOME, diskReader);
if (fatal) {
  die(fatal, 2);
} else if (process.argv.includes('--doctor')) {
  finish(formatDoctor(runDoctor(app.getVersion(), paths, diskReader), HOME), 0);
} else {
  if (dataDir) app.setPath('userData', join(dataDir, 'electron-user-data'));
  if (process.argv.includes('--dump-state')) {
    setTimeout(() => die(`the office did not publish its state within ${DUMP_TIMEOUT_MS} ms`, 1), DUMP_TIMEOUT_MS);
    app
      .whenReady()
      .then(dumpState)
      .catch((error: unknown) => die(`--dump-state failed: ${(error as Error).message}`, 1));
  } else if (dataDir || app.requestSingleInstanceLock()) {
    app.on('second-instance', () => {
      if (mainWindow?.isMinimized()) mainWindow.restore();
      mainWindow?.focus();
    });
    app.on('window-all-closed', () => app.quit());
    void app.whenReady().then(() => {
      mainWindow = createWindow(true);
      mainWindow.on('closed', () => (mainWindow = null));
    });
  } else {
    app.quit();
  }
}
