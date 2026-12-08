import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { redactHome } from '../../shared/redact.ts';
import type { UpdateState } from '../../shared/types.ts';
import { failureReason, nextUpdate, updateStartable, type UpdateEvent } from '../../shared/update.ts';

/** Where new versions come from: GitHub Releases through electron-updater, or a test's file in isolated mode. */
export interface UpdateBackend {
  /** The newer version on offer, or null. Rejects when the check fails (no network, no release yet). */
  check(): Promise<string | null>;
  /** Downloads the version on offer, reporting its percent as it goes. */
  download(onPercent: (percent: number) => void): Promise<void>;
  /**
   * Runs the installer silently, which installs into the same folder and restarts the app; resolves once the app is on
   * its way out. Rejects when the installer did not start, and the app stays open.
   */
  install(): Promise<void>;
}

export interface UpdateService {
  state(): UpdateState;
  /** Checks now, then every `intervalMs` until a version is on offer. */
  start(): void;
  check(): Promise<void>;
  /** The player's click or Enter: downloads the version on offer (or failed), then installs it. Ignored otherwise. */
  begin(): Promise<void>;
  stop(): void;
}

/** Six hours: a check at each start, and this often while the office stays open. */
export const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;

/** An error for the log: its code, if any, and its message. */
const errorText = (error: unknown) => (error instanceof Error ? `${(error as { code?: unknown }).code ?? ''} ${error.message}`.trim() : String(error));

/**
 * The update state, which only this service moves (`nextUpdate`), pushed through `onState` on each change. A failed
 * check only logs: the player hears of an update only once there is one.
 */
export function createUpdateService({ backend, intervalMs, log, onState }: { backend: UpdateBackend; intervalMs: number; log: (message: string) => void; onState: (state: UpdateState) => void }): UpdateService {
  let state: UpdateState = { phase: 'none' };
  let timer: ReturnType<typeof setInterval> | undefined;
  const apply = (event: UpdateEvent) => {
    const next = nextUpdate(state, event);
    if (next === state) return;
    state = next;
    onState(state);
  };
  const check = async () => {
    if (state.phase !== 'none') return;
    try {
      const version = await backend.check();
      if (version !== null) apply({ type: 'found', version });
    } catch (error) {
      log(`check failed: ${errorText(error)}`);
    }
  };
  return {
    state: () => state,
    start() {
      void check();
      timer = setInterval(() => void check(), intervalMs);
    },
    check,
    async begin() {
      if (!updateStartable(state)) return;
      const { version } = state;
      apply({ type: 'start' });
      try {
        await backend.download((percent) => apply({ type: 'progress', percent }));
      } catch (error) {
        log(`download of ${version} failed: ${errorText(error)}`);
        return apply({ type: 'download-failed', message: failureReason(error) });
      }
      apply({ type: 'downloaded' });
      log(`installing ${version}`);
      try {
        await backend.install();
      } catch (error) {
        log(`the installer of ${version} did not start: ${errorText(error)}`);
        apply({ type: 'install-failed' });
      }
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}

/**
 * The real backend, GitHub Releases as `app-update.yml` names them. Loaded on demand, so the hook, the doctor and a
 * state dump never load electron-updater. Nothing downloads or installs on its own. The app keeps its one-window lock
 * into the installer: the installer ends this process before it installs, which frees the lock, and a failed start
 * leaves the office open and still the only one.
 */
export async function electronUpdaterBackend({ log }: { log: (message: string) => void }): Promise<UpdateBackend> {
  // A CommonJS package: its named exports sit on `default` when ESM imports it.
  const { autoUpdater } = (await import('electron-updater')).default;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.disableWebInstaller = true;
  const line = (message: unknown) => log(String(message));
  autoUpdater.logger = { info: line, warn: line, error: line, debug: line };
  return {
    async check() {
      const result = await autoUpdater.checkForUpdates();
      return result?.isUpdateAvailable ? result.updateInfo.version : null;
    },
    async download(onPercent) {
      const relay = ({ percent }: { percent: number }) => onPercent(percent);
      autoUpdater.on('download-progress', relay);
      try {
        await autoUpdater.downloadUpdate();
      } finally {
        autoUpdater.off('download-progress', relay);
      }
    },
    install() {
      // On the next turn, so the 'installing' push reaches the window before it closes. A missing installer or a spawn
      // that fails comes back as an 'error' event during quitAndInstall, which then leaves the app open.
      return new Promise<void>((resolve, reject) =>
        setImmediate(() => {
          let failure: unknown;
          const onError = (error: Error) => (failure = error);
          autoUpdater.once('error', onError);
          try {
            autoUpdater.quitAndInstall(true, true);
          } catch (error) {
            failure = error;
          } finally {
            autoUpdater.off('error', onError);
          }
          if (failure === undefined) resolve();
          else reject(failure instanceof Error ? failure : new Error(String(failure)));
        }),
      );
    },
  };
}

/**
 * What an isolated run's `<dataDir>/fake-update.json` holds: the version on offer, how many downloads fail first, and
 * optionally the pause between download steps (a long one keeps it downloading while a test acts).
 */
interface FakeUpdate {
  version: string;
  failDownloads: number;
  stepMs?: number;
}

function readFakeUpdate(file: string): FakeUpdate | null {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const body = JSON.parse(raw) as { version?: unknown; failDownloads?: unknown; stepMs?: unknown } | null;
  if (typeof body?.version !== 'string' || body.version === '') throw new Error('fake-update.json: version must be a string');
  const stepMs = typeof body.stepMs === 'number' && body.stepMs >= 0 ? body.stepMs : undefined;
  return { version: body.version, failDownloads: typeof body.failDownloads === 'number' ? body.failDownloads : 0, stepMs };
}

/**
 * Isolated mode's stand-in, for tests and journeys: no network and no installer. A check reads `fake-update.json`
 * (none: no update), a download counts up in steps `stepMs` apart, and install writes `update-install.json` with what
 * the real one would run, then leaves the app running.
 */
export function fakeUpdateBackend({ dataDir, stepMs = 150 }: { dataDir: string; stepMs?: number }): UpdateBackend {
  let offer: FakeUpdate | null = null;
  let failed = 0;
  const pause = () => new Promise((done) => setTimeout(done, offer?.stepMs ?? stepMs));
  return {
    async check() {
      offer = readFakeUpdate(join(dataDir, 'fake-update.json'));
      return offer?.version ?? null;
    },
    async download(onPercent) {
      for (const percent of [20, 55]) {
        await pause();
        onPercent(percent);
      }
      if (failed < (offer?.failDownloads ?? 0)) {
        failed += 1;
        throw new Error('fake download failure');
      }
      await pause();
      onPercent(100);
    },
    async install() {
      writeFileSync(join(dataDir, 'update-install.json'), `${JSON.stringify({ version: offer?.version, silent: true, runAfter: true })}\n`);
    },
  };
}

/** 256 KB: past it the log starts over, so it never grows without end. */
const LOG_MAX_BYTES = 256 * 1024;

/**
 * `updater.log` in userData: a silent install that fails shows nothing on screen, so this is where to look. Each line
 * is time-stamped with the home folder as `~`. Writing never throws.
 */
export function updaterLog({ file, homeDir, maxBytes = LOG_MAX_BYTES }: { file: string; homeDir: string; maxBytes?: number }): (message: string) => void {
  return (message) => {
    const line = `${new Date().toISOString()} ${redactHome(message, homeDir)}\n`;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size + Buffer.byteLength(line) > maxBytes) writeFileSync(file, line);
      else appendFileSync(file, line);
    } catch {
      // A log line is never worth breaking an update for.
    }
  };
}
