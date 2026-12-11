/** What a start of the app does (M6 D3). */
export type StartMode = 'hook' | 'unsetup' | 'doctor' | 'dump-state' | 'launch' | 'office';

/** Flags that take the next argument as their value; that value is never read as a mode. */
const VALUE_FLAGS = new Set(['--project', '--out']);

/**
 * From the command line: `--hook` (an installed app's Claude Code, agy or Codex hook, which the entry, src/main/boot.ts,
 * runs without loading the app), `--unsetup` (the uninstaller takes the office out
 * of Claude Code's and agy's settings, 12/9 第 1 點), `--doctor`, `--dump-state`, then
 * `--launch`. A packaged app with none of them launches, so a double-click picks a project and opens Claude Code
 * with the office; in development `electron .` opens the office only. `--project --hook` is then a usage error
 * (index.ts's `flagValue`), never a hook waiting on stdin.
 */
export function startMode(argv: readonly string[], packaged: boolean): StartMode {
  const flags = new Set(argv.filter((arg, i) => !VALUE_FLAGS.has(argv[i - 1])));
  if (flags.has('--hook')) return 'hook';
  if (flags.has('--unsetup')) return 'unsetup';
  if (flags.has('--doctor')) return 'doctor';
  if (flags.has('--dump-state')) return 'dump-state';
  return flags.has('--launch') || packaged ? 'launch' : 'office';
}
