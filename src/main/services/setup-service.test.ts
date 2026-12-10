import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runStatusline, writeTextAtomicSync } from '../../hook/statusline-run.ts';
import { packagedAgyHookSnippet, packagedHookSnippet } from '../../shared/hook-snippet.ts';
import { encodeWrap, statuslineCommand, type StatuslineTarget } from '../../shared/statusline.ts';
import { backupPath, createSetupService, SETUP_TEXT, type SetupPaths, type SetupServiceDeps, type SetupTarget } from './setup-service.ts';

const EXE = 'C:\\Users\\demo\\AppData\\Local\\Programs\\Pixel Office\\Pixel Office.exe';
const INSTALL: SetupTarget = { exe: EXE, script: 'C:\\Users\\demo\\AppData\\Local\\Programs\\Pixel Office\\resources\\app.asar\\dist-electron\\hook\\pixel-statusline.js' };
const TARGET: StatuslineTarget = { ...INSTALL, shell: 'bash' };
/** Git where its installer puts it: the only file `exists` finds unless a test says otherwise. */
const DEFAULT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const NOW = new Date(2026, 11, 10, 9, 30, 5);
const THEIRS = { model: 'opus', statusLine: { type: 'command', command: 'python ~/.claude/statusline.py' } };

let dir: string;
let paths: SetupPaths;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-setup-'));
  const home = join(dir, 'home');
  paths = {
    setupHome: home,
    claudeSettings: join(home, '.claude', 'settings.json'),
    agyHooks: join(home, '.gemini', 'config', 'hooks.json'),
    setupFile: join(dir, 'setup.json'),
    statusline: join(dir, 'statusline-state.json'),
  };
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(join(home, '.gemini'), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const service = (target: SetupTarget | null = INSTALL, over: Partial<SetupServiceDeps> = {}) => createSetupService({ paths, target, env: {}, exists: (p) => p === DEFAULT_BASH, now: () => NOW, ...over });
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const statuses = (s = service()) => s.get().items.map((i) => i.status);
const backups = () => readdirSync(join(paths.setupHome, '.claude')).filter((f) => f.includes('.pixel-office-backup-'));

describe('createSetupService', () => {
  it('shows each file as ~/… under the home it changes, and what each item needs', () => {
    expect(service().get()).toMatchObject({ available: true, shell: 'bash', prompt: true, files: { claudeSettings: '~/.claude/settings.json', agyHooks: '~/.gemini/config/hooks.json' } });
    expect(statuses()).toEqual(['missing', 'none', 'missing']);
  });

  it('install: writes both files, creating agy config/, backs up only a file that was there, and reports what changed', () => {
    write(paths.claudeSettings, THEIRS);
    const r = service().install(['hooks', 'statusline', 'agy', 'nonsense']);
    expect(r.errors).toEqual([]);
    expect(r.changed).toEqual(['hooks', 'statusline', 'agy']);
    expect(r.backups).toEqual(['~/.claude/settings.json.pixel-office-backup-20261210-093005']);
    expect(readJson(join(paths.setupHome, '.claude', 'settings.json.pixel-office-backup-20261210-093005'))).toEqual(THEIRS);
    expect(readJson(paths.claudeSettings).hooks).toEqual(packagedHookSnippet(EXE).hooks);
    expect(readJson(paths.claudeSettings).statusLine.command).toBe(statuslineCommand(TARGET, THEIRS.statusLine.command));
    expect(readJson(paths.agyHooks)).toEqual(packagedAgyHookSnippet(EXE));
    expect(r.data.items.map((i) => i.status)).toEqual(['installed', 'wrapped', 'installed']);
    expect(r.data.prompt).toBe(false);
  });

  it('install with nothing to change writes nothing and backs nothing up', () => {
    service().install(['hooks']);
    const files = readdirSync(join(paths.setupHome, '.claude'));
    const again = service().install(['hooks']);
    expect(again).toMatchObject({ changed: [], backups: [], errors: [] });
    expect(readdirSync(join(paths.setupHome, '.claude'))).toEqual(files);
    // A non-array is no item at all.
    expect(service().install('hooks')).toMatchObject({ changed: [], backups: [] });
  });

  it('remove: puts back what was there, keeping a backup of what the office wrote', () => {
    write(paths.claudeSettings, THEIRS);
    const before = readFileSync(paths.claudeSettings, 'utf8');
    service().install(['hooks', 'statusline', 'agy']);
    const r = service().remove();
    expect(r.errors).toEqual([]);
    expect(r.changed).toEqual(['hooks', 'statusline', 'agy']);
    expect(readFileSync(paths.claudeSettings, 'utf8')).toBe(before);
    expect(readJson(paths.agyHooks)).toEqual({});
    expect(r.backups).toHaveLength(2);
    expect(statuses()).toEqual(['missing', 'other', 'missing']);
  });

  it('a second backup in the same second gets its own name', () => {
    const taken = new Set(['C:\\x\\settings.json.pixel-office-backup-20261210-093005']);
    expect(backupPath('C:\\x\\settings.json', NOW, (p) => taken.has(p))).toBe('C:\\x\\settings.json.pixel-office-backup-20261210-093005-2');
  });

  /** A reader that lets another writer change settings.json right after the service's `n`th reads of it. */
  function racing(changesAfter: (read: number) => unknown): (path: string) => string | null {
    let reads = 0;
    return (path) => {
      let text: string | null = null;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        return null;
      }
      if (path === paths.claudeSettings) {
        const next = changesAfter(++reads);
        if (next !== undefined) write(path, next);
      }
      return text;
    };
  }

  it('a file that changes between the read and the write is planned again, from what it holds then', () => {
    write(paths.claudeSettings, { model: 'opus' });
    const s = service(INSTALL, { readFile: racing((n) => (n === 1 ? { model: 'sonnet' } : undefined)) });
    const r = s.install(['hooks']);
    expect(r.errors).toEqual([]);
    expect(readJson(paths.claudeSettings)).toMatchObject({ model: 'sonnet', hooks: packagedHookSnippet(EXE).hooks });
  });

  it('gives up with a message when the file keeps changing, and leaves it as the other writer left it', () => {
    write(paths.claudeSettings, { model: 'opus' });
    const s = service(INSTALL, { readFile: racing((n) => ({ model: `m${n}` })) });
    const r = s.install(['hooks']);
    expect(r.errors).toEqual([SETUP_TEXT.conflict('~/.claude/settings.json')]);
    expect(readJson(paths.claudeSettings).hooks).toBeUndefined();
  });

  it('a file it cannot write is an error for that file only; the other still gets written', () => {
    mkdirSync(join(paths.setupHome, '.gemini', 'config'));
    writeFileSync(paths.agyHooks, '{}');
    // Windows will not rename over a read-only file.
    chmodSync(paths.agyHooks, 0o444);
    try {
      const r = service().install(['hooks', 'agy']);
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]).toMatch(/^寫不進 ~\/\.gemini\/config\/hooks\.json（E[A-Z]+），沒有寫入$/);
      expect(r.changed).toEqual(['hooks']);
      expect(readFileSync(paths.agyHooks, 'utf8')).toBe('{}');
      expect(statuses()).toEqual(['installed', 'none', 'missing']);
    } finally {
      chmodSync(paths.agyHooks, 0o666);
    }
  });

  it('opens by itself until closed, then only once the state changes', () => {
    expect(service().get().prompt).toBe(true);
    service().dismiss();
    expect(readJson(paths.setupFile)).toEqual({ dismissed: 'hooks:missing,statusline:none,agy:missing' });
    expect(service().get().prompt).toBe(false);
    write(paths.claudeSettings, packagedHookSnippet('D:\\old\\Pixel Office.exe'));
    expect(service().get().prompt).toBe(true);
  });

  const quotaAt = (msAgo: number) => write(paths.statusline, { updated_at: new Date(NOW.getTime() - msAgo).toISOString(), rate_limits: { five_hour: { used_percentage: 1, resets_at: 1 } } });

  it("someone else's status line that wrote the quota in the last day is left alone unless checked, and still once the file goes stale", () => {
    write(paths.claudeSettings, THEIRS);
    quotaAt(25 * 3600_000);
    expect(statuses()[1]).toBe('other');
    quotaAt(60_000);
    expect(statuses()[1]).toBe('other-has-quota');
    expect(readJson(paths.setupFile)).toEqual({ quotaSeen: true });
    // A quiet day later: seen once, it still records the quota.
    quotaAt(3 * 24 * 3600_000);
    expect(service().get().items[1]).toMatchObject({ status: 'other-has-quota', suggested: false });
    // Closing the window keeps the flag.
    service().dismiss();
    expect(readJson(paths.setupFile)).toEqual({ quotaSeen: true, dismissed: 'hooks:missing,statusline:other,agy:missing' });
  });

  it('the quota is remembered only for another status line, and never by a read-only run', () => {
    quotaAt(60_000);
    expect(statuses()).toEqual(['missing', 'none', 'missing']);
    write(paths.claudeSettings, THEIRS);
    expect(service(INSTALL, { readOnly: true }).get().items[1].status).toBe('other-has-quota');
    expect(readdirSync(dir)).not.toContain('setup.json');
  });

  /** One run of the office's status line around `THEIRS`, as Claude Code starts it: it records a fresh quota. */
  const wrapperRuns = () =>
    runStatusline({
      args: ['--shell', 'bash', '--wrap', encodeWrap(THEIRS.statusLine.command)],
      stdin: JSON.stringify({ model: { display_name: 'Opus 5.5' }, rate_limits: { five_hour: { used_percentage: 24, resets_at: 1796321400 } } }),
      env: { PIXEL_OFFICE_DATA_DIR: dir },
      platform: 'win32',
      homeDir: paths.setupHome,
      now: NOW,
      runShell: async () => ({ stdout: Buffer.from('mine\n'), status: 0 }),
      writeFile: writeTextAtomicSync,
    });

  it("the quota the office's own status line recorded is never the user's: wrapped, recorded, all taken out, it is 'other' and nothing is remembered", async () => {
    write(paths.claudeSettings, THEIRS);
    service().install(['statusline']);
    await wrapperRuns();
    expect(readJson(paths.statusline)).toMatchObject({ updated_at: NOW.toISOString(), writer: 'pixel-office' });
    const r = service().remove();
    expect(r.data.items[1]).toMatchObject({ status: 'other', suggested: true });
    expect(statuses()[1]).toBe('other');
    expect(readdirSync(dir)).not.toContain('setup.json');
  });

  it('the read right after a write never remembers a quota, even one with no writer (the office before it marked its own)', () => {
    write(paths.claudeSettings, THEIRS);
    service().install(['statusline']);
    quotaAt(60_000);
    expect(service().remove().data.items[1].status).toBe('other-has-quota');
    expect(readdirSync(dir)).not.toContain('setup.json');
  });

  it("the status line is written for the shell Claude Code will use: the settings' own CLAUDE_CODE_GIT_BASH_PATH counts", () => {
    const bash = 'D:\\Tools\\Git\\bin\\bash.exe';
    const only = (p: string) => p === bash;
    write(paths.claudeSettings, { model: 'opus' });
    expect(service(INSTALL, { exists: only }).get().shell).toBe('powershell');
    write(paths.claudeSettings, { env: { CLAUDE_CODE_GIT_BASH_PATH: bash } });
    expect(service(INSTALL, { exists: only }).get().shell).toBe('bash');
    // The settings' path wins over the office's own environment, as it does in Claude Code.
    expect(service(INSTALL, { exists: only, env: { CLAUDE_CODE_GIT_BASH_PATH: 'E:\\gone\\bash.exe' } }).get().shell).toBe('bash');
    service(INSTALL, { exists: only }).install(['statusline']);
    expect(readJson(paths.claudeSettings).statusLine.command).toBe(statuslineCommand(TARGET, null));
    // Taken out of the settings: Claude Code falls back to PowerShell, so the office's line is stale until rewritten.
    write(paths.claudeSettings, { statusLine: readJson(paths.claudeSettings).statusLine });
    const s = service(INSTALL, { exists: only });
    expect(s.get()).toMatchObject({ shell: 'powershell', items: [{ status: 'missing' }, { status: 'stale' }, { status: 'missing' }] });
    s.install(['statusline']);
    expect(readJson(paths.claudeSettings).statusLine.command).toBe(statuslineCommand({ ...TARGET, shell: 'powershell' }, null));
  });

  /** A symlink, or null where Windows refuses one without the privilege (no developer mode). */
  function trySymlink(target: string, path: string): boolean {
    try {
      symlinkSync(target, path, 'file');
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return false;
      throw error;
    }
  }

  it('a symlinked settings.json stays a link: its target gets the new text, the backup sits next to the link', (ctx) => {
    const real = join(dir, 'dotfiles', 'settings.json');
    mkdirSync(join(dir, 'dotfiles'));
    write(real, THEIRS);
    if (!trySymlink(real, paths.claudeSettings)) ctx.skip('Windows refused to create a symlink without the privilege');
    const r = service().install(['hooks']);
    expect(r.errors).toEqual([]);
    expect(lstatSync(paths.claudeSettings).isSymbolicLink()).toBe(true);
    expect(readJson(real).hooks).toEqual(packagedHookSnippet(EXE).hooks);
    expect(readJson(join(paths.setupHome, '.claude', 'settings.json.pixel-office-backup-20261210-093005'))).toEqual(THEIRS);
    expect(readdirSync(join(dir, 'dotfiles'))).toEqual(['settings.json']);
  });

  it('a hard-linked settings.json is never written: the reason says so, and both names keep the old text', () => {
    const other = join(dir, 'settings-copy.json');
    write(paths.claudeSettings, THEIRS);
    linkSync(paths.claudeSettings, other);
    const before = readFileSync(paths.claudeSettings, 'utf8');
    const r = service().install(['hooks', 'agy']);
    expect(r.errors).toEqual([SETUP_TEXT.hardLink('~/.claude/settings.json')]);
    expect(r.changed).toEqual(['agy']);
    expect(readFileSync(paths.claudeSettings, 'utf8')).toBe(before);
    expect(readFileSync(other, 'utf8')).toBe(before);
    expect(backups()).toEqual([]);
  });

  it('a settings file that is a folder, or that cannot be read, is an error of a remove and never a throw; the other file is still cleaned', () => {
    mkdirSync(paths.claudeSettings);
    mkdirSync(join(paths.setupHome, '.gemini', 'config'));
    write(paths.agyHooks, packagedAgyHookSnippet(EXE));
    const s = service();
    // The window says why, and offers nothing for that file.
    expect(s.get().items.map((i) => [i.status, i.reason, i.installable])).toEqual([['unreadable', '讀取失敗 EISDIR', false], ['unreadable', '讀取失敗 EISDIR', false], ['installed', null, false]]);
    // An install leaves it alone: the window already says why.
    expect(s.install(['hooks', 'statusline'])).toMatchObject({ changed: [], errors: [] });
    const r = s.remove();
    expect(r.errors).toEqual([SETUP_TEXT.readFailed('~/.claude/settings.json', 'EISDIR')]);
    expect(r.changed).toEqual(['agy']);
    expect(readJson(paths.agyHooks)).toEqual({});
    expect(readdirSync(paths.claudeSettings)).toEqual([]);
    expect(backups()).toEqual([]);

    const denied = (): string => {
      throw Object.assign(new Error('denied'), { code: 'EACCES' });
    };
    expect(service(INSTALL, { readFile: denied }).remove().errors).toEqual([SETUP_TEXT.readFailed('~/.claude/settings.json', 'EACCES'), SETUP_TEXT.readFailed('~/.gemini/config/hooks.json', 'EACCES')]);
  });

  it('not offered without a target: nothing read, nothing written, and the window says why', () => {
    const s = service(null);
    expect(s.get()).toMatchObject({ available: false, items: [], shell: null, prompt: false });
    expect(s.install(['hooks']).errors).toEqual([SETUP_TEXT.unavailable]);
    expect(s.remove().errors).toEqual([SETUP_TEXT.unavailable]);
    s.dismiss();
    expect(readdirSync(join(paths.setupHome, '.claude'))).toEqual([]);
    expect(readdirSync(dir).sort()).toEqual(['home']);
  });
});
