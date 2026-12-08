import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateState } from '../../shared/types.ts';
import { createUpdateService, electronUpdaterBackend, fakeUpdateBackend, updaterLog, type UpdateBackend } from './update-service.ts';

const updater = vi.hoisted(() => {
  const listeners = new Map<string, (info: { percent: number }) => void>();
  return {
    listeners,
    autoUpdater: {
      autoDownload: true,
      autoInstallOnAppQuit: true,
      disableWebInstaller: false,
      logger: null as unknown,
      checkForUpdates: vi.fn(),
      downloadUpdate: vi.fn(),
      quitAndInstall: vi.fn(),
      on: (event: string, listener: (info: { percent: number }) => void) => listeners.set(event, listener),
      once: (event: string, listener: (info: { percent: number }) => void) => listeners.set(event, listener),
      off: (event: string) => listeners.delete(event),
    },
  };
});
// electron-updater's CommonJS module reached through `import()`: its exports sit on `default`.
vi.mock('electron-updater', () => ({ default: { autoUpdater: updater.autoUpdater } }));

let dir: string;
let logged: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-update-'));
  logged = [];
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

/** A backend whose answers the test sets, and which records what the service asked of it. */
function stubBackend(over: Partial<UpdateBackend> = {}) {
  const calls = { check: 0, download: 0, install: 0 };
  const backend: UpdateBackend = {
    check: over.check ?? (async () => '0.2.1'),
    download: over.download ?? (async (onPercent) => [30, 70, 100].forEach(onPercent)),
    install: over.install ?? (async () => undefined),
  };
  const counted: UpdateBackend = {
    check: () => (calls.check++, backend.check()),
    download: (onPercent) => (calls.download++, backend.download(onPercent)),
    install: () => (calls.install++, backend.install()),
  };
  return { backend: counted, calls };
}

function service(backend: UpdateBackend) {
  const states: UpdateState[] = [];
  const s = createUpdateService({ backend, intervalMs: 1000, log: (m) => void logged.push(m), onState: (state) => void states.push(state) });
  return { s, states };
}

describe('createUpdateService', () => {
  it('a check that finds a version offers it; none, or a failed check (no network, no release), offers nothing and only logs', async () => {
    const found = service(stubBackend().backend);
    await found.s.check();
    expect(found.s.state()).toEqual({ phase: 'available', version: '0.2.1' });
    expect(found.states).toEqual([{ phase: 'available', version: '0.2.1' }]);

    const nothing = service(stubBackend({ check: async () => null }).backend);
    await nothing.s.check();
    expect([nothing.s.state(), nothing.states]).toEqual([{ phase: 'none' }, []]);

    const offline = service(stubBackend({ check: async () => Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND github.com'), { code: 'ENOTFOUND' })) }).backend);
    await offline.s.check();
    expect([offline.s.state(), offline.states]).toEqual([{ phase: 'none' }, []]);
    expect(logged.join('\n')).toContain('ENOTFOUND');
  });

  it('a start downloads with its progress, then installs once, silently and restarting the app', async () => {
    const { backend, calls } = stubBackend();
    const { s, states } = service(backend);
    await s.check();
    await s.begin();
    expect(states).toEqual([
      { phase: 'available', version: '0.2.1' },
      { phase: 'downloading', version: '0.2.1', percent: 0 },
      { phase: 'downloading', version: '0.2.1', percent: 30 },
      { phase: 'downloading', version: '0.2.1', percent: 70 },
      { phase: 'downloading', version: '0.2.1', percent: 100 },
      { phase: 'installing', version: '0.2.1' },
    ]);
    expect(calls).toEqual({ check: 1, download: 1, install: 1 });
  });

  it('ignores a start with nothing offered, and a second start while one downloads', async () => {
    let finish!: () => void;
    const { backend, calls } = stubBackend({ download: () => new Promise<void>((done) => (finish = done)) });
    const { s } = service(backend);
    await s.begin();
    expect(calls.download).toBe(0);
    await s.check();
    const first = s.begin();
    await s.begin();
    finish();
    await first;
    expect(calls).toMatchObject({ download: 1, install: 1 });
  });

  it('a failed download says why in plain words and installs nothing; a start then tries again', async () => {
    let fails = 1;
    const { backend, calls } = stubBackend({ download: async (onPercent) => (onPercent(40), fails-- > 0 ? Promise.reject(new Error('C:\\Users\\someone\\x: EPERM')) : undefined) });
    const { s } = service(backend);
    await s.check();
    await s.begin();
    expect(s.state()).toEqual({ phase: 'failed', version: '0.2.1', message: '下載沒有完成' });
    expect(calls.install).toBe(0);
    expect(logged.join('\n')).toContain('EPERM');
    await s.begin();
    expect(s.state()).toEqual({ phase: 'installing', version: '0.2.1' });
    expect(calls.install).toBe(1);
  });

  it('an installer that does not start says so and keeps the app; a start then downloads and installs again (Neon review)', async () => {
    let fails = 1;
    const { backend, calls } = stubBackend({ install: async () => (fails-- > 0 ? Promise.reject(new Error('C:\\Users\\someone\\x: spawn EACCES')) : undefined) });
    const { s } = service(backend);
    await s.check();
    await s.begin();
    expect(s.state()).toEqual({ phase: 'failed', version: '0.2.1', message: '安裝沒有完成' });
    expect(logged.join('\n')).toContain('EACCES');
    await s.begin();
    expect(s.state()).toEqual({ phase: 'installing', version: '0.2.1' });
    expect(calls).toMatchObject({ download: 2, install: 2 });
  });

  it('checks at start and every interval while nothing is offered, then stops asking; stop ends the timer', async () => {
    vi.useFakeTimers();
    let answer: string | null = null;
    const { backend, calls } = stubBackend({ check: async () => answer });
    const { s } = service(backend);
    s.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.check).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.check).toBe(2);
    answer = '0.2.1';
    await vi.advanceTimersByTimeAsync(1000);
    expect([calls.check, s.state().phase]).toEqual([3, 'available']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.check).toBe(3);
    s.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('fakeUpdateBackend (isolated mode only)', () => {
  const fake = () => fakeUpdateBackend({ dataDir: dir, stepMs: 0 });
  const offer = (body: object) => writeFileSync(join(dir, 'fake-update.json'), JSON.stringify(body));

  it('offers nothing without fake-update.json, and the version it names with one', async () => {
    expect(await fake().check()).toBeNull();
    offer({ version: '0.2.1' });
    expect(await fake().check()).toBe('0.2.1');
  });

  it('a broken fake-update.json fails the check, as a broken feed would', async () => {
    writeFileSync(join(dir, 'fake-update.json'), '{ nope');
    await expect(fake().check()).rejects.toThrow();
    offer({ version: 42 });
    await expect(fake().check()).rejects.toThrow(/version/);
  });

  it('fails the first `failDownloads` downloads, then counts up to 100%', async () => {
    offer({ version: '0.2.1', failDownloads: 1 });
    const backend = fake();
    await backend.check();
    const first: number[] = [];
    await expect(backend.download((p) => void first.push(p))).rejects.toThrow();
    expect(first.at(-1)).toBeLessThan(100);
    const second: number[] = [];
    await backend.download((p) => void second.push(p));
    expect(second.at(-1)).toBe(100);
    expect(second).toEqual([...second].sort((a, b) => a - b));
  });

  it('a stepMs in fake-update.json slows the download, so a test can act while it runs', async () => {
    vi.useFakeTimers();
    offer({ version: '0.2.1', stepMs: 5000 });
    const backend = fakeUpdateBackend({ dataDir: dir });
    await backend.check();
    const seen: number[] = [];
    const done = backend.download((p) => void seen.push(p));
    await vi.advanceTimersByTimeAsync(4999);
    expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual([20]);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(seen).toEqual([20, 55, 100]);
  });

  it('install writes what a silent install that restarts the app would run, and never quits', async () => {
    offer({ version: '0.2.1' });
    const backend = fake();
    await backend.check();
    await backend.install();
    expect(JSON.parse(readFileSync(join(dir, 'update-install.json'), 'utf8'))).toEqual({ version: '0.2.1', silent: true, runAfter: true });
  });
});

describe('electronUpdaterBackend', () => {
  it('turns off the automatic download and install, and sends its log to ours', async () => {
    await electronUpdaterBackend({ log: (m) => void logged.push(m) });
    expect(updater.autoUpdater).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: false, disableWebInstaller: true });
    (updater.autoUpdater.logger as { info(m: string): void }).info('Checking for update');
    expect(logged).toEqual(['Checking for update']);
  });

  it('offers a version only when the feed has a newer one', async () => {
    const backend = await electronUpdaterBackend({ log: () => undefined });
    updater.autoUpdater.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '0.2.1' } });
    expect(await backend.check()).toBe('0.2.1');
    updater.autoUpdater.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { version: '0.2.0' } });
    expect(await backend.check()).toBeNull();
    updater.autoUpdater.checkForUpdates.mockResolvedValueOnce(null);
    expect(await backend.check()).toBeNull();
  });

  it('relays the download progress while it downloads, and stops listening after', async () => {
    const backend = await electronUpdaterBackend({ log: () => undefined });
    updater.autoUpdater.downloadUpdate.mockImplementationOnce(async () => updater.listeners.get('download-progress')!({ percent: 55 }));
    const seen: number[] = [];
    await backend.download((p) => void seen.push(p));
    expect(seen).toEqual([55]);
    expect(updater.listeners.has('download-progress')).toBe(false);
  });

  it('installs on the next turn, silently and running the app after', async () => {
    updater.autoUpdater.quitAndInstall.mockReset();
    const backend = await electronUpdaterBackend({ log: () => undefined });
    const installed = backend.install();
    expect(updater.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    await installed;
    expect(updater.autoUpdater.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(updater.listeners.has('error')).toBe(false);
  });

  it('rejects when the installer does not start: an error event, or a throw (Neon review)', async () => {
    const backend = await electronUpdaterBackend({ log: () => undefined });
    // electron-updater's install() reports a missing installer or a failed spawn through 'error', then stays open.
    updater.autoUpdater.quitAndInstall.mockImplementationOnce(() => (updater.listeners.get('error') as unknown as (e: Error) => void)(new Error('No update filepath provided')));
    await expect(backend.install()).rejects.toThrow('No update filepath provided');
    expect(updater.listeners.has('error')).toBe(false);
    updater.autoUpdater.quitAndInstall.mockImplementationOnce(() => {
      throw new Error('spawn EACCES');
    });
    await expect(backend.install()).rejects.toThrow('spawn EACCES');
    expect(updater.listeners.has('error')).toBe(false);
  });
});

describe('updaterLog', () => {
  it('appends time-stamped lines with the home folder as ~, and starts over past its size limit', () => {
    const file = join(dir, 'updater.log');
    const log = updaterLog({ file, homeDir: 'C:\\Users\\someone', maxBytes: 200 });
    log('download to C:\\Users\\someone\\AppData\\Local\\x');
    const first = readFileSync(file, 'utf8');
    expect(first).toMatch(/^\d{4}-\d\d-\d\dT\S+ download to ~\\AppData\\Local\\x\n$/);
    for (let i = 0; i < 10; i++) log(`line ${i} ${'x'.repeat(20)}`);
    const text = readFileSync(file, 'utf8');
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(200);
    expect(text).toContain('line 9');
    expect(text).not.toContain('download to');
  });

  it('makes its folder when it is missing, and never throws', () => {
    const log = updaterLog({ file: join(dir, 'missing', 'deeper', 'updater.log'), homeDir: 'C:\\Users\\someone' });
    expect(() => log('hello')).not.toThrow();
    expect(existsSync(join(dir, 'missing', 'deeper', 'updater.log'))).toBe(true);
  });
});
