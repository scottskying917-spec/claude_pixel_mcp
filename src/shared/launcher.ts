import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, win32 } from 'node:path';
import { AGY_CONTROLLER_ROLE, AGY_ROLE_ENV } from './agy-hook.ts';
import { ACCOUNTS, CMD_UNSAFE, envValue, findOnPath, isFullPath, lookupPath, type AccountAction, type AccountId } from './accounts.ts';
import { HANDOFF_PROMPT, agyModelOf, parseClaudeLaunch, parseCodexLaunch, parseControllerId } from './model-switch.ts';
import { launchChoiceFor } from './conversations.ts';
import { MAX_PINNED_ROOMS } from './rooms.ts';
import { terminalPrograms, type TerminalPrograms } from './system-exe.ts';
import type { ClaudeLaunch, CodexLaunch, ControllerId, TerminalLaunch } from './types.ts';

/** A process to start: never a shell, the arguments go to it as an array. */
export interface SpawnPlan {
  file: string;
  args: string[];
  cwd: string;
  /** Added to the launcher's own environment. */
  env: Record<string, string>;
}

/**
 * What the tab of a project's terminal shows (12/10 分頁): the project's name, kept there (Claude Code would put its
 * conversation's title in its place), in the colour of the project's room. Made by `terminalTab`, so it is clean.
 */
export interface TerminalTab {
  readonly title: string;
  readonly color: string;
}

const TAB_COLOR = /^#[0-9a-f]{6}$/i;
const TAB_TITLE_MAX = 60;

/**
 * A tab for the project shown as `name` in colour `color` (`#rrggbb`), or null when nothing is left to show: control
 * characters go, and leading dashes, which wt would read as an option.
 */
export function terminalTab(name: string | null, color: string): TerminalTab | null {
  const cleaned = (name ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/^[\s-]+/, '').trim();
  // By code point: a cut between the halves of an emoji would leave wt half a character.
  const title = Array.from(cleaned).slice(0, TAB_TITLE_MAX).join('').trim();
  return title === '' || !TAB_COLOR.test(color) ? null : { title, color };
}

/** wt splits its command line at `;`, so an argument (a folder name, say) keeps one only as `\;`. */
const wtArg = (arg: string) => arg.replaceAll(';', '\\;');

/**
 * What Claude Code adds: its model and effort when the menu chose them (12/9), then nothing (a new conversation, or
 * the CLI alone), its own picker, or the conversation by id.
 */
function claudeFlags(choice: TerminalLaunch, claude: ClaudeLaunch | null): string {
  const model = claude === null ? '' : ` --model ${claude.model} --effort ${claude.effort}`;
  return model + (choice.kind === 'resume' ? ` --resume ${choice.id}` : choice.kind === 'resume-picker' ? ' --resume' : '');
}

/**
 * Codex (第 4 點) on its own default model at the menu's effort, a root `-c` that its `resume` takes too: a new
 * conversation with the fixed hand-off prompt in single quotes, which PowerShell takes literally, its own picker, or
 * the CLI alone.
 */
function codexCommand(cli: string, choice: TerminalLaunch, codex: CodexLaunch | null): string {
  const effort = codex === null ? '' : ` -c model_reasoning_effort=${codex.effort}`;
  return `${cli}${effort}${choice.kind === 'resume-picker' ? ' resume' : choice.kind === 'interactive' ? '' : ` '${HANDOFF_PROMPT}'`}`;
}

/**
 * `command` in a new PowerShell window in `projectDir`: Windows Terminal when `wtPath` is set, else a new console window.
 * The folder reaches wt only as `-d`; without wt it travels only as the spawn's cwd, never on a command line. Each
 * title has a space, or Node quotes it anyway, so `start` reads it as the title. cmd and PowerShell go by their full
 * paths: `start` and wt would otherwise look in the project folder first (審查第 1 點).
 */
function shellWindow({ projectDir, wtPath, system, title, tab = null, command }: { projectDir: string; wtPath: string | null; system: TerminalPrograms; title: string; tab?: TerminalTab | null; command: string }): { file: string; args: string[] } {
  const shell = [system.powershell, '-NoLogo', '-NoExit', '-Command', command];
  // A detached child with ignored stdio gets NUL for its std handles, so PowerShell spawned directly
  // could not take input. `start` opens a fresh console window whose handles are the console's own. Its title is
  // the program's: start cannot keep one, and takes a title with no space for the program to run.
  if (wtPath === null) return { file: system.cmd, args: ['/d', '/c', 'start', title, ...shell] };
  // A project's tab keeps its name whatever the program sets (12/10 分頁), in its room's colour.
  const named = tab === null ? ['--title', title] : ['--title', tab.title, '--suppressApplicationTitle', '--tabColor', tab.color];
  return { file: wtPath, args: ['-w', 'new', '-d', projectDir, ...named, ...shell].map(wtArg) };
}

/** The typographic quotes PowerShell reads as quotes, and control characters: a path holding one is refused. */
const POWERSHELL_UNSAFE = /[\u2018-\u201e\x00-\x1f]/;

/** Why a program cannot run in a new window: not on PATH, or its path holds a character the command line cannot carry. */
export type ProgramRefusal = 'missing' | 'unsafe';

/**
 * How a new PowerShell window calls `program` (審查第 6 點): `& '<full path>'` of the first match on PATH in PATHEXT
 * order, so an npm CLI runs as its `.cmd` shim, never as the `.ps1` a Restricted execution policy refuses. A `'` in
 * the path is doubled, as PowerShell's single quotes read it (第 2 輪第 1 點); cmd's `start` and wt pass it as is.
 */
export function powershellCall(program: string, env: Record<string, string | undefined>, exists: (path: string) => boolean): { ok: true; call: string } | { ok: false; reason: ProgramRefusal } {
  const { path, pathext } = lookupPath(env);
  const file = findOnPath(program, path, pathext, exists);
  if (file === null) return { ok: false, reason: 'missing' };
  if (POWERSHELL_UNSAFE.test(file) || CMD_UNSAFE.test(file)) return { ok: false, reason: 'unsafe' };
  return { ok: true, call: `& '${file.replaceAll("'", "''")}'` };
}

/**
 * The controller's CLI in `projectDir`, in a new window (`shellWindow`), called as `cli` says (its bare name when
 * none is given). Claude Code runs with `--model <alias> --effort <level>` when `claude` is set, then `--resume` (its
 * picker) or `--resume <id>` as `launch` asks. Codex runs as `codexCommand` says. An agy model resumes a conversation
 * by its id, starts a new one with the fixed hand-off prompt in single quotes, which PowerShell takes literally, or
 * for `interactive` runs alone, waiting for the player. PowerShell first marks that agy as the
 * controller for its hook (`PIXEL_OFFICE_AGY_ROLE`): set on the command line, since a new wt window does not reliably
 * get the caller's environment, and removed once agy exits, so a `claude` typed later in the same `-NoExit` window
 * does not pass it on.
 */
export function switchTerminalCommand({ projectDir, wtPath, system, controller, cli, launch = { kind: 'new' }, claude = null, codex = null, tab = null }: {
  projectDir: string;
  wtPath: string | null;
  system: TerminalPrograms;
  controller: ControllerId;
  cli?: string;
  launch?: TerminalLaunch;
  claude?: ClaudeLaunch | null;
  codex?: CodexLaunch | null;
  /** The project's tab (12/10 分頁); null keeps the program's name on it, as before. */
  tab?: TerminalTab | null;
}): { file: string; args: string[] } {
  // The types admit any `agy:<text>` and any id; only whitelisted ones may reach a command line, whoever calls this.
  if (parseControllerId(controller) === null) throw new Error(`invalid controller: ${JSON.stringify(controller)}`);
  const choice = launch.kind === 'interactive' ? launch : launchChoiceFor(controller, launch);
  if (choice === null) throw new Error(`invalid launch for ${controller}: ${JSON.stringify(launch)}`);
  if (claude !== null && (controller !== 'claude' || parseClaudeLaunch(claude) === null)) throw new Error(`invalid Claude Code launch for ${controller}: ${JSON.stringify(claude)}`);
  if (codex !== null && (controller !== 'codex' || parseCodexLaunch(codex) === null)) throw new Error(`invalid Codex launch for ${controller}: ${JSON.stringify(codex)}`);
  if (tab !== null && terminalTab(tab.title, tab.color)?.title !== tab.title) throw new Error(`invalid tab: ${JSON.stringify(tab)}`);
  const window = { projectDir, wtPath, system, tab };
  if (controller === 'claude') return shellWindow({ ...window, title: 'Claude Code', command: (cli ?? 'claude') + claudeFlags(choice, claude) });
  if (controller === 'codex') return shellWindow({ ...window, title: 'Codex ChatGPT', command: codexCommand(cli ?? 'codex', choice, codex) });
  const model = agyModelOf(controller)!;
  const agyCli = cli ?? 'agy';
  const agy = `${agyCli} --model ${model}${choice.kind === 'resume' ? ` --conversation ${choice.id}` : choice.kind === 'interactive' ? '' : ` -i '${HANDOFF_PROMPT}'`}`;
  const command = `$env:${AGY_ROLE_ENV}='${AGY_CONTROLLER_ROLE}'; try { ${agy} } finally { Remove-Item Env:${AGY_ROLE_ENV} -ErrorAction SilentlyContinue }`;
  return shellWindow({ ...window, title: `agy ${model}`, command });
}

/** The `wt.exe` app alias, then one on PATH; null when neither exists. Only full paths: never one in the current folder. */
export function findWindowsTerminal(env: Record<string, string | undefined>, exists: (path: string) => boolean): string | null {
  const localAppData = envValue(env, 'LOCALAPPDATA');
  const pathDirs = (envValue(env, 'PATH') ?? '').split(';').map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'));
  const dirs = [localAppData && win32.join(localAppData, 'Microsoft', 'WindowsApps'), ...pathDirs];
  return dirs.filter((dir): dir is string => typeof dir === 'string' && isFullPath(dir)).map((dir) => win32.join(dir, 'wt.exe')).find(exists) ?? null;
}

interface LaunchInput {
  projectDir: string;
  env: Record<string, string | undefined>;
  /** Runs the fake terminal: Electron itself, in Node mode. */
  execPath: string;
  exists: (path: string) => boolean;
}

/** The real plan, or in isolated mode the fake terminal (`PIXEL_OFFICE_TERMINAL`) handed that plan as JSON instead. */
function throughFakeTerminal(real: SpawnPlan, { env, execPath }: Pick<LaunchInput, 'env' | 'execPath'>, needsFake: string | null): SpawnPlan {
  const isolated = Boolean(env.PIXEL_OFFICE_DATA_DIR);
  const fake = isolated && env.PIXEL_OFFICE_TERMINAL;
  if (isolated && !fake && needsFake !== null) throw new Error(needsFake);
  if (!fake) return real;
  return { file: execPath, args: [fake, JSON.stringify({ file: real.file, args: real.args, cwd: real.cwd })], cwd: real.cwd, env: { ELECTRON_RUN_AS_NODE: '1' } };
}

const wtPathOf = ({ env, exists }: Pick<LaunchInput, 'env' | 'exists'>) => (env.PIXEL_OFFICE_DATA_DIR && env.PIXEL_OFFICE_NO_WT === '1' ? null : findWindowsTerminal(env, exists));

/**
 * What the model switch, `--launch` for Claude Code, or a room's 「＋」 (`interactive`) starts for `controller` in
 * `projectDir`: always a new window, never one already open.
 * The CLI goes by the full path `powershellCall` finds, else by its bare name, which PowerShell looks up on PATH only.
 * Tests set three seams, honored only in isolated mode: `PIXEL_OFFICE_TERMINAL` (a Node script that receives
 * the real plan as JSON instead of running it), `PIXEL_OFFICE_CLAUDE_CMD` (runs in place of `claude`, never of agy or
 * Codex) and `PIXEL_OFFICE_NO_WT=1` (acts as if wt were missing).
 */
export function switchLaunchPlan(input: LaunchInput & { controller: ControllerId; launch?: TerminalLaunch; claude?: ClaudeLaunch | null; codex?: CodexLaunch | null; tab?: TerminalTab | null }): SpawnPlan {
  const { projectDir, controller, launch, claude, codex, tab, env, exists } = input;
  const program = controller === 'claude' || controller === 'codex' ? controller : 'agy';
  const fakeClaude = controller === 'claude' && env.PIXEL_OFFICE_DATA_DIR ? env.PIXEL_OFFICE_CLAUDE_CMD : undefined;
  const found = powershellCall(program, env, exists);
  const cli = fakeClaude || (found.ok ? found.call : program);
  const real = { ...switchTerminalCommand({ projectDir, wtPath: wtPathOf(input), system: terminalPrograms(env, exists), controller, cli, launch, claude, codex, tab }), cwd: projectDir, env: {} };
  // `agy -i` and `codex '<prompt>'` run the hand-off prompt at once and spend quota, and neither has a stand-in, so an
  // isolated run must fake the terminal for agy and Codex whatever the launch.
  return throughFakeTerminal(real, input, controller === 'claude' ? null : `isolated mode launches ${controller === 'codex' ? 'Codex' : 'agy'} only through PIXEL_OFFICE_TERMINAL`);
}

/**
 * The accounts window's terminal (第 4 點): the official command for `action` on `id`, in a new window in `homeDir`,
 * never a project's (審查第 1 點). Only the fixed command lines of `ACCOUNTS` can run, their program (the CLI, or npm
 * for Codex's install) by the full path `powershellCall` finds, or why it cannot run. An isolated run must fake the
 * terminal, so a test never logs anyone in.
 */
export function accountLaunchPlan(input: Omit<LaunchInput, 'projectDir'> & { homeDir: string; id: AccountId; action: AccountAction }): { ok: true; plan: SpawnPlan } | { ok: false; reason: ProgramRefusal } {
  const { id, action, homeDir, env, exists } = input;
  const command = ACCOUNTS[id].actions[action];
  if (command === undefined) throw new Error(`${id} has no ${action} command`);
  const [program, ...args] = command.split(' ');
  const cli = powershellCall(program, env, exists);
  if (!cli.ok) return cli;
  const window = { projectDir: homeDir, wtPath: wtPathOf(input), system: terminalPrograms(env, exists), title: `${ACCOUNTS[id].command} ${action}` };
  const real = { ...shellWindow({ ...window, command: [cli.call, ...args].join(' ') }), cwd: homeDir, env: {} };
  return { ok: true, plan: throughFakeTerminal(real, input, 'isolated mode opens the accounts terminal only through PIXEL_OFFICE_TERMINAL') };
}

/** What a launch opens: the folder (undefined: none yet), whether to ask for one first, and whether Claude Code opens there. */
export interface LaunchTarget {
  dir: string | undefined;
  ask: boolean;
  terminal: boolean;
}

/**
 * `--launch`, and a double-click: `--project`, else the last project (the caller passes it only while it is still a
 * folder), else the folder dialog, which so only the first start shows. The installer restarts the app with `--updated`
 * after an update: that reopens the office alone, with no second Claude Code and never a dialog.
 */
export function launchTarget({ projectArg, lastProject, updated }: { projectArg: string | undefined; lastProject: string | undefined; updated: boolean }): LaunchTarget {
  const dir = projectArg ?? lastProject;
  return { dir, ask: dir === undefined && !updated, terminal: !updated };
}

/** What `launcher.json` keeps. A file from before 12/10 has only `lastProject`. */
export interface LauncherConfig {
  /** The folder of the room the office was on last: what a double-click opens. */
  lastProject: string | undefined;
  /** The pinned rooms' folders, in tab order (12/10 第 11 點), at most MAX_PINNED_ROOMS. */
  projects: string[];
}

/** `launcher.json` as far as it is usable: a missing, corrupt or odd file, or an entry that is not a full path, means none. */
export function loadLauncher(file: string): LauncherConfig {
  try {
    const config = JSON.parse(readFileSync(file, 'utf8')) as { lastProject?: unknown; projects?: unknown } | null;
    const full = (value: unknown): value is string => typeof value === 'string' && isAbsolute(value);
    // The newest pins are kept, as `rememberProject` keeps them.
    const projects = Array.isArray(config?.projects) ? config.projects.filter(full).slice(-MAX_PINNED_ROOMS) : [];
    return { lastProject: full(config?.lastProject) ? config.lastProject : undefined, projects };
  } catch {
    return { lastProject: undefined, projects: [] };
  }
}

/** Writes `file` whole or not at all, so a crash mid-write never leaves a torn file; a failed write leaves no temp file. */
export function writeTextAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export const saveLauncher = (file: string, { lastProject, projects }: LauncherConfig): void => writeTextAtomic(file, `${JSON.stringify({ lastProject, projects }, null, 2)}\n`);
