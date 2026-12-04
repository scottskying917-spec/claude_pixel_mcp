import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { spawn } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { displayPath, resolveDataPaths } from '../shared/data-paths.ts';
import { redactHome } from '../shared/redact.ts';
import { checkDataDir, formatDoctor, runDoctor, type FsReader } from '../shared/doctor.ts';
import { launchPlan, loadLastProject, saveLastProject, type SpawnPlan } from '../shared/launcher.ts';
import type { OfficeSnapshot, OfficeStateDump } from '../shared/types.ts';
import { startOfficeStore, type OfficeStore } from './services/office-store.ts';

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

/** Prints a one-line message to stderr, with `~` for the home dir. */
const warn = (message: string) => writeSync(2, `pixel-office: ${redactHome(message, HOME)}\n`);

/** Prints a one-line error to stderr and exits right away (2: usage or config, 1: runtime). */
function die(message: string, code: number): never {
  warn(message);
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
const projectArg = project ? resolve(project) : undefined;
const USER_DATA = app.getPath('userData');
/** `--launch` learns its project only from the folder dialog, so callers resolve paths for the project they have. */
const dataPaths = (projectDir: string | undefined) => resolveDataPaths({ dataDir, homeDir: HOME, userDataDir: USER_DATA, projectDir });

let mainWindow: BrowserWindow | null = null;
let store: OfficeStore | undefined;

/** Starts the one office store for `projectDir`, pushing each snapshot to every window; stops it before quitting. */
function startStore(projectDir: string | undefined): OfficeStore {
  const push = (snapshot: OfficeSnapshot) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('office:snapshot', snapshot);
    }
  };
  store = startOfficeStore({ paths: dataPaths(projectDir), homeDir: HOME, onSnapshot: push, onError: (error) => warn(`office data: ${(error as Error).message}`) });
  app.once('before-quit', () => store?.close());
  return store;
}

// The renderer asks once at startup, then follows 'office:snapshot' pushes.
ipcMain.handle('office:get-snapshot', async () => {
  if (!store) throw new Error('the office store has not started');
  await store.initialLoad();
  return store.snapshot();
});

// The preload asks once at startup; later changes are pushed as 'window-focus'.
ipcMain.on('window-focus-get', (event) => {
  event.returnValue = BrowserWindow.fromWebContents(event.sender)?.isFocused() ?? false;
});

function createWindow(show: boolean, projectDir?: string): BrowserWindow {
  const window = new BrowserWindow({
    show,
    width: 960,
    height: 672,
    useContentSize: true,
    resizable: false,
    autoHideMenuBar: true,
    // A drive root (C:\) has an empty basename, so it is shown whole.
    title: projectDir ? `Pixel Office: ${basename(projectDir) || projectDir}` : 'Pixel Office',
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
  window.on('page-title-updated', (event) => event.preventDefault()); // the title names the project, not the page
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
  const loading = startStore(projectArg).initialLoad();
  const window = createWindow(false);
  // A missing or broken dist/ fails now, not after the full timeout.
  window.webContents.once('did-fail-load', (_event, _code, description) => die(`the office page failed to load: ${description}`, 1));
  await loading;
  // Ready means the scene is drawn and the renderer has applied a loaded snapshot.
  const office: OfficeStateDump = await window.webContents.executeJavaScript(`new Promise((done) => {
    const poll = () => (window.__pixelOffice && window.__pixelOffice.state().snapshotSeq > 0 ? done(window.__pixelOffice.state()) : setTimeout(poll, 50));
    poll();
  })`);
  const paths = dataPaths(projectArg);
  finish(JSON.stringify({ office, dataDir: paths.dataDir && displayPath(paths.dataDir, HOME), mode: paths.mode }), 0);
}

/** Opens the office for `projectDir`, or focuses the window already open (one window until M4). */
function openOffice(projectDir: string | undefined): void {
  // Isolated runs skip the lock so they never touch the user's window.
  if (!dataDir && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    startStore(projectDir);
    mainWindow = createWindow(true, projectDir);
    mainWindow.on('closed', () => (mainWindow = null));
  });
}

/** `wt.exe` is an app execution alias: `existsSync` follows the link and reports false, `lstat` sees it. */
const linkExists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** Starts the terminal detached and resolves once it started or failed; a failure only warns, the office is still useful. */
function spawnTerminal({ file, args, cwd, env }: SpawnPlan): Promise<void> {
  const failed = (error: unknown) => warn(`could not open the terminal: ${(error as Error).message}`);
  return new Promise((done) => {
    try {
      const child = spawn(file, args, { detached: true, stdio: 'ignore', cwd, windowsHide: false, env: { ...process.env, ...env } });
      child.once('spawn', () => {
        child.unref();
        done();
      });
      child.once('error', (error) => {
        failed(error);
        done();
      });
    } catch (error) {
      failed(error);
      done();
    }
  });
}

/** `--launch`: picks a project (`--project` or a folder dialog), opens Claude Code there in a terminal, then the office for it. */
async function launch(): Promise<void> {
  await app.whenReady();
  const configFile = join(app.getPath('userData'), 'launcher.json');
  let dir = projectArg;
  if (dir === undefined) {
    const picked = await dialog.showOpenDialog({ title: 'Open a project in Claude Code', properties: ['openDirectory'], defaultPath: loadLastProject(configFile) });
    if (picked.canceled || picked.filePaths.length === 0) return app.exit(0);
    dir = picked.filePaths[0];
  }
  if (!diskReader.stat(dir)?.isDirectory) die(`--launch: not a folder: ${displayPath(dir, HOME)}`, 2);
  try {
    saveLastProject(configFile, dir);
  } catch (error) {
    warn(`could not remember the project: ${(error as Error).message}`);
  }
  await spawnTerminal(launchPlan({ projectDir: dir, env: process.env, execPath: process.execPath, exists: linkExists }));
  openOffice(dir);
}

const fatal = checkDataDir(dataDir, HOME, diskReader);
if (fatal) {
  die(fatal, 2);
} else if (process.argv.includes('--doctor')) {
  finish(formatDoctor(runDoctor(app.getVersion(), dataPaths(projectArg), diskReader), HOME), 0);
} else {
  if (dataDir) app.setPath('userData', join(dataDir, 'electron-user-data'));
  if (process.argv.includes('--launch')) {
    launch().catch((error: unknown) => die(`--launch failed: ${(error as Error).message}`, 1));
  } else if (process.argv.includes('--dump-state')) {
    setTimeout(() => die(`the office did not publish its state within ${DUMP_TIMEOUT_MS} ms`, 1), DUMP_TIMEOUT_MS);
    app
      .whenReady()
      .then(dumpState)
      .catch((error: unknown) => die(`--dump-state failed: ${(error as Error).message}`, 1));
  } else {
    openOffice(projectArg);
  }
}
