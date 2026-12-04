import type { OfficeSnapshot, OfficeStateDump } from '../shared/types.ts';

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
    };
  }
}
