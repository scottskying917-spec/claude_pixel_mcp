import { describe, expect, it } from 'vitest';
import type { UpdateState } from './types.ts';
import { bannerShown, failureReason, nextUpdate, updateBannerText, updateStartable, type UpdateEvent } from './update.ts';

const none: UpdateState = { phase: 'none' };
const available: UpdateState = { phase: 'available', version: '0.2.1' };
const downloading = (percent: number): UpdateState => ({ phase: 'downloading', version: '0.2.1', percent });
const installing: UpdateState = { phase: 'installing', version: '0.2.1' };
const failed: UpdateState = { phase: 'failed', version: '0.2.1', message: '網路連不上' };

const EVENTS: readonly UpdateEvent[] = [
  { type: 'found', version: '0.2.1' },
  { type: 'start' },
  { type: 'progress', percent: 50 },
  { type: 'downloaded' },
  { type: 'download-failed', message: '網路連不上' },
  { type: 'install-failed' },
];

describe('nextUpdate: the only ways the update state moves', () => {
  it('none → available once a check finds a new version', () => {
    expect(nextUpdate(none, { type: 'found', version: '0.2.1' })).toEqual(available);
  });

  it('available or failed → downloading at 0% on a start', () => {
    expect(nextUpdate(available, { type: 'start' })).toEqual(downloading(0));
    expect(nextUpdate(failed, { type: 'start' })).toEqual(downloading(0));
  });

  it('downloading follows the progress, which never goes back and stays within 0 to 100, whole percents', () => {
    expect(nextUpdate(downloading(0), { type: 'progress', percent: 42.6 })).toEqual(downloading(43));
    expect(nextUpdate(downloading(43), { type: 'progress', percent: 10 })).toEqual(downloading(43));
    expect(nextUpdate(downloading(43), { type: 'progress', percent: 140 })).toEqual(downloading(100));
    expect(nextUpdate(downloading(43), { type: 'progress', percent: Number.NaN })).toEqual(downloading(43));
  });

  it('downloading → installing once downloaded, → failed with the reason when the download fails', () => {
    expect(nextUpdate(downloading(80), { type: 'downloaded' })).toEqual(installing);
    expect(nextUpdate(downloading(80), { type: 'download-failed', message: '網路連不上' })).toEqual(failed);
  });

  it('installing → failed when the installer did not start, which a start then retries (Neon review)', () => {
    expect(nextUpdate(installing, { type: 'install-failed' })).toEqual({ phase: 'failed', version: '0.2.1', message: '安裝沒有完成' });
  });

  it('every other event leaves the state as it is', () => {
    const moves: Record<UpdateState['phase'], UpdateEvent['type'][]> = {
      none: ['found'],
      available: ['start'],
      downloading: ['progress', 'downloaded', 'download-failed'],
      installing: ['install-failed'],
      failed: ['start'],
    };
    for (const state of [none, available, downloading(30), installing, failed]) {
      for (const event of EVENTS) {
        if (moves[state.phase].includes(event.type)) continue;
        expect(nextUpdate(state, event), `${state.phase} + ${event.type}`).toBe(state);
      }
    }
  });
});

describe('updateStartable', () => {
  it('only an offered or failed update starts on a click or Enter', () => {
    expect([none, available, downloading(5), installing, failed].map(updateStartable)).toEqual([false, true, false, false, true]);
  });
});

describe('updateBannerText', () => {
  it('says what is happening in each phase, and nothing when there is no update', () => {
    expect(updateBannerText(none)).toBeNull();
    expect(updateBannerText(available)).toBe('有新版本 0.2.1，點這裡更新');
    expect(updateBannerText(downloading(7))).toBe('正在下載新版本 0.2.1…7%');
    expect(updateBannerText(installing)).toBe('正在安裝，辦公室會自動重新開啟');
    expect(updateBannerText(failed)).toBe('更新失敗：網路連不上，點這裡再試一次');
  });
});

describe('bannerShown', () => {
  it('shows every phase but none until the player closes it', () => {
    expect([none, available, downloading(5), installing, failed].map((s) => bannerShown(s, null))).toEqual([false, true, true, true, true]);
  });

  it('a closed banner stays closed for that version while it only offers or reports a failure; progress always shows', () => {
    expect(bannerShown(available, '0.2.1')).toBe(false);
    expect(bannerShown(failed, '0.2.1')).toBe(false);
    expect(bannerShown(downloading(5), '0.2.1')).toBe(true);
    expect(bannerShown(installing, '0.2.1')).toBe(true);
    expect(bannerShown({ phase: 'available', version: '0.2.2' }, '0.2.1')).toBe(true);
  });
});

describe('failureReason: what the banner says went wrong, in plain words, never a path or an English error', () => {
  const coded = (code: string, message = 'x') => Object.assign(new Error(message), { code });

  it('a network failure', () => {
    for (const error of [coded('ENOTFOUND'), coded('ECONNRESET'), coded('ETIMEDOUT'), coded('ECONNREFUSED'), new Error('net::ERR_INTERNET_DISCONNECTED'), new Error('net::ERR_NAME_NOT_RESOLVED')]) {
      expect(failureReason(error), String(error)).toBe('網路連不上');
    }
  });

  it('a file that fails its check', () => {
    expect(failureReason(coded('ERR_UPDATER_INVALID_SIGNATURE'))).toBe('下載的檔案驗證不過');
    expect(failureReason(new Error('sha512 checksum mismatch, expected abc, got def'))).toBe('下載的檔案驗證不過');
  });

  it('anything else, including a throw that is not an Error', () => {
    expect(failureReason(new Error('C:\\Users\\someone\\AppData\\Local\\x: EPERM'))).toBe('下載沒有完成');
    expect(failureReason('boom')).toBe('下載沒有完成');
    expect(failureReason(undefined)).toBe('下載沒有完成');
  });
});
