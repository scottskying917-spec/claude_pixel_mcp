// Sandboxed preloads cannot load ES modules, so this file compiles to CommonJS (index.cjs).
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AccountAction, AccountId, AccountStatus } from '../shared/accounts.ts';
import type { CabinetListData, CabinetReadResult, ClaudeLaunch, CodexLaunch, ControllerId, ConversationMenuData, CustomSoundData, FindMeEntry, FindMeEvent, ModelSwitchMenuData, ModelSwitchResult, OfficeSnapshot, RoomSwitch, SwitchLaunchChoice, UpdateState } from '../shared/types.ts';
import type { SetupData, SetupItemId, SetupResult } from '../shared/setup.ts';
import type { Assignment, ExpiryChoice, WorkflowBoardData, WorkflowResult, WorkflowStatus } from '../shared/workflow.ts';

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
  /**
   * The model switch menu's rows: main's last answers, or with `refresh` detected again, `agy models` past its cache
   * (12/9 D7) and Codex's login (12/10 第 9 點).
   */
  listModelOptions: (options?: { refresh?: boolean }): Promise<ModelSwitchMenuData> => ipcRenderer.invoke('model-switch:list', options),
  /** The menu's second step for `controller`: which conversation to open (12/8). */
  listConversations: (controller: ControllerId): Promise<ConversationMenuData> => ipcRenderer.invoke('model-switch:conversations', controller),
  /** Opens a new terminal for `controller` in the bound project, as `choice` asks, Claude Code as `claude` says, Codex as `codex` says; main checks all four and ignores anything else. */
  switchController: (controller: ControllerId, choice?: SwitchLaunchChoice, claude?: ClaudeLaunch, codex?: CodexLaunch): Promise<ModelSwitchResult> =>
    ipcRenderer.invoke('model-switch:select', controller, choice, claude, codex),
  /** Every account's CLI and login, checked now (12/9 第 4 點). */
  checkAccounts: (): Promise<AccountStatus[]> => ipcRenderer.invoke('accounts:check'),
  /** Opens a new terminal running the official command for `action` on `id`; main refuses any other pair. */
  runAccountAction: (id: AccountId, action: AccountAction): Promise<{ ok: true } | { ok: false; error: string }> => ipcRenderer.invoke('accounts:run', id, action),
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
  /** A tab or a number key (12/10 第 11 點): makes room `id` current. Null: no such room. */
  switchRoom: (id: number): Promise<RoomSwitch | null> => ipcRenderer.invoke('room:switch', id),
  /** 「＋」: main asks for a project folder, adds its room and switches there. Null: nothing changed. */
  addRoom: (): Promise<RoomSwitch | null> => ipcRenderer.invoke('room:add'),
  /** A tab's 「✕」: unpins room `id`. Resolves whether it was unpinned. */
  unpinRoom: (id: number): Promise<boolean> => ipcRenderer.invoke('room:unpin', id),
  /** A toast click for a call from another room: switch to the room of that id. Returns the unsubscribe function. */
  onOpenRoom(listener: (id: number) => void): () => void {
    const relay = (_event: IpcRendererEvent, id: number) => listener(id);
    ipcRenderer.on('office:open-room', relay);
    return () => ipcRenderer.removeListener('office:open-room', relay);
  },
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
  /** The workflow board (M8): every role's options with their quota, the templates and the expiry choices. */
  getWorkflow: (): Promise<WorkflowBoardData> => ipcRenderer.invoke('workflow:get'),
  /** The workflow last written; later changes are pushed through `onWorkflow`. */
  getWorkflowStatus: (): Promise<WorkflowStatus> => ipcRenderer.invoke('workflow:status'),
  /** Writes the rules file; main checks the assignment and the expiry choice and refuses anything else. */
  applyWorkflow: (assignment: Assignment, expiry: ExpiryChoice): Promise<WorkflowResult> => ipcRenderer.invoke('workflow:apply', assignment, expiry),
  /** Deletes the rules file, so new sessions follow CLAUDE.md again. */
  disableWorkflow: (): Promise<WorkflowResult> => ipcRenderer.invoke('workflow:disable'),
  saveWorkflowTemplate: (assignment: Assignment): Promise<WorkflowResult> => ipcRenderer.invoke('workflow:save-template', assignment),
  /** A custom template only; main refuses a built-in one. */
  deleteWorkflowTemplate: (id: string): Promise<WorkflowResult> => ipcRenderer.invoke('workflow:delete-template', id),
  /** Returns the unsubscribe function. */
  onWorkflow(listener: (status: WorkflowStatus) => void): () => void {
    const relay = (_event: IpcRendererEvent, status: WorkflowStatus) => listener(status);
    ipcRenderer.on('office:workflow', relay);
    return () => ipcRenderer.removeListener('office:workflow', relay);
  },
  /** The one-click setup's state (12/9 第 1 點): each item, and whether the window opens by itself. */
  getSetup: (): Promise<SetupData> => ipcRenderer.invoke('setup:get'),
  /** Installs the items named; main ignores any other name. */
  installSetup: (ids: SetupItemId[]): Promise<SetupResult> => ipcRenderer.invoke('setup:install', ids),
  /** Takes the office out of Claude Code's and agy's settings. */
  removeSetup: (): Promise<SetupResult> => ipcRenderer.invoke('setup:remove'),
  /** The setup window closed: main remembers the state it closed on. */
  dismissSetup: (): Promise<void> => ipcRenderer.invoke('setup:dismiss'),
  /** Whether the tutorial has been seen (12/10 第 7 點): a start that has not opens it once. */
  getTutorialSeen: (): Promise<boolean> => ipcRenderer.invoke('tutorial:seen'),
  /** The tutorial opened by itself: main remembers it, so the next start does not. */
  markTutorialSeen: (): Promise<void> => ipcRenderer.invoke('tutorial:mark-seen'),
  /** A toast click for a workflow that ran out: open the workflow board (M8 D6). Returns the unsubscribe function. */
  onOpenWorkflowBoard(listener: () => void): () => void {
    const relay = () => listener();
    ipcRenderer.on('office:open-workflow-board', relay);
    return () => ipcRenderer.removeListener('office:open-workflow-board', relay);
  },
});
