/**
 * One-click setup in the main process (12/9 第 1 點 S2): reads Claude Code's settings, agy's hooks.json and Codex's
 * hooks.json (12/10 第 6 點), and writes what `src/shared/setup.ts` plans, only when the window (or `--unsetup`) asks.
 * Every write backs the file up first, next to it, and goes through a temp file and a rename. Codex's hooks run a shim
 * in the office's own folder, which needs no backup. No Electron import: tests use temp dirs.
 */
import { copyFileSync, existsSync, lstatSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { displayPath } from '../../shared/data-paths.ts';
import { parseStatusline } from '../../shared/formats.ts';
import { writeTextAtomic } from '../../shared/launcher.ts';
import { SETUP_ITEMS, codexHooksHold, inspectSetup, planInstall, planRemove, promptsSetup, settingsGitBashPath, setupSignature, type FileText, type SetupData, type SetupFileId, type SetupInput, type SetupItem, type SetupResult, type SetupWrites } from '../../shared/setup.ts';
import { findGitBash, OFFICE_WRITER, type StatuslineShell, type StatuslineTarget } from '../../shared/statusline.ts';

/** A status line that wrote the quota this recently records Opus's quota; once seen, `setup.json` remembers it. */
export const QUOTA_FRESH_MS = 24 * 60 * 60 * 1000;

export interface SetupPaths {
  setupHome: string;
  claudeSettings: string;
  agyHooks: string;
  /** Codex's hooks.json, under `CODEX_HOME` or `~/.codex`. */
  codexHooks: string;
  /** The shim Codex's hook command runs, in the office's own folder. */
  codexShim: string;
  setupFile: string;
  /** `statusline-state.json`, whose age says whether another status line already records the quota. */
  statusline: string;
}

/** What the office's hook and status line run. The shell comes from the settings each time they are read. */
export type SetupTarget = Omit<StatuslineTarget, 'shell'>;

export interface SetupServiceDeps {
  paths: SetupPaths;
  /** Null when setup is not offered (a source checkout in default mode). */
  target: SetupTarget | null;
  /** Where Claude Code looks for Git Bash, besides the settings' own `env`: the office's environment and disk. */
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  /** `--dump-state` only reads: a quota seen is not remembered in `setup.json`. */
  readOnly?: boolean;
  now?: () => Date;
  /** A file's text, null when there is none; throws when it cannot be read. Tests stand another writer in front of it. */
  readFile?: (path: string) => string | null;
}

export interface SetupService {
  get(): SetupData;
  /** Installs the items named, those an install would change; anything else in `ids` is ignored. */
  install(ids: unknown): SetupResult;
  /** Takes the office out of every file. */
  remove(): SetupResult;
  /** The window closed: it opens by itself again only when the state changes. */
  dismiss(): void;
}

export const SETUP_TEXT = {
  unavailable: '從原始碼執行時不提供模型 hook 設定，請用 npm run hook-snippet',
  conflict: (file: string) => `${file} 剛好被別的程式改了，沒有寫入：請再按一次`,
  writeFailed: (file: string, code: string) => `寫不進 ${file}（${code}），沒有寫入`,
  readFailed: (file: string, code: string) => `讀不到 ${file}（${code}），沒有改它`,
  hardLink: (file: string) => `${file} 有別的硬連結，改寫會讓它們分開，沒有寫入：請照使用說明手動設定`,
  shimFailed: (code: string) => `寫不進 Codex 的 hook 轉接檔 pixel-office-codex-hook.cmd（${code}），沒有改 Codex 的設定`,
  shimNotRemoved: (code: string) => `刪不掉 Codex 的 hook 轉接檔 pixel-office-codex-hook.cmd（${code}）`,
  shimKept: (file: string) => `留著 Codex 的 hook 轉接檔 pixel-office-codex-hook.cmd：${file} 裡還有辦公室的 hook 會執行它`,
  shimKeptUnknown: (file: string) => `留著 Codex 的 hook 轉接檔 pixel-office-codex-hook.cmd：讀不懂 ${file}，不知道還有沒有 hook 會執行它`,
} as const;

/** `setup.json`: the state the window was last closed on, and whether another status line has recorded the quota. */
interface SetupFile {
  dismissed?: string;
  quotaSeen?: true;
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? 'error';

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    // No such file, or no such folder (`~/.claude` a plain file): nothing to read, not a failure.
    if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') return null;
    throw error;
  }
}

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const pad = (n: number) => String(n).padStart(2, '0');
/** Local time, `YYYYMMDD-HHmmss`. */
const stamp = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

/** `<file>.pixel-office-backup-<stamp>`, with `-2`, `-3`… when one from the same second is there. */
export function backupPath(file: string, now: Date, exists: (path: string) => boolean = existsSync): string {
  const base = `${file}.pixel-office-backup-${stamp(now)}`;
  let path = base;
  for (let n = 2; exists(path); n++) path = `${base}-${n}`;
  return path;
}

/**
 * Where a write of `path` goes: a symlink's target, since a temp file renamed over the link would make it a plain file.
 * A file with another hard link is refused: the rename would leave the other name holding the old text.
 */
function destination(path: string): { path: string } | { refused: true } {
  let link: boolean;
  try {
    link = lstatSync(path).isSymbolicLink();
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return { path };
    throw error;
  }
  // A link to nowhere throws here: a write would replace it.
  const real = link ? realpathSync(path) : path;
  return statSync(real).nlink > 1 ? { refused: true } : { path: real };
}

export function createSetupService({ paths, target, env = process.env, exists = existsSync, readOnly = false, now = () => new Date(), readFile = readText }: SetupServiceDeps): SetupService {
  // A Codex folder outside the home (`CODEX_HOME`) is named by the variable, so no full path reaches the window or the dump.
  const codexFolder = dirname(paths.codexHooks);
  const codexOutside = !displayPath(codexFolder, paths.setupHome).startsWith('~');
  const inCodexFolder = (path: string) => path.toLowerCase().startsWith(codexFolder.toLowerCase()) && /^(?:$|[\\/])/.test(path.slice(codexFolder.length));
  const show = (path: string) =>
    codexOutside && inCodexFolder(path) ? `$CODEX_HOME${path.slice(codexFolder.length)}` : displayPath(path, paths.setupHome).replaceAll('\\', '/');
  const files: Record<SetupFileId, string> = { claudeSettings: paths.claudeSettings, agyHooks: paths.agyHooks, codexHooks: paths.codexHooks };
  const shown: Record<SetupFileId, string> = { claudeSettings: show(paths.claudeSettings), agyHooks: show(paths.agyHooks), codexHooks: show(paths.codexHooks) };

  /** Another status line wrote the quota in the last day; one the office's own status line wrote never counts. */
  function quotaFresh(): boolean {
    try {
      const state = parseStatusline(readFileSync(paths.statusline, 'utf8'));
      return state.writer !== OFFICE_WRITER && now().getTime() - Date.parse(state.updated_at) < QUOTA_FRESH_MS;
    } catch {
      return false;
    }
  }

  function loadSetupFile(): SetupFile {
    try {
      const value = JSON.parse(readFileSync(paths.setupFile, 'utf8')) as Record<string, unknown>;
      return { ...(typeof value.dismissed === 'string' ? { dismissed: value.dismissed } : {}), ...(value.quotaSeen === true ? { quotaSeen: true } : {}) };
    } catch {
      return {};
    }
  }

  const saveSetupFile = (change: SetupFile) => writeTextAtomic(paths.setupFile, `${JSON.stringify({ ...loadSetupFile(), ...change }, null, 2)}\n`);

  /** Claude Code's shell: Git Bash where it would find one, the settings' `CLAUDE_CODE_GIT_BASH_PATH` first, else PowerShell. */
  function shellOf(claudeSettings: FileText): StatuslineShell {
    const fromSettings = settingsGitBashPath(claudeSettings);
    return findGitBash(fromSettings === undefined ? env : { ...env, CLAUDE_CODE_GIT_BASH_PATH: fromSettings }, exists) === null ? 'powershell' : 'bash';
  }

  /** A file that is there but cannot be read (locked, a folder, no access) is its error code, never a throw. */
  function readSafe(path: string): FileText {
    try {
      return readFile(path);
    } catch (error) {
      return { error: codeOf(error) };
    }
  }

  /** The files as they are now, and what this install would write into them. */
  function read(install: SetupTarget): SetupInput {
    const claudeSettings = readSafe(paths.claudeSettings);
    return {
      claudeSettings,
      claudeDir: isDir(dirname(paths.claudeSettings)),
      agyHooks: readSafe(paths.agyHooks),
      agyDir: isDir(dirname(dirname(paths.agyHooks))),
      codexHooks: readSafe(paths.codexHooks),
      codexDir: isDir(dirname(paths.codexHooks)),
      codexShim: { path: paths.codexShim, text: readSafe(paths.codexShim) },
      quotaSeen: quotaFresh() || loadSetupFile().quotaSeen === true,
      target: { ...install, shell: shellOf(claudeSettings) },
    };
  }

  /**
   * The state now. `remember`: a quota seen goes into `setup.json`. Never on the read right after a write, when the
   * quota file may be one the office's status line wrote just before the write took it out.
   */
  function inspect(remember: boolean): SetupData {
    if (target === null) return { available: false, items: [], shell: null, prompt: false, files: shown };
    const input = read(target);
    const items = inspectSetup(input);
    const saved = loadSetupFile();
    // Seen fresh once, another status line counts as recording the quota from then on, so a quiet day never makes
    // wrapping it a suggestion again. A file that cannot be written loses only the memory, never the window.
    if (remember && items.some((i) => i.status === 'other-has-quota') && saved.quotaSeen !== true) {
      try {
        saveSetupFile({ quotaSeen: true });
      } catch {
        // Seen again on the next fresh read.
      }
    }
    return { available: true, items, shell: input.target.shell, prompt: promptsSetup(items, saved.dismissed ?? null), files: shown };
  }

  const get = () => inspect(!readOnly);

  /**
   * Writes one file as `plan` has it, from a fresh read. The file is read once more just before the write: if Claude
   * Code (or anyone) changed it in between, the plan starts over once, and gives up the second time. `unread`: a file
   * that cannot be read is an error (a remove cannot tell whether the office is in it), or is left alone (an install,
   * whose window already says why).
   */
  function write(install: SetupTarget, id: SetupFileId, plan: (input: SetupInput) => SetupWrites, unread: 'error' | 'skip'): { backup: string | null } | { error: string } | null {
    for (let attempt = 0; attempt < 2; attempt++) {
      const input = read(install);
      const current = input[id];
      if (current !== null && typeof current === 'object') return unread === 'error' ? { error: SETUP_TEXT.readFailed(shown[id], current.error) } : null;
      const text = plan(input)[id];
      if (text === undefined) return null;
      const path = files[id];
      try {
        if (readFile(path) !== input[id]) continue;
        const to = destination(path);
        if ('refused' in to) return { error: SETUP_TEXT.hardLink(shown[id]) };
        const backup = input[id] === null ? null : backupPath(path, now());
        if (backup !== null) copyFileSync(path, backup);
        writeTextAtomic(to.path, text);
        return { backup: backup && show(backup) };
      } catch (error) {
        return { error: SETUP_TEXT.writeFailed(shown[id], codeOf(error)) };
      }
    }
    return { error: SETUP_TEXT.conflict(shown[id]) };
  }

  /**
   * Writes or deletes Codex's shim as `plan` has it, from a fresh read. Returns the error, or null when it is done or
   * there was nothing to do.
   */
  function writeShim(install: SetupTarget, plan: (input: SetupInput) => SetupWrites): string | null {
    const text = plan(read(install)).codexShim;
    if (text === undefined) return null;
    try {
      if (text === null) rmSync(paths.codexShim, { force: true });
      else writeTextAtomic(paths.codexShim, text);
      return null;
    } catch (error) {
      return text === null ? SETUP_TEXT.shimNotRemoved(codeOf(error)) : SETUP_TEXT.shimFailed(codeOf(error));
    }
  }

  /**
   * A remove deletes the shim only once no hook can run it: the write to Codex's hooks.json went through (or had
   * nothing to do), and a fresh read of it holds no office hook. Otherwise the shim stays, and the error says why.
   */
  function removeShim(install: SetupTarget, codexFailed: boolean): string | null {
    const input = read(install);
    if (typeof input.codexShim.text !== 'string') return null;
    const holds = codexHooksHold(input.codexHooks);
    if (holds === 'unknown') return SETUP_TEXT.shimKeptUnknown(shown.codexHooks);
    if (holds === 'office' || codexFailed) return SETUP_TEXT.shimKept(shown.codexHooks);
    return writeShim(install, () => ({ codexShim: null }));
  }

  function run(plan: (input: SetupInput) => SetupWrites, unread: 'error' | 'skip', op: 'install' | 'remove'): SetupResult {
    if (target === null) return { data: get(), changed: [], backups: [], errors: [SETUP_TEXT.unavailable] };
    const before = inspect(false).items;
    const backups: string[] = [];
    const errors: string[] = [];
    // An install writes the shim before Codex's hooks.json, and skips that file when it could not: no hook may run a
    // missing shim. A remove takes the hooks out first, then the shim.
    const shimError = op === 'install' ? writeShim(target, plan) : null;
    if (shimError !== null) errors.push(shimError);
    let codexFailed = false;
    for (const id of Object.keys(files) as SetupFileId[]) {
      if (id === 'codexHooks' && shimError !== null) continue;
      const done = write(target, id, plan, unread);
      if (done === null) continue;
      if ('error' in done) {
        errors.push(done.error);
        if (id === 'codexHooks') codexFailed = true;
      } else if (done.backup !== null) backups.push(done.backup);
    }
    if (op === 'remove') {
      const removeError = removeShim(target, codexFailed);
      if (removeError !== null) errors.push(removeError);
    }
    const data = inspect(false);
    const changed = data.items.filter((item) => before.find((b) => b.id === item.id)?.status !== item.status).map((item) => item.id);
    return { data, changed, backups, errors };
  }

  return {
    get,
    install(ids) {
      const chosen = Array.isArray(ids) ? SETUP_ITEMS.filter((id) => ids.includes(id)) : [];
      return run((input) => planInstall(input, chosen), 'skip', 'install');
    },
    remove: () => run(planRemove, 'error', 'remove'),
    dismiss() {
      if (target === null) return;
      saveSetupFile({ dismissed: setupSignature(get().items) });
    },
  };
}
