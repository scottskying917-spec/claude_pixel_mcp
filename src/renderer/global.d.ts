import type { AccountAction, AccountId, AccountStatus } from '../shared/accounts.ts';
import type { CabinetListData, CabinetReadResult, ClaudeLaunch, CodexLaunch, ControllerId, ConversationMenuData, CustomSoundData, FindMeEntry, FindMeEvent, ModelSwitchMenuData, ModelSwitchResult, OfficeSnapshot, OfficeStateDump, RoomSwitch, SwitchLaunchChoice, UpdateState } from '../shared/types.ts';
import type { SetupData, SetupItemId, SetupResult } from '../shared/setup.ts';
import type { Assignment, ExpiryChoice, WorkflowBoardData, WorkflowResult, WorkflowStatus } from '../shared/workflow.ts';

declare global {
  interface Window {
    /** Read-only test API. */
    readonly __pixelOffice: { state(): OfficeStateDump };
    /** Exposed by the sandboxed preload. */
    readonly pixelApi: {
      versions: { electron: string; chrome: string };
      /** Running on a test data dir: the find-me sound plays at volume 0. */
      isolated: boolean;
      /** The idle test settings main passed in isolated mode (M4 D5), raw: `idleSettings` parses them. */
      idleArgs: readonly string[];
      isWindowFocused(): boolean;
      getSnapshot(): Promise<OfficeSnapshot>;
      /** Returns the unsubscribe function. */
      onSnapshot(listener: (snapshot: OfficeSnapshot) => void): () => void;
      /** The model switch menu's rows and the bound folder's name; `refresh` detects again: `agy models` past main's cache (12/9 D7) and Codex's login (12/10 第 9 點). */
      listModelOptions(options?: { refresh?: boolean }): Promise<ModelSwitchMenuData>;
      /** The second step for `controller` (12/8): Claude Code's three ways in, or agy's conversations by id. */
      listConversations(controller: ControllerId): Promise<ConversationMenuData>;
      /**
       * Opens a new terminal for `controller` in the bound project, as `choice` asks (none: a new conversation), Claude Code with
       * `claude`'s model and effort, Codex with `codex`'s effort (none: their own defaults); on success Opus's quota source follows it.
       */
      switchController(controller: ControllerId, choice?: SwitchLaunchChoice, claude?: ClaudeLaunch, codex?: CodexLaunch): Promise<ModelSwitchResult>;
      /** Every account's CLI and login, checked now (12/9 第 4 點); only the accounts window asks. */
      checkAccounts(): Promise<AccountStatus[]>;
      /** Opens a new terminal running the official command for `action` on `id`, after the window asked. */
      runAccountAction(id: AccountId, action: AccountAction): Promise<{ ok: true } | { ok: false; error: string }>;
      /** A creature coming to find the player (`toast`: it was Tier 1). Returns the unsubscribe function. */
      onFindMe(listener: (event: FindMeEvent) => void): () => void;
      /** The find-me log, newest first, at most 100. */
      listFindMe(): Promise<FindMeEntry[]>;
      /** Main asks for the model switch menu after a toast click for Opus running out (M5). Returns the unsubscribe function. */
      onOpenModelMenu(listener: () => void): () => void;
      /** Optional user-supplied Tier 1 sound bytes and MIME, or null; never returns a path. */
      getCustomSound(): Promise<CustomSoundData | null>;
      /** The read-only file cabinet: CLAUDE.md files, skills, and plugin skills by name and description only. */
      listCabinet(): Promise<CabinetListData>;
      /** One item by its id from `listCabinet`; plugin skills and anything else are refused. */
      readCabinetItem(id: string): Promise<CabinetReadResult>;
      /** A tab or a number key (12/10 第 11 點): makes room `id` current. Null: no such room. */
      switchRoom(id: number): Promise<RoomSwitch | null>;
      /** 「＋」: main asks for a project folder, adds its room and switches there. Null: nothing changed. */
      addRoom(): Promise<RoomSwitch | null>;
      /** A tab's 「✕」: unpins room `id`; false: it stays pinned. */
      unpinRoom(id: number): Promise<boolean>;
      /** A toast click for a call from another room: switch to the room of that id. Returns the unsubscribe function. */
      onOpenRoom(listener: (id: number) => void): () => void;
      /** The new version on offer and how its update goes (main owns it). */
      getUpdate(): Promise<UpdateState>;
      /** Returns the unsubscribe function. */
      onUpdate(listener: (state: UpdateState) => void): () => void;
      /** Downloads and installs the version on offer; ignored unless one is offered or failed. */
      startUpdate(): Promise<void>;
      /** The workflow board (M8): every role's options with their quota, the templates and the expiry choices. */
      getWorkflow(): Promise<WorkflowBoardData>;
      /** The workflow last written. */
      getWorkflowStatus(): Promise<WorkflowStatus>;
      /** Writes the rules file; main refuses an option a role does not offer or an agy model agy does not list. */
      applyWorkflow(assignment: Assignment, expiry: ExpiryChoice): Promise<WorkflowResult>;
      /** Deletes the rules file, so new sessions follow CLAUDE.md again. */
      disableWorkflow(): Promise<WorkflowResult>;
      /** Saves the assignment as 「自訂 N」. */
      saveWorkflowTemplate(assignment: Assignment): Promise<WorkflowResult>;
      /** A custom template only. */
      deleteWorkflowTemplate(id: string): Promise<WorkflowResult>;
      /** The written workflow changed. Returns the unsubscribe function. */
      onWorkflow(listener: (status: WorkflowStatus) => void): () => void;
      /** The one-click setup (12/9 第 1 點): each item's state, and whether the window opens by itself. */
      getSetup(): Promise<SetupData>;
      /** Installs the items named, after the window asked; main ignores any other name. */
      installSetup(ids: SetupItemId[]): Promise<SetupResult>;
      /** Takes the office's hooks, status line and agy block out, after the window asked. */
      removeSetup(): Promise<SetupResult>;
      /** The window closed: it opens by itself again only once the state changes. */
      dismissSetup(): Promise<void>;
      /** Whether the tutorial has been seen (12/10 第 7 點); `--dump-state` says it has. */
      getTutorialSeen(): Promise<boolean>;
      /** The tutorial opened by itself on a first start: main remembers it. */
      markTutorialSeen(): Promise<void>;
      /** Main asks for the workflow board after a toast click for a workflow that ran out (M8 D6). Returns the unsubscribe function. */
      onOpenWorkflowBoard(listener: () => void): () => void;
    };
  }
}
