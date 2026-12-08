import type { UpdateState } from './types.ts';

/** What moves the update state: a check, the player's start, the download's progress and end, and the installer's start. */
export type UpdateEvent =
  | { type: 'found'; version: string }
  | { type: 'start' }
  | { type: 'progress'; percent: number }
  | { type: 'downloaded' }
  | { type: 'download-failed'; message: string }
  | { type: 'install-failed' };

/** The banner's reason when the installer did not start, so the app stayed open. */
export const INSTALL_FAILED = '安裝沒有完成';

/**
 * The only moves: none → available (a check found one), available or failed → downloading (a start), downloading →
 * downloading (progress, never back), → installing (downloaded) or → failed, and installing → failed (the installer did
 * not start). Any other event returns `state` itself.
 */
export function nextUpdate(state: UpdateState, event: UpdateEvent): UpdateState {
  switch (event.type) {
    case 'found':
      return state.phase === 'none' ? { phase: 'available', version: event.version } : state;
    case 'start':
      return state.phase === 'available' || state.phase === 'failed' ? { phase: 'downloading', version: state.version, percent: 0 } : state;
    case 'progress': {
      if (state.phase !== 'downloading' || !Number.isFinite(event.percent)) return state;
      const percent = Math.max(state.percent, Math.min(100, Math.round(event.percent)));
      return percent === state.percent ? state : { ...state, percent };
    }
    case 'downloaded':
      return state.phase === 'downloading' ? { phase: 'installing', version: state.version } : state;
    case 'download-failed':
      return state.phase === 'downloading' ? { phase: 'failed', version: state.version, message: event.message } : state;
    case 'install-failed':
      return state.phase === 'installing' ? { phase: 'failed', version: state.version, message: INSTALL_FAILED } : state;
  }
}

/** A click on the banner or the box, or Enter by the box, starts an update only when one is offered or has failed. */
export const updateStartable = (state: UpdateState): state is Extract<UpdateState, { phase: 'available' | 'failed' }> => state.phase === 'available' || state.phase === 'failed';

/** The banner's one line, or null when there is no update. */
export function updateBannerText(state: UpdateState): string | null {
  switch (state.phase) {
    case 'none':
      return null;
    case 'available':
      return `有新版本 ${state.version}，點這裡更新`;
    case 'downloading':
      return `正在下載新版本 ${state.version}…${state.percent}%`;
    case 'installing':
      return '正在安裝，辦公室會自動重新開啟';
    case 'failed':
      return `更新失敗：${state.message}，點這裡再試一次`;
  }
}

/**
 * Whether the banner shows: for any update, until the player closes it (`closedVersion`). Closed, it stays away for
 * that version while it only offers the update or reports a failure; the progress of a start always shows.
 */
export function bannerShown(state: UpdateState, closedVersion: string | null): boolean {
  if (state.phase === 'none') return false;
  return !((state.phase === 'available' || state.phase === 'failed') && state.version === closedVersion);
}

const NETWORK = /^E(NOTFOUND|CONNRESET|CONNREFUSED|TIMEDOUT|AI_AGAIN|NETUNREACH)$|net::ERR_/;
const CHECK = /^ERR_UPDATER_INVALID_SIGNATURE$|sha512 checksum mismatch/i;

/** Why a download failed, in the banner's words: never the raw error, which may name a path and is in English. */
export function failureReason(error: unknown): string {
  const { code, message } = error instanceof Error ? { code: String((error as { code?: unknown }).code ?? ''), message: error.message } : { code: '', message: '' };
  if (NETWORK.test(code) || NETWORK.test(message)) return '網路連不上';
  if (CHECK.test(code) || CHECK.test(message)) return '下載的檔案驗證不過';
  return '下載沒有完成';
}
