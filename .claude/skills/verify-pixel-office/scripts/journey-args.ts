/**
 * Every verify journey, in the order `all.ts` runs them, with what it needs on the driver's command line after
 * `app --journey <name>`: setup options, then the app's args after `--`. One table for the usage text, the journeys'
 * own "needs" errors, and `all.ts` (12/10 優化第 2 點).
 */

/** The `idle` journey's threshold and seed: seed 6 rolls the pantry, doze, the pantry, doze, the pantry in seat order. */
export const IDLE_MS = 1500;
export const IDLE_SEED = 6;

const set = (file: string, value: unknown): string[] => ['--set', `${file}=${JSON.stringify(value)}`];

export const JOURNEY_ARGS = {
  'player-move': [],
  'click-walk': [],
  'quota-red': [],
  'live-activity': [],
  'inspect-card': [],
  /** A bound project whose name needs quoting in a terminal command. */
  'model-switch': ['--mkdir', 'switch project; demo', '--', '--project', '{tmp}/switch project; demo'],
  'find-me': [],
  'file-cabinet': [],
  'desk-monitor': [],
  idle: ['--idle-ms', String(IDLE_MS), '--idle-seed', String(IDLE_SEED)],
  subagents: [],
  /** The first project, a folder the journey makes in the data dir. */
  'multi-project': ['--', '--project', '{tmp}/data/alpha'],
  /** A stand-in for GitHub Releases: a version on offer whose first download fails. */
  'auto-update': set('fake-update.json', { version: '0.2.1', failDownloads: 1 }),
  'workflow-board': [],
  /** An isolated home: Claude Code with the user's own status line, agy installed (12/9 第 1 點), and Codex with the user's own PreToolUse hook (12/10 第 6 點). */
  setup: [
    ...set('home/.claude/settings.json', { model: 'opus', statusLine: { type: 'command', command: 'echo mine' } }),
    ...set('home/.gemini/config/hooks.json', {}),
    ...set('home/.codex/hooks.json', { hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: '"C:/Python/python.exe" -I C:/demo/block.py', timeout: 10 }] }] } }),
  ],
  /** Fake CLIs: Claude Code and Codex installed, Claude Code logged in (12/9 第 4 點), and a bound project. */
  accounts: ['--set', 'bin/claude.cmd=', '--set', 'bin/codex.cmd=', ...set('fake-logins.json', { claude: 'in' }), '--mkdir', 'accounts project', '--', '--project', '{tmp}/accounts project'],
  /** A first start: the demo data has seen the tutorial, and this takes that away. */
  tutorial: set('settings.json', {}),
} as const satisfies Record<string, readonly string[]>;

export type JourneyName = keyof typeof JOURNEY_ARGS;

/** Args as one line to paste into a shell: a word with anything but plain path characters or `{tmp}` and `{evidence}` goes in quotes. */
export const shellLine = (args: readonly string[]): string =>
  args.map((a) => (/^(?:[\w./:=,-]|\{tmp\}|\{evidence\})+$/.test(a) ? a : a.includes("'") ? `"${a.replaceAll('"', '\\"')}"` : `'${a}'`)).join(' ');
