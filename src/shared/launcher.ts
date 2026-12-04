import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, win32 } from 'node:path';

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

/**
 * Claude Code in `projectDir`: a new Windows Terminal window when `wtPath` is set, else a new console window.
 * The folder reaches wt only as `-d`; without wt it travels only as the spawn's cwd, never on a command line.
 */
export function terminalCommand({ projectDir, wtPath, claudeCommand = 'claude' }: { projectDir: string; wtPath: string | null; claudeCommand?: string }): {
  file: string;
  args: string[];
} {
  const shell = ['powershell.exe', '-NoLogo', '-NoExit', '-Command', claudeCommand];
  // A detached child with ignored stdio gets NUL for its std handles, so PowerShell spawned directly
  // could not take input. `start` opens a fresh console window whose handles are the console's own.
  if (wtPath === null) return { file: 'cmd.exe', args: ['/d', '/c', 'start', 'Claude Code', ...shell] };
  return { file: wtPath, args: ['-w', 'new', '-d', projectDir, '--title', 'Claude Code', ...shell].map(wtArg) };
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

/**
 * What `--launch` starts for `projectDir`. Tests set three seams, honored only in isolated mode:
 * `PIXEL_OFFICE_TERMINAL` (a Node script that receives the real plan as JSON instead of running it),
 * `PIXEL_OFFICE_CLAUDE_CMD` (runs in place of `claude`) and `PIXEL_OFFICE_NO_WT=1` (acts as if wt were missing).
 */
export function launchPlan({ projectDir, env, execPath, exists }: {
  projectDir: string;
  env: Record<string, string | undefined>;
  /** Runs the fake terminal: Electron itself, in Node mode. */
  execPath: string;
  exists: (path: string) => boolean;
}): SpawnPlan {
  const isolated = Boolean(env.PIXEL_OFFICE_DATA_DIR);
  const claudeCommand = (isolated && env.PIXEL_OFFICE_CLAUDE_CMD) || 'claude';
  const wtPath = isolated && env.PIXEL_OFFICE_NO_WT === '1' ? null : findWindowsTerminal(env, exists);
  const real = { ...terminalCommand({ projectDir, wtPath, claudeCommand }), cwd: projectDir };
  const fake = isolated && env.PIXEL_OFFICE_TERMINAL;
  if (!fake) return { ...real, env: {} };
  return { file: execPath, args: [fake, JSON.stringify(real)], cwd: projectDir, env: { ELECTRON_RUN_AS_NODE: '1' } };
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

/** Writes `launcher.json` whole or not at all, so a crash mid-write never leaves a torn file. */
export function saveLastProject(file: string, projectDir: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ lastProject: projectDir }, null, 2)}\n`);
  try {
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
