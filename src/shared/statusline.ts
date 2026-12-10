/**
 * The office's Claude Code status line (12/9 第 1 點 S3): the command written into `statusLine.command`, how the office
 * recognises its own, and what one run prints and records. Pure: the run itself is src/hook/statusline-run.ts.
 *
 * Claude Code hands `statusLine.command` to a shell (Git Bash when it finds one, else PowerShell), so the command is a
 * string in that shell's syntax. It runs the installed exe as node (`ELECTRON_RUN_AS_NODE=1`) on the bundled
 * `pixel-statusline.js`: started as Electron, the exe prints a line break to stdout before any code runs (measured on
 * Electron 45), which would be an empty first row of the status line.
 */
import { posix, win32 } from 'node:path';
import { isFullPath } from './accounts.ts';
import type { StatuslineState, StatuslineWindow } from './formats.ts';

/** The shell Claude Code runs the status line in. */
export type StatuslineShell = 'bash' | 'powershell';
export const STATUSLINE_SHELLS: readonly StatuslineShell[] = ['bash', 'powershell'];

/** The script the status line runs, `dist-electron/hook/pixel-statusline.js` in the app. */
export const STATUSLINE_SCRIPT = 'pixel-statusline.js';
/** The installed exe's file name (electron-builder.yml `productName`). */
export const OFFICE_EXE = 'Pixel Office.exe';

/** What the status line runs: the exe and the script, both absolute. */
export interface StatuslineTarget {
  exe: string;
  script: string;
  shell: StatuslineShell;
}

/** `name` is a path to the installed exe (any folder), by its file name, either slash, any case. */
export const isOfficeExe = (path: string): boolean => win32.basename(path).toLowerCase() === OFFICE_EXE.toLowerCase();

const NODE_ENV = 'ELECTRON_RUN_AS_NODE=1';
const B64 = '[A-Za-z0-9+/]+={0,2}';
/** Every command the office writes, in each shell's form; the groups are the exe, the script, the shell and the wrap. */
const FORMS: Readonly<Record<StatuslineShell, RegExp>> = {
  bash: new RegExp(`^${NODE_ENV} "([^"]+)" "([^"]+)"(?: --shell (bash|powershell) --wrap (${B64}))?$`),
  powershell: new RegExp(`^\\$env:${NODE_ENV}; & '([^']+)' '([^']+)'(?: --shell (bash|powershell) --wrap (${B64}))?$`),
};

/** A path as both shells take it: forward slashes, since Git Bash eats an unquoted backslash. */
const forward = (path: string) => path.replaceAll('\\', '/');

/**
 * Each shell's quote: bash's `"…"` still expands `$`, `` ` `` and `\`, and PowerShell's `'…'` ends at `'` and at
 * each typographic quote it reads as one (U+2018–U+201B, U+201C–U+201E). A path holding one of those (or a control
 * character) is refused: the status line could not run it.
 */
const UNSAFE: Readonly<Record<StatuslineShell, RegExp>> = { bash: /["$`\\\x00-\x1f]/, powershell: /['‘-„\x00-\x1f]/ };

/** The original command, carried whole in the office's own as base64: `[A-Za-z0-9+/=]`, which neither shell touches. */
export const encodeWrap = (command: string): string => Buffer.from(command, 'utf8').toString('base64');
export const decodeWrap = (b64: string): string => Buffer.from(b64, 'base64').toString('utf8');

/**
 * The `statusLine.command` for `target`, wrapping `original` (another status line's command) when given. Throws for a
 * path its shell cannot carry.
 */
export function statuslineCommand({ exe, script, shell }: StatuslineTarget, original: string | null): string {
  const [a, b] = [forward(exe), forward(script)];
  if (UNSAFE[shell].test(a) || UNSAFE[shell].test(b)) throw new Error(`the install path cannot be written into a ${shell === 'bash' ? 'Git Bash' : 'PowerShell'} status line`);
  const wrap = original === null ? '' : ` --shell ${shell} --wrap ${encodeWrap(original)}`;
  return shell === 'bash' ? `${NODE_ENV} "${a}" "${b}"${wrap}` : `$env:${NODE_ENV}; & '${a}' '${b}'${wrap}`;
}

/** The parts of a command the office wrote, any install folder; null for anything else (another status line). */
export function parseStatuslineCommand(command: string): { exe: string; script: string; wrapped: string | null } | null {
  for (const form of Object.values(FORMS)) {
    const m = form.exec(command);
    if (!m) continue;
    const [, exe, script, , wrap] = m;
    if (!isOfficeExe(exe) || posix.basename(script).toLowerCase() !== STATUSLINE_SCRIPT) return null;
    return { exe, script, wrapped: wrap === undefined ? null : decodeWrap(wrap) };
  }
  return null;
}

/** The script's own arguments: `--shell <s> --wrap <b64>` runs that command, none prints the office's line. Null: neither. */
export function parseStatuslineArgs(args: readonly string[]): { wrapped: { shell: StatuslineShell; command: string } | null } | null {
  if (args.length === 0) return { wrapped: null };
  if (args.length !== 4 || args[0] !== '--shell' || args[2] !== '--wrap') return null;
  const shell = STATUSLINE_SHELLS.find((s) => s === args[1]);
  if (shell === undefined || !new RegExp(`^${B64}$`).test(args[3])) return null;
  return { wrapped: { shell, command: decodeWrap(args[3]) } };
}

/**
 * Where Claude Code finds Git Bash: `CLAUDE_CODE_GIT_BASH_PATH`, then the Git that `git.exe` on PATH belongs to, then
 * Git's default folders. Null: none, so Claude Code uses PowerShell.
 */
export function findGitBash(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string | null {
  const candidates: string[] = [];
  if (env.CLAUDE_CODE_GIT_BASH_PATH) candidates.push(env.CLAUDE_CODE_GIT_BASH_PATH);
  // A PATH folder that is not a full path would be read against the current folder: a project's, for a status line.
  for (const dir of (env.PATH ?? env.Path ?? '').split(';').filter(isFullPath)) {
    if (!exists(win32.join(dir, 'git.exe'))) continue;
    // Git\cmd, Git\bin and Git\mingw64\bin all hold a git.exe; bash.exe is in Git\bin.
    candidates.push(win32.join(dir, 'bash.exe'), win32.join(dir, '..', 'bin', 'bash.exe'), win32.join(dir, '..', '..', 'bin', 'bash.exe'));
  }
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)']) {
    if (root) candidates.push(win32.join(root, 'Git', 'bin', 'bash.exe'));
  }
  return candidates.find((path) => exists(path)) ?? null;
}

// ---- One run: Claude Code's stdin JSON ----

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function windowOf(raw: unknown): StatuslineWindow | undefined {
  return isObject(raw) && isNumber(raw.used_percentage) && isNumber(raw.resets_at) ? { used_percentage: raw.used_percentage, resets_at: raw.resets_at } : undefined;
}

const modelName = (input: unknown): string | null => {
  const model = isObject(input) ? input.model : undefined;
  return isObject(model) && typeof model.display_name === 'string' && model.display_name.trim() !== '' ? model.display_name.trim() : null;
};

/**
 * The `writer` of every `statusline-state.json` the office's status line writes: the setup tells it from one the
 * user's own status line wrote, which alone says that status line records the quota.
 */
export const OFFICE_WRITER = 'pixel-office';

/**
 * What `statusline-state.json` (docs/data-sources.md) gets from one stdin, or null when it carries no quota window
 * (an API-key account, or before the first reply).
 */
export function statuslineState(input: unknown, now: Date): StatuslineState | null {
  const limits = isObject(input) && isObject(input.rate_limits) ? input.rate_limits : {};
  const five_hour = windowOf(limits.five_hour);
  const seven_day = windowOf(limits.seven_day);
  if (!five_hour && !seven_day) return null;
  const model = modelName(input);
  return {
    updated_at: now.toISOString(),
    ...(model === null ? {} : { model }),
    rate_limits: { ...(five_hour ? { five_hour } : {}), ...(seven_day ? { seven_day } : {}) },
    writer: OFFICE_WRITER,
  };
}

/**
 * The office's own status line: the model, then each quota window used, ASCII only. PowerShell re-reads a native
 * program's output in the console's code page, which would garble anything else.
 */
export function statuslineText(input: unknown): string {
  const limits = isObject(input) && isObject(input.rate_limits) ? input.rate_limits : {};
  const parts = [modelName(input) ?? 'Claude Code'];
  for (const [key, label] of [['five_hour', '5h'], ['seven_day', '7d']] as const) {
    const w = windowOf(limits[key]);
    if (w) parts.push(`${label} ${Math.round(w.used_percentage)}%`);
  }
  return parts.join(' | ');
}
