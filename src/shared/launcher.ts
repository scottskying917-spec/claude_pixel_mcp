import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, posix, win32 } from 'node:path';
import { AGY_CONTROLLER_ROLE, AGY_ROLE_ENV } from './agy-hook.ts';
import { HANDOFF_PROMPT, agyModelOf, parseClaudeLaunch, parseControllerId } from './model-switch.ts';
import { launchChoiceFor } from './conversations.ts';
import type { ClaudeLaunch, ControllerId, SwitchLaunchChoice } from './types.ts';

/** A process to start: never a shell, the arguments go to it as an array. */
export interface SpawnPlan {
  file: string;
  args: string[];
  cwd: string;
  /** Added to the launcher's own environment. */
  env: Record<string, string>;
}

/** wt splits its command line at `;`, so an argument (a folder name, say) keeps one only as `\;`. */
const wtArg = (arg: string) => arg.replaceAll(';', '\\;');

/** What Claude Code adds: its model and effort when the menu chose them (12/9), then nothing, its own picker, or the conversation by id. */
function claudeFlags(choice: SwitchLaunchChoice, claude: ClaudeLaunch | null): string {
  const model = claude === null ? '' : ` --model ${claude.model} --effort ${claude.effort}`;
  return model + (choice.kind === 'new' ? '' : choice.kind === 'resume' ? ` --resume ${choice.id}` : ' --resume');
}

/**
 * The controller's CLI in `projectDir`: a new Windows Terminal window when `wtPath` is set, else a new console window.
 * Claude Code runs `claudeCommand`, with `--model <alias> --effort <level>` when `claude` is set, then `--resume` (its
 * picker) or `--resume <id>` as `launch` asks. An agy model resumes a
 * conversation by its id, or starts a new one with the fixed hand-off prompt in single quotes, which PowerShell takes
 * literally. PowerShell first marks that agy as the controller for its hook (`PIXEL_OFFICE_AGY_ROLE`): set on the
 * command line, since a new wt window does not reliably get the caller's environment, and removed once agy exits, so a
 * `claude` typed later in the same `-NoExit` window does not pass it on. The folder reaches wt only as
 * `-d`; without wt it travels only as the spawn's cwd, never on a command line. Each title has a space, so Node quotes
 * it and `start` reads it as the title.
 */
export function switchTerminalCommand({ projectDir, wtPath, controller, claudeCommand = 'claude', launch = { kind: 'new' }, claude = null }: {
  projectDir: string;
  wtPath: string | null;
  controller: ControllerId;
  claudeCommand?: string;
  launch?: SwitchLaunchChoice;
  claude?: ClaudeLaunch | null;
}): { file: string; args: string[] } {
  // The types admit any `agy:<text>` and any id; only whitelisted ones may reach a command line, whoever calls this.
  if (parseControllerId(controller) === null) throw new Error(`invalid controller: ${JSON.stringify(controller)}`);
  const choice = launchChoiceFor(controller, launch);
  if (choice === null) throw new Error(`invalid launch for ${controller}: ${JSON.stringify(launch)}`);
  if (claude !== null && (controller !== 'claude' || parseClaudeLaunch(claude) === null)) throw new Error(`invalid Claude Code launch for ${controller}: ${JSON.stringify(claude)}`);
  const model = agyModelOf(controller);
  const title = model === null ? 'Claude Code' : `agy ${model}`;
  const agy = choice.kind === 'resume' ? `agy --model ${model} --conversation ${choice.id}` : `agy --model ${model} -i '${HANDOFF_PROMPT}'`;
  const command = model === null ? claudeCommand + claudeFlags(choice, claude) : `$env:${AGY_ROLE_ENV}='${AGY_CONTROLLER_ROLE}'; try { ${agy} } finally { Remove-Item Env:${AGY_ROLE_ENV} -ErrorAction SilentlyContinue }`;
  const shell = ['powershell.exe', '-NoLogo', '-NoExit', '-Command', command];
  // A detached child with ignored stdio gets NUL for its std handles, so PowerShell spawned directly
  // could not take input. `start` opens a fresh console window whose handles are the console's own.
  if (wtPath === null) return { file: 'cmd.exe', args: ['/d', '/c', 'start', title, ...shell] };
  return { file: wtPath, args: ['-w', 'new', '-d', projectDir, '--title', title, ...shell].map(wtArg) };
}

/** Windows env names are case-insensitive; a plain copy of the env may spell them `Path` or `LocalAppData`. */
const envValue = (env: Record<string, string | undefined>, name: string) =>
  Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];

/** The `wt.exe` app alias, then one on PATH; null when neither exists. */
export function findWindowsTerminal(env: Record<string, string | undefined>, exists: (path: string) => boolean): string | null {
  const localAppData = envValue(env, 'LOCALAPPDATA');
  const pathDirs = (envValue(env, 'PATH') ?? '').split(';').map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'));
  const dirs = [localAppData && win32.join(localAppData, 'Microsoft', 'WindowsApps'), ...pathDirs];
  return dirs.filter((dir): dir is string => Boolean(dir)).map((dir) => win32.join(dir, 'wt.exe')).find(exists) ?? null;
}

interface LaunchInput {
  projectDir: string;
  env: Record<string, string | undefined>;
  /** Runs the fake terminal: Electron itself, in Node mode. */
  execPath: string;
  exists: (path: string) => boolean;
}

/**
 * What the model switch, or `--launch` for Claude Code, starts for `controller` in `projectDir`: always a new window, never one already open.
 * Tests set three seams, honored only in isolated mode: `PIXEL_OFFICE_TERMINAL` (a Node script that receives
 * the real plan as JSON instead of running it), `PIXEL_OFFICE_CLAUDE_CMD` (runs in place of `claude`, never of agy)
 * and `PIXEL_OFFICE_NO_WT=1` (acts as if wt were missing).
 */
export function switchLaunchPlan({ projectDir, controller, launch, claude, env, execPath, exists }: LaunchInput & { controller: ControllerId; launch?: SwitchLaunchChoice; claude?: ClaudeLaunch | null }): SpawnPlan {
  const isolated = Boolean(env.PIXEL_OFFICE_DATA_DIR);
  const claudeCommand = (isolated && env.PIXEL_OFFICE_CLAUDE_CMD) || 'claude';
  const wtPath = isolated && env.PIXEL_OFFICE_NO_WT === '1' ? null : findWindowsTerminal(env, exists);
  const real = { ...switchTerminalCommand({ projectDir, wtPath, controller, claudeCommand, launch, claude }), cwd: projectDir };
  const fake = isolated && env.PIXEL_OFFICE_TERMINAL;
  // `agy -i` runs the hand-off prompt at once and spends quota; nothing stands in for it, so an isolated run must fake the terminal.
  if (isolated && !fake && controller !== 'claude') throw new Error('isolated mode launches agy only through PIXEL_OFFICE_TERMINAL');
  if (!fake) return { ...real, env: {} };
  return { file: execPath, args: [fake, JSON.stringify(real)], cwd: projectDir, env: { ELECTRON_RUN_AS_NODE: '1' } };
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

/** Whether two paths name one folder: resolved, and on Windows without regard to case or the slash direction. */
export function sameFolder(a: string, b: string | undefined, platform: NodeJS.Platform): boolean {
  if (b === undefined) return false;
  if (platform !== 'win32') return posix.resolve(a) === posix.resolve(b);
  return win32.resolve(a).toLowerCase() === win32.resolve(b).toLowerCase();
}

/**
 * The arguments that restart the app on `dir` (a click on the project name): what it started with (the app folder in
 * development), less every `--project <value>`, `--launch` and `--updated`, then `--launch --project <dir>`, so the old
 * folder never wins and Claude Code opens in the new one.
 */
export function relaunchArgs(argv: readonly string[], dir: string): string[] {
  const kept = argv.filter((arg, i) => arg !== '--project' && argv[i - 1] !== '--project' && arg !== '--launch' && arg !== '--updated');
  return [...kept, '--launch', '--project', dir];
}

/** The folder the last launch used, if `launcher.json` holds a usable one. A missing, corrupt or odd file means none. */
export function loadLastProject(file: string): string | undefined {
  try {
    const config: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const last = (config as { lastProject?: unknown } | null)?.lastProject;
    return typeof last === 'string' && isAbsolute(last) ? last : undefined;
  } catch {
    return undefined;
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

export const saveLastProject = (file: string, projectDir: string): void => writeTextAtomic(file, `${JSON.stringify({ lastProject: projectDir }, null, 2)}
`);
