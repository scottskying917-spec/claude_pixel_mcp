import type { ControllerId, ModelSwitchMenuData, ModelSwitchResult, OfficeSnapshot, OfficeStateDump } from '../shared/types.ts';

declare global {
  interface Window {
    /** Read-only test API. */
    readonly __pixelOffice: { state(): OfficeStateDump };
    /** Exposed by the sandboxed preload. */
    readonly pixelApi: {
      versions: { electron: string; chrome: string };
      isWindowFocused(): boolean;
      getSnapshot(): Promise<OfficeSnapshot>;
      /** Returns the unsubscribe function. */
      onSnapshot(listener: (snapshot: OfficeSnapshot) => void): () => void;
      /** The model switch menu's rows, the current controller and the bound folder's name. */
      listModelOptions(): Promise<ModelSwitchMenuData>;
      /** Opens a new terminal for `controller` in the bound project; on success Opus's quota source follows it. */
      switchController(controller: ControllerId): Promise<ModelSwitchResult>;
    };
  }
}
