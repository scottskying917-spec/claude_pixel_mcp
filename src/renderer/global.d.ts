import type { CabinetListData, CabinetReadResult, ControllerId, ConversationMenuData, CustomSoundData, FindMeEntry, FindMeEvent, ModelSwitchMenuData, ModelSwitchResult, OfficeSnapshot, OfficeStateDump, SwitchLaunchChoice, UpdateState } from '../shared/types.ts';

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
      /** The model switch menu's rows, the current controller and the bound folder's name. */
      listModelOptions(): Promise<ModelSwitchMenuData>;
      /** The second step for `controller` (12/8): Claude Code's three ways in, or agy's conversations by id. */
      listConversations(controller: ControllerId): Promise<ConversationMenuData>;
      /** Opens a new terminal for `controller` in the bound project, as `choice` asks (none: a new conversation); on success Opus's quota source follows it. */
      switchController(controller: ControllerId, choice?: SwitchLaunchChoice): Promise<ModelSwitchResult>;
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
      /** Main asks for a project folder and restarts the app there (a click on the project name); false: nothing changed. */
      switchProject(): Promise<boolean>;
      /** The new version on offer and how its update goes (main owns it). */
      getUpdate(): Promise<UpdateState>;
      /** Returns the unsubscribe function. */
      onUpdate(listener: (state: UpdateState) => void): () => void;
      /** Downloads and installs the version on offer; ignored unless one is offered or failed. */
      startUpdate(): Promise<void>;
    };
  }
}
