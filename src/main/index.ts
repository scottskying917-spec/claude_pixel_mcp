import { app, BrowserWindow, dialog, ipcMain, Notification } from 'electron';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { cabinetSpec } from '../shared/cabinet.ts';
import { appUserModelId, defaultUserDataDir, displayPath, resolveDataPaths } from '../shared/data-paths.ts';
import { packagedAgyHookSnippet, packagedHookSnippet } from '../shared/hook-snippet.ts';
import { idleArgs } from '../shared/idle-settings.ts';
import { folderName, redactHome } from '../shared/redact.ts';
import { checkDataDir, formatDoctor, runDoctor, type FsReader } from '../shared/doctor.ts';
import { ACCOUNTS, controllerOfAccount, defaultAgyModel, isAccountAction, isAccountId, pickDefaultController, refusedProgramText, type AccountStatus } from '../shared/accounts.ts';
import { accountLaunchPlan, launchTarget, loadLauncher, saveLauncher, switchLaunchPlan, terminalTab, writeTextAtomic, type SpawnPlan, type TerminalTab } from '../shared/launcher.ts';
import { loadOfficeSettings, saveOfficeSettings } from '../shared/office-settings.ts';
import { MAX_PINNED_ROOMS, roomColor, type ProjectOf } from '../shared/rooms.ts';
import { startMode } from '../shared/start-mode.ts';
import type { SetupResult } from '../shared/setup.ts';
import { STATUSLINE_SCRIPT } from '../shared/statusline.ts';
import { linkExists } from '../shared/system-exe.ts';
import type { ClaudeLaunch, CodexLaunch, ControllerId, FindMeEvent, OfficeSnapshot, OfficeStateDump, RoomSwitch, SwitchLaunchChoice, UpdateState } from '../shared/types.ts';
import { parseManifest } from '../shared/manifest.ts';
import { assumesFocus, takesInput } from '../shared/window-focus.ts';
import { createAccountsService, type AccountsService } from './services/accounts-service.ts';
import { createAgyConversationsService } from './services/agy-conversations-service.ts';
import { createClaudeConversationsService } from './services/claude-conversations-service.ts';
import { createAgyModelsService, type AgyModelsService } from './services/agy-models-service.ts';
import { listCabinet, readCabinetItem } from './services/cabinet-reader.ts';
import { controllerFor, loadControllers, ownController, saveControllers, withController, type SavedControllers } from './services/controller-store.ts';
import { createCustomSoundReader, type CustomSoundReader } from './services/custom-sound.ts';
import { createModelSwitch, type ModelSwitch } from './services/model-switch-service.ts';
import { createSetupService, type SetupService, type SetupTarget } from './services/setup-service.ts';
import { bringToFront, createNotifier, findMeToast, onToastClick, type Notifier } from './services/notifier.ts';
import { folderKey, startOfficeStore, type OfficeStore } from './services/office-store.ts';
import { UPDATE_CHECK_MS, createUpdateService, electronUpdaterBackend, fakeUpdateBackend, updaterLog, type UpdateService } from './services/update-service.ts';
import { createWorkflowService, type WorkflowService } from './services/workflow-service.ts';

const APP_ROOT = resolve(import.meta.dirname, '..', '..');
const HOME = homedir();
const DUMP_TIMEOUT_MS = 20_000;
/**
 * A one-shot command's longest wait for its output to flush. Started from a GUI process (the uninstaller's ExecWait),
 * the exe may have no stdout whose write ever completes, and the uninstaller would wait for it forever.
 */
const FINISH_TIMEOUT_MS = 3_000;
/** `--unsetup`'s ceiling, whatever goes wrong: the uninstaller waits on it. */
const UNSETUP_TIMEOUT_MS = 10_000;
const MODE = startMode(process.argv, app.isPackaged);

// An installed app's Claude Code, agy and Codex (`--hook --codex`) hook (M6 D4) records its event and leaves in the
// entry, boot.ts, before this file and all it imports are loaded. Started on this file directly, `--hook` has no hook
// to run.
if (MODE === 'hook') {
  process.stderr.write('pixel-office: --hook runs from the app entry (dist-electron/main/boot.js)\n');
  process.exit(2);
}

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

/** Prints a one-line message to stderr, with `~` for the home dir; with no stderr (a GUI parent), nothing. */
function warn(message: string): void {
  try {
    writeSync(2, `pixel-office: ${redactHome(message, HOME)}\n`);
  } catch {
    // Nowhere to say it.
  }
}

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
    setTimeout(() => app.exit(code), FINISH_TIMEOUT_MS);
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
// The package's productName would move userData to %APPDATA%\Pixel Office, away from the hook's folder (M6 D2).
app.setPath('userData', defaultUserDataDir(process.platform, process.env, HOME));
const USER_DATA = app.getPath('userData');
/** `--launch` learns its project only from the folder dialog, so callers resolve paths for the project they have. */
/** Codex's own folder when the user moved it (its hooks.json lives there); an isolated run never reads it. */
const codexHome = process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : undefined;
const dataPaths = (projectDir: string | undefined) => resolveDataPaths({ dataDir, homeDir: HOME, userDataDir: USER_DATA, projectDir, codexHome });

let mainWindow: BrowserWindow | null = null;
let store: OfficeStore | undefined;
/** `controller.json` as last read or written: each room's controller (12/10 第 11 點). */
let controllers: SavedControllers = { found: false, fallback: { controller: 'claude', claude: null, codex: null }, projects: {} };
let modelSwitch: ModelSwitch | undefined;
let notifier: Notifier | undefined;
let customSound: CustomSoundReader | undefined;
let updates: UpdateService | undefined;
let workflow: WorkflowService | undefined;
/** The project the cabinet lists: the current room's, as the model switch's `knownProject`. */
let cabinetProject: () => string | undefined = () => projectArg;
/** That room's name as its tab shows it: twin folders of one name are told apart (優化第 4 點). */
let cabinetLabel: () => string | null = () => null;

/** Toasts name the creature as the inspect card does, from the sprite manifest; the model id when it cannot be read. */
const CREATURE_NAMES: ReadonlyMap<string, string> = (() => {
  try {
    return new Map(parseManifest(JSON.parse(readFileSync(join(APP_ROOT, 'dist', 'sprites', 'manifest.json'), 'utf8'))).map((s) => [s.id, s.name]));
  } catch {
    return new Map();
  }
})();
/** Shown toasts, held so Windows keeps their click handler alive; the oldest are let go. */
const liveToasts: Notification[] = [];

/**
 * A silent Tier 1 toast (D6); a click brings the office to the front, and switches to the call's room when it came from
 * another (12/10 第 11 點), or opens the model menu for Opus running out (M5). Never called in isolated mode.
 */
function showToast(event: FindMeEvent): void {
  if (!Notification.isSupported()) return;
  const toast = new Notification({ ...findMeToast(event, CREATURE_NAMES), silent: true });
  toast.on('click', () => onToastClick(event, mainWindow, store?.currentRoom().id ?? null));
  liveToasts.push(toast);
  if (liveToasts.length > 10) liveToasts.shift();
  toast.show();
}

/** Sends to every live window. */
function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload);
  }
}

/**
 * What the one-click setup (12/9 第 1 點) points Claude Code and agy at: this exe, and the status line script next to
 * main in the app. Offered by an installed app, and by an isolated run, where a test may name the exe
 * (`PIXEL_OFFICE_FAKE_EXE`) since node_modules' electron.exe is not one the setup recognises; never by a source
 * checkout in default mode, which would point the user's real settings at the checkout. The service picks the status
 * line's shell from the settings it edits.
 */
function setupTarget(): SetupTarget | null {
  if (!app.isPackaged && !dataDir) return null;
  const exe = (dataDir && process.env.PIXEL_OFFICE_FAKE_EXE) || process.execPath;
  return { exe, script: join(APP_ROOT, 'dist-electron', 'hook', STATUSLINE_SCRIPT) };
}

let accountsService: AccountsService | undefined;
/** The one accounts service (12/9 第 4 點): the real CLIs in default mode, the test's fakes in isolated mode; each runs in the home folder. */
function accounts(): AccountsService {
  accountsService ??= createAccountsService({ env: process.env, cwd: dataDir ?? HOME, exists: linkExists, execPath: process.execPath });
  return accountsService;
}

/**
 * A start with no `controller.json` (L4): the first of Claude Code, agy and Codex that is logged in takes over the
 * office's display and the menu's starting row (`pickDefaultController`). Nothing is saved and no terminal opens;
 * Claude Code, or none, changes nothing. A switch made meanwhile wins.
 */
async function showDefaultController(controllerFile: string, office: OfficeStore, agyModels: AgyModelsService): Promise<void> {
  const controller = await pickDefaultController(
    (id) => accounts().checkOne(id),
    async (id) => controllerOfAccount(id, id === 'agy' ? defaultAgyModel((await agyModels.load()).all.map((m) => m.id)) : null),
  );
  if (controller !== null && controller !== 'claude' && !loadControllers(controllerFile).found && office.snapshot().controller === 'claude') office.setController(controller, null);
}

let setupService: SetupService | undefined;
/** The one setup service: the user's home in default mode, the data dir's `home` in isolated mode. */
function setup(): SetupService {
  const paths = dataPaths(undefined);
  setupService ??= createSetupService({ paths: { ...paths, statusline: paths.sources.statusline! }, target: setupTarget(), readOnly: MODE === 'dump-state' });
  return setupService;
}

/** userData files. Only after the isolated-mode `setPath` below, so a test never writes the user's real profile. */
const userDataFile = (name: string) => join(app.getPath('userData'), name);

/**
 * Starts the one office store on `projectDir` (else the room the office was on last), with the rooms pinned in
 * `launcher.json`, pushing each snapshot to every window; stops it before quitting. Each room's saved controller is in
 * place before the first snapshot. The model switch, the cabinet and new terminals work in the current room's folder.
 * With `notify` false (`--dump-state`, which only reads), no creature comes to find the player: nothing is logged and
 * no toast shows, even when a live event arrives while the dump waits for the page.
 */
function startStore(projectDir: string | undefined, { notify }: { notify: boolean }): OfficeStore {
  const launcherFile = userDataFile('launcher.json');
  const start = projectDir ?? lastFolder(launcherFile);
  const paths = dataPaths(start);
  const controllerFile = userDataFile('controller.json');
  controllers = loadControllers(controllerFile);
  const findMe = createNotifier({
    logPath: paths.findMeLog,
    homeDir: HOME,
    isolated: paths.mode === 'isolated',
    showToast,
    send: (event) => broadcast('office:find-me', event),
    onError: (error) => warn(`find-me log: ${(error as Error).message}`),
  });
  notifier = findMe;
  customSound = notify
    ? createCustomSoundReader({
        dir: paths.customSoundDir,
        isolated: paths.mode === 'isolated',
        onWarn: (message) => warn(message),
      })
    : undefined;
  const office = startOfficeStore({
    paths,
    homeDir: HOME,
    projectDir: start,
    pinned: loadLauncher(launcherFile).projects.filter(isFolder),
    controllerOf: (project) => controllerFor(controllers, project),
    onSnapshot: (snapshot) => {
      broadcast('office:snapshot', snapshot);
      showRoomTitle(snapshot);
    },
    onCalls: notify ? (calls) => findMe.notify(calls) : undefined,
    onError: (error) => warn(`office data: ${(error as Error).message}`),
  });
  store = office;
  app.once('before-quit', () => office.close());
  const agyModels = createAgyModelsService({ mode: paths.mode, cachePath: paths.agyModels });
  void agyModels.load(); // warm, so the first menu opens without waiting on agy
  const currentProject = () => roomFolder(office.currentRoom());
  cabinetProject = currentProject;
  cabinetLabel = () => office.currentRoom().label;
  modelSwitch = createModelSwitch({
    agyModels,
    // Read on every menu, never cached: a conversation from a minute ago must show.
    agyConversations: createAgyConversationsService({ agyDir: paths.agyDataDir, homeDir: HOME }),
    claudeConversations: createClaudeConversationsService({ projectsDir: paths.claudeProjectsDir, homeDir: HOME }),
    isDirectory: isFolder,
    knownProject: currentProject,
    projectLabel: () => office.currentRoom().label,
    // Isolated runs never open a dialog: it would block a test.
    pickProject: dataDir ? undefined : () => pickProject(office),
    openTerminal: (controller: ControllerId, dir: string, launch: SwitchLaunchChoice, claude: ClaudeLaunch | null, codex: CodexLaunch | null, projectDir: string) =>
      spawnTerminal(switchLaunchPlan({ projectDir: dir, controller, launch, claude, codex, tab: projectTab(projectDir), env: process.env, execPath: process.execPath, exists: linkExists })),
    saved: () => controllerFor(controllers, office.currentRoom()),
    codexAccount: () => accounts().known('codex'),
    checkCodex: () => accounts().checkOne('codex'),
    persist: (next) => {
      const updated = withController(controllers, office.currentRoom(), next);
      saveControllers(controllerFile, updated);
      controllers = updated;
    },
    store: { snapshot: () => office.snapshot(), setController: (controller, claude) => office.setController(controller, claude) },
  });
  // The workflow board (M8): the only writer of workflow.json and the rules file. `--dump-state` only reads.
  const board = createWorkflowService({
    file: paths.workflowFile,
    rulesFile: paths.workflowRules,
    homeDir: HOME,
    agyModels: () => agyModels.load(),
    quotaInputs: () => office.quotaInputs(),
    controller: () => office.snapshot().controller,
    codexAccount: () => accounts().known('codex'),
    // The board's calls belong to no room: whichever is current shows them.
    notify: notify ? (calls) => findMe.notify(calls.map((call) => ({ ...call, room: null }))) : undefined,
    onStatus: (status) => broadcast('office:workflow', status),
    onError: (error) => warn(`workflow: ${(error as Error).message}`),
  });
  workflow = board;
  app.once('before-quit', () => board.close());
  // `--dump-state` reports what is saved, and runs no status command.
  if (notify && !controllers.found) void office.initialLoad().then(() => showDefaultController(controllerFile, office, agyModels)).catch((error: unknown) => warn(`default controller: ${(error as Error).message}`));
  return office;
}

const isFolder = (path: string) => diskReader.stat(path)?.isDirectory === true;

/** The last room's folder, while it is still a folder. */
function lastFolder(launcherFile: string): string | undefined {
  const last = loadLauncher(launcherFile).lastProject;
  return last !== undefined && isFolder(last) ? last : undefined;
}

/**
 * A room's folder, while it is one. One that only an event named (its cwd) is inside the data dir in an isolated run
 * (the office store's rule); a pinned one came from the test itself.
 */
const roomFolder = ({ dir }: { dir: string | null }): string | undefined => (dir !== null && isFolder(dir) ? dir : undefined);

/** The window's title names the current room's project (12/10 第 11 點). */
const titleOf = (name: string | null) => (name === null ? 'Pixel Office' : `Pixel Office: ${name}`);

function showRoomTitle(snapshot: OfficeSnapshot): void {
  const title = titleOf(snapshot.rooms.find((r) => r.current)?.name ?? null);
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.getTitle() !== title) mainWindow.setTitle(title);
}

/**
 * The folder dialog, over the office when it is open; undefined on cancel. Isolated runs never show one: they read the
 * folder from `<dataDir>/pick-folder.txt`, and no such file is a cancel.
 */
async function pickFolder(title: string, defaultPath: string | undefined): Promise<string | undefined> {
  if (dataDir) {
    try {
      return readFileSync(join(dataDir, 'pick-folder.txt'), 'utf8').trim() || undefined;
    } catch {
      return undefined;
    }
  }
  const options = { title, properties: ['openDirectory' as const], defaultPath };
  const picked = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
  return picked.canceled ? undefined : picked.filePaths[0];
}

/**
 * The model switch's folder, when the current room has none: the picked folder's room becomes current and pinned, as
 * 「＋」 makes it, before the terminal opens there, so the controller is saved for it. Undefined on a cancel.
 */
async function pickProject(office: OfficeStore): Promise<string | undefined> {
  const picked = await pickFolder('選擇新終端機要開啟的專案資料夾', loadLauncher(userDataFile('launcher.json')).lastProject);
  const dir = picked === undefined ? undefined : resolve(picked);
  if (dir === undefined || !isFolder(dir) || office.addRoom(dir) === null) return undefined;
  rememberRooms(office);
  return dir;
}

/** Remembers `dir` as the room a double-click opens, pinned, keeping the other pinned rooms. */
function rememberProject(launcherFile: string, dir: string): void {
  const { projects } = loadLauncher(launcherFile);
  saveLauncherOrWarn(launcherFile, { lastProject: dir, projects: projects.includes(dir) ? projects : [...projects, dir].slice(-MAX_PINNED_ROOMS) });
}

/**
 * Remembers the rooms as they are now: the pinned ones, and the current one's folder for the next double-click when
 * it is pinned (a room that only showed up by its work is not one to open on).
 */
function rememberRooms(office: OfficeStore): void {
  if (MODE === 'dump-state') return;
  const launcherFile = userDataFile('launcher.json');
  const current = office.currentRoom();
  saveLauncherOrWarn(launcherFile, { lastProject: (current.pinned ? roomFolder(current) : undefined) ?? loadLauncher(launcherFile).lastProject, projects: office.pinnedDirs() });
}

function saveLauncherOrWarn(launcherFile: string, config: Parameters<typeof saveLauncher>[1]): void {
  try {
    saveLauncher(launcherFile, config);
  } catch (error) {
    warn(`could not remember the project: ${(error as Error).message}`);
  }
}

function requireSwitch(): ModelSwitch {
  if (!modelSwitch) throw new Error('the office store has not started');
  return modelSwitch;
}

// The renderer asks once at startup, then follows 'office:snapshot' pushes.
ipcMain.handle('office:get-snapshot', async () => {
  const office = requireStore();
  await office.initialLoad();
  return office.snapshot();
});

// The menu (U3) asks for its rows, then for a controller's conversations (12/8), then for one controller id and a
// launch choice. Every other argument is ignored: the renderer never names a folder, a command or a prompt.
ipcMain.handle('model-switch:list', (_event, options: unknown) => {
  const asked = options as { refresh?: unknown } | null | undefined;
  return requireSwitch().list({ refresh: asked?.refresh === true });
});
ipcMain.handle('model-switch:conversations', (_event, controller: unknown) => requireSwitch().conversations(controller));
ipcMain.handle('model-switch:select', (_event, controller: unknown, choice: unknown, claude: unknown, codex: unknown) => requireSwitch().select(controller, choice, claude, codex));

// The accounts window (12/9 第 4 點): it asks for every account's state while it is open, and for a terminal that runs
// one official command. Main checks both names; the renderer never names a command or a folder.
ipcMain.handle('accounts:check', (): Promise<AccountStatus[]> => accounts().check());
ipcMain.handle('accounts:run', async (_event, id: unknown, action: unknown): Promise<{ ok: true } | { ok: false; error: string }> => {
  if (!isAccountId(id) || !isAccountAction(action) || ACCOUNTS[id].actions[action] === undefined) return { ok: false, error: 'not an action of the accounts window' };
  // In the home folder, never a project's (審查第 1 點); isolated runs stay in the data dir.
  try {
    const launch = accountLaunchPlan({ id, action, homeDir: dataDir ?? HOME, env: process.env, execPath: process.execPath, exists: linkExists });
    if (!launch.ok) return { ok: false, error: refusedProgramText(id, action, launch.reason) };
    const opened = await spawnTerminal(launch.plan);
    return opened ? { ok: true } : { ok: false, error: '開不了終端機' };
  } catch (error) {
    warn(`accounts terminal: ${(error as Error).message}`);
    return { ok: false, error: '開不了終端機' };
  }
});

// The workflow board (M8): the renderer asks for the board, and sends an assignment, an expiry choice or a template id.
// Main checks every one of them; the renderer never names a file or a model id outside the fixed options.
function requireWorkflow(): WorkflowService {
  if (!workflow) throw new Error('the office store has not started');
  return workflow;
}
ipcMain.handle('workflow:get', () => requireWorkflow().get());
ipcMain.handle('workflow:status', () => requireWorkflow().status());
ipcMain.handle('workflow:apply', (_event, assignment: unknown, expiry: unknown) => requireWorkflow().apply(assignment, expiry));
ipcMain.handle('workflow:disable', () => requireWorkflow().disable());
ipcMain.handle('workflow:save-template', (_event, assignment: unknown) => requireWorkflow().saveTemplate(assignment));
ipcMain.handle('workflow:delete-template', (_event, id: unknown) => requireWorkflow().deleteTemplate(id));

// One-click setup (12/9 第 1 點): the window asks for the state, then for an install of the items it names or for a
// removal; main checks the names, and every write asks first in the window. `--dump-state` never opens it by itself.
ipcMain.handle('setup:get', () => ({ ...setup().get(), ...(MODE === 'dump-state' ? { prompt: false } : {}) }));
ipcMain.handle('setup:install', (_event, ids: unknown): SetupResult => setup().install(ids));
ipcMain.handle('setup:remove', (): SetupResult => setup().remove());
ipcMain.handle('setup:dismiss', () => {
  try {
    setup().dismiss();
  } catch (error) {
    warn(`could not remember the setup window: ${(error as Error).message}`);
  }
});

// The tutorial (12/10 第 7 點) opens by itself on the first start only: the renderer asks whether it has been seen, and
// says when it opened it. `--dump-state` reads it as seen, so it never opens one, and writes nothing.
const settingsFile = () => dataPaths(undefined).settingsFile;
ipcMain.handle('tutorial:seen', (): boolean => MODE === 'dump-state' || loadOfficeSettings(settingsFile()).tutorialSeen);
ipcMain.handle('tutorial:mark-seen', () => {
  if (MODE === 'dump-state') return;
  try {
    saveOfficeSettings(settingsFile(), { ...loadOfficeSettings(settingsFile()), tutorialSeen: true });
  } catch (error) {
    warn(`could not remember the tutorial: ${(error as Error).message}`);
  }
});

// AI 找我 (M3): the log window asks for the newest calls; new ones are pushed as 'office:find-me'.
ipcMain.handle('find-me:list', () => {
  if (!notifier) throw new Error('the office store has not started');
  return notifier.list();
});
ipcMain.handle('find-me:sound', () => customSound?.read() ?? null);

// The file cabinet (M3 D8) is read-only: the renderer lists, then reads by an id from the list. It never names a path.
const currentCabinet = () => cabinetSpec({ dataDir, homeDir: HOME, projectDir: cabinetProject(), projectLabel: cabinetLabel() });
ipcMain.handle('cabinet:list', () => listCabinet(currentCabinet(), HOME));
ipcMain.handle('cabinet:read', (_event, id: unknown) => readCabinetItem(currentCabinet(), HOME, id));

function requireStore(): OfficeStore {
  if (!store) throw new Error('the office store has not started');
  return store;
}

// The tabs at the top (12/10 第 11 點): the renderer names a room only by the id its snapshot gave, and never a folder.
ipcMain.handle('room:switch', (_event, id: unknown): RoomSwitch | null => {
  const office = requireStore();
  const calls = typeof id === 'number' ? office.switchRoom(id) : null;
  if (calls === null) return null;
  rememberRooms(office);
  return { snapshot: office.snapshot(), calls };
});
ipcMain.handle('room:unpin', (_event, id: unknown): boolean => {
  const office = requireStore();
  const unpinned = typeof id === 'number' && office.unpinRoom(id);
  if (unpinned) rememberRooms(office);
  return unpinned;
});

/**
 * 「＋」: asks for a folder. Its project's room is pinned and switched to; a new one also gets a new terminal in it
 * (`openRoomTerminal`). A cancel, a folder that is not one, or a click while one is being asked change nothing (null).
 */
let addingRoom = false;
ipcMain.handle('room:add', async (): Promise<RoomSwitch | null> => {
  const office = requireStore();
  if (addingRoom) return null;
  addingRoom = true;
  try {
    const picked = await pickFolder('選擇要加進辦公室的專案資料夾', roomFolder(office.currentRoom()));
    const dir = picked === undefined ? undefined : resolve(picked);
    const added = dir !== undefined && isFolder(dir) ? office.addRoom(dir) : null;
    if (dir === undefined || added === null) return null;
    rememberRooms(office);
    if (added.created) await openRoomTerminal(dir, office.currentRoom());
    return { snapshot: office.snapshot(), calls: added.calls };
  } finally {
    addingRoom = false;
  }
});

/**
 * The tab of a terminal the office opens for the project in `projectDir` (12/10 分頁), where it runs or not (a resumed
 * conversation runs where it started): that folder's room's name and colour, looked up by the folder, as the current
 * room may change while the terminal is on its way; with no such room (an office that did not start), the folder's
 * name in its own colour. Never a path.
 */
function projectTab(projectDir: string): TerminalTab | null {
  const room = store?.roomTab(projectDir) ?? null;
  return room !== null ? terminalTab(room.label, room.color) : terminalTab(folderName(projectDir, HOME), roomColor(folderKey(projectDir)));
}

/**
 * A new room's terminal (審查第 3 點): never an autonomous run, so the CLI starts alone with no hand-off prompt. A
 * project with its own saved controller gets that one, once it passes the checks a switch makes; any other gets plain
 * Claude Code, as a double-click opens it. Nothing is saved. A failure only warns.
 */
async function openRoomTerminal(dir: string, project: ProjectOf): Promise<void> {
  const own = ownController(controllers, project);
  const { controller, claude, codex } = own !== null && (await requireSwitch().mayStart(own.controller)) ? own : { controller: 'claude' as const, claude: null, codex: null };
  try {
    await spawnTerminal(switchLaunchPlan({ projectDir: dir, controller, launch: { kind: 'interactive' }, claude: controller === 'claude' ? claude : null, codex: controller === 'codex' ? codex : null, tab: projectTab(dir), env: process.env, execPath: process.execPath, exists: linkExists }));
  } catch (error) {
    warn(`could not open the terminal: ${(error as Error).message}`);
  }
}

// A new version (auto-update): the renderer asks once, then follows 'office:update' pushes; a click or Enter starts it.
ipcMain.handle('update:get', (): UpdateState => updates?.state() ?? { phase: 'none' });
ipcMain.handle('update:start', () => updates?.begin());

// The preload asks once at startup; later changes are pushed as 'window-focus'.
ipcMain.on('window-focus-get', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  event.returnValue = window !== null && officeTakesInput(window);
});

const assumeFocus = assumesFocus(dataDir !== undefined, process.env);
/** The app's window last focused, or asked to focus: what `takesInput` counts while another program has the OS focus. */
let lastFocused: BrowserWindow | null = null;
const officeTakesInput = (window: BrowserWindow): boolean =>
  takesInput({ own: window.isFocused(), appFocused: BrowserWindow.getFocusedWindow() !== null, last: lastFocused === window }, assumeFocus);
const sendFocus = (window: BrowserWindow): void => {
  if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('window-focus', officeTakesInput(window));
};
if (assumeFocus) {
  // Every window hears again once the app's focus has moved: a window's own blur comes before the next one's focus.
  const settle = () => setImmediate(() => BrowserWindow.getAllWindows().forEach(sendFocus));
  app.on('browser-window-focus', (_event, window) => {
    lastFocused = window;
    settle();
  });
  app.on('browser-window-blur', settle);
  // A new window counts as focused, and a test that focuses one from main moves the focus even when the OS keeps it
  // elsewhere. A closed one hands it on, as the OS would: to its parent, else the first window left (the office).
  app.on('browser-window-created', (_event, window) => {
    lastFocused = window;
    settle();
    const parent = window.getParentWindow();
    const focus = window.focus.bind(window);
    window.focus = () => {
      lastFocused = window;
      focus();
      settle();
    };
    window.once('closed', () => {
      if (lastFocused !== window) return;
      lastFocused = parent !== null && !parent.isDestroyed() ? parent : (BrowserWindow.getAllWindows().find((w) => w !== window && !w.isDestroyed()) ?? null);
      settle();
    });
  });
}

function createWindow(show: boolean, title: string): BrowserWindow {
  const window = new BrowserWindow({
    show,
    width: 960,
    height: 672,
    useContentSize: true,
    resizable: false,
    autoHideMenuBar: true,
    title,
    backgroundColor: '#1d1b26',
    webPreferences: {
      preload: join(APP_ROOT, 'dist-electron', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The preload reads them from its argv: the renderer plays the find-me sound muted in isolated runs (D7), and a
      // test may make the creatures idle (M4 D5). The idle variables never reach a normal window.
      additionalArguments: [...(dataDir ? ['--pixel-office-isolated'] : []), ...idleArgs(dataDir !== undefined, process.env)],
    },
  });
  // The office is the only page this window shows: no popups, no drag-and-drop or link navigation.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.on('page-title-updated', (event) => event.preventDefault()); // the title names the room's project, not the page
  const send = () => sendFocus(window);
  window.on('focus', send);
  window.on('blur', send);
  window.webContents.on('did-finish-load', send);
  void window.loadFile(join(APP_ROOT, 'dist', 'index.html'));
  return window;
}

/** Boots the office in a hidden window and prints its state once the test API is published. */
async function dumpState(): Promise<void> {
  const started = startStore(projectArg, { notify: false });
  const loading = started.initialLoad();
  const window = createWindow(false, titleOf(started.currentRoom().label));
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

/**
 * Looks for new versions: GitHub Releases for the installed app in default mode, the test's fake in isolated mode, and
 * none in a development checkout. Problems go to `updater.log` in userData, never on screen.
 */
async function startUpdates(): Promise<void> {
  if (!dataDir && !app.isPackaged) return;
  const log = updaterLog({ file: userDataFile('updater.log'), homeDir: HOME });
  try {
    const backend = dataDir ? fakeUpdateBackend({ dataDir }) : await electronUpdaterBackend({ log });
    updates = createUpdateService({ backend, intervalMs: UPDATE_CHECK_MS, log, onState: (state) => broadcast('office:update', state) });
    updates.start();
    app.once('before-quit', () => updates?.stop());
  } catch (error) {
    log(`the updater did not start: ${(error as Error).message}`);
  }
}

/**
 * Opens the office on `projectDir`'s room once the app is ready; resolves once its store has started. The start already
 * holds the one-window lock.
 */
function openOffice(projectDir: string | undefined): Promise<void> {
  app.on('window-all-closed', () => app.quit());
  return app.whenReady().then(() => {
    const office = startStore(projectDir, { notify: true });
    mainWindow = createWindow(true, titleOf(office.currentRoom().label));
    mainWindow.on('closed', () => (mainWindow = null));
    void startUpdates();
  });
}

/** Starts the terminal detached; resolves true once it started, false (with a warning) if it failed. */
function spawnTerminal({ file, args, cwd, env }: SpawnPlan): Promise<boolean> {
  const failed = (error: unknown) => {
    warn(`could not open the terminal: ${(error as Error).message}`);
    return false;
  };
  return new Promise((done) => {
    try {
      const child = spawn(file, args, { detached: true, stdio: 'ignore', cwd, windowsHide: false, env: { ...process.env, ...env } });
      child.once('spawn', () => {
        child.unref();
        done(true);
      });
      child.once('error', (error) => done(failed(error)));
    } catch (error) {
      done(failed(error));
    }
  });
}

/**
 * `--unsetup` (the uninstaller, 12/9 第 1 點 S5): takes the office's hooks, status line and agy block out of the settings,
 * backing each file up first, and prints what it did. Never from a source checkout in default mode.
 */
function unsetup(): void {
  if (!app.isPackaged && !dataDir) die('--unsetup runs from the installed app, or with PIXEL_OFFICE_DATA_DIR', 2);
  // Anything thrown would leave Electron's error dialog up and the uninstaller waiting: it fails with exit 1 instead.
  try {
    const { changed, backups, errors } = setup().remove();
    const lines = ['Pixel Office unsetup', `removed: ${changed.length > 0 ? changed.join(', ') : 'nothing (none of the office settings were there)'}`, ...backups.map((b) => `backup: ${b}`), ...errors.map((e) => `error: ${e}`)];
    finish(lines.join('\n'), errors.length > 0 ? 1 : 0);
  } catch (error) {
    finish(`Pixel Office unsetup\nerror: ${redactHome((error as Error).message, HOME)}`, 1);
  }
}

/**
 * `--launch`, and a double-click: opens Claude Code in a terminal in the project, then the office for it. The project is
 * `--project`, else the last one, else (the first start) a folder dialog, whose cancel quits. A restart after an update
 * (`--updated`) opens the office only.
 */
async function launch(): Promise<void> {
  await app.whenReady();
  const configFile = userDataFile('launcher.json');
  const target = launchTarget({ projectArg, lastProject: lastFolder(configFile), updated: process.argv.includes('--updated') });
  const dir = target.ask ? await pickFolder('選擇要用 Claude Code 開啟的專案資料夾', undefined) : target.dir;
  if (target.ask && dir === undefined) return app.exit(0);
  if (dir !== undefined) {
    if (!isFolder(dir)) die(`--launch: not a folder: ${displayPath(dir, HOME)}`, 2);
    rememberProject(configFile, dir);
  }
  // The office first, so the terminal's tab takes its room's name and colour (12/10 分頁); one that fails to start
  // still leaves the terminal its folder's.
  await openOffice(dir).catch((error: unknown) => warn(`the office did not start: ${(error as Error).message}`));
  // A failed terminal only warns: the office is still useful.
  if (dir !== undefined && target.terminal) await spawnTerminal(switchLaunchPlan({ projectDir: dir, controller: 'claude', tab: projectTab(dir), env: process.env, execPath: process.execPath, exists: linkExists }));
}

/**
 * An installed app keeps `hook-snippet.json` (Claude Code) and `agy-hook-snippet.json` (agy's hooks.json) next to
 * events.jsonl, rewritten each start, for a user who would rather paste them than use the one-click setup (M6 D5).
 */
function writeHookSnippet(): void {
  const folder = dataDir ?? defaultUserDataDir(process.platform, process.env, HOME);
  // agy's snippet throws for an install path its command line cannot carry: that file is skipped, the office still opens.
  const snippets = { 'hook-snippet.json': () => packagedHookSnippet(process.execPath), 'agy-hook-snippet.json': () => packagedAgyHookSnippet(process.execPath) };
  for (const [name, snippet] of Object.entries(snippets)) {
    try {
      writeTextAtomic(join(folder, name), `${JSON.stringify(snippet(), null, 2)}\n`);
    } catch (error) {
      warn(`could not write ${name}: ${(error as Error).message}`);
    }
  }
}

// Toasts carry the app's id (D6), a development run's its own, and the find-me sound plays before the player has
// clicked the window (D7).
app.setAppUserModelId(appUserModelId(app.isPackaged));
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const fatal = checkDataDir(dataDir, HOME, diskReader);
if (fatal) {
  die(fatal, 2);
} else if (MODE === 'unsetup') {
  setTimeout(() => app.exit(1), UNSETUP_TIMEOUT_MS);
  unsetup();
} else if (MODE === 'doctor') {
  finish(formatDoctor(runDoctor(app.getVersion(), dataPaths(projectArg), diskReader, new Date()), HOME), 0);
} else if (MODE !== 'dump-state' && !dataDir && !app.requestSingleInstanceLock()) {
  // An office is open already: it comes to the front, and this start opens nothing, not even a dialog or a terminal.
  // Isolated runs skip the lock so they never touch the user's window.
  app.quit();
} else {
  app.on('second-instance', () => bringToFront(mainWindow));
  if (dataDir) app.setPath('userData', join(dataDir, 'electron-user-data'));
  // Only the modes a user starts; --dump-state stays read-only.
  if (app.isPackaged && (MODE === 'launch' || MODE === 'office')) writeHookSnippet();
  if (MODE === 'launch') {
    launch().catch((error: unknown) => die(`--launch failed: ${(error as Error).message}`, 1));
  } else if (MODE === 'dump-state') {
    setTimeout(() => die(`the office did not publish its state within ${DUMP_TIMEOUT_MS} ms`, 1), DUMP_TIMEOUT_MS);
    app
      .whenReady()
      .then(dumpState)
      .catch((error: unknown) => die(`--dump-state failed: ${(error as Error).message}`, 1));
  } else {
    void openOffice(projectArg);
  }
}
