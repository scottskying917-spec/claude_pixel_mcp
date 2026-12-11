import { join } from 'node:path';
import { CODEX_SHIM_NAME } from './hook-snippet.ts';
import type { CustomSoundMime } from './types.ts';
import { RULES_FILE_NAME } from './workflow.ts';

/** `package.json`'s `name`, which Electron uses for the `userData` folder (there is no `productName`). */
export const APP_NAME = 'claude-pixel-office';

/** The installed app's Windows AppUserModelID (M3 D6), equal to electron-builder.yml's appId; `electron .` uses `appUserModelId(false)`. */
export const APP_USER_MODEL_ID = 'com.claude-pixel-office.app';

/**
 * The id a run sets: the installed app's, or a separate one for `electron .`. The first toast a run shows makes
 * Electron add a Start Menu shortcut tying the id to its own exe, and Windows sends a toast click to the shortcut
 * that carries the id. A development run under the installed app's id once left an `Electron` shortcut that sent
 * every click on the installed office's toasts to node_modules' bare electron.exe (12/9).
 */
export const appUserModelId = (packaged: boolean): string => (packaged ? APP_USER_MODEL_ID : `${APP_USER_MODEL_ID}.dev`);

/**
 * Electron's default `app.getPath('userData')`, for code that runs outside Electron (the hook script):
 * the platform's app-data folder plus `APP_NAME`.
 */
export function defaultUserDataDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, homeDir: string): string {
  const appData =
    platform === 'win32'
      ? env.APPDATA || join(homeDir, 'AppData', 'Roaming')
      : platform === 'darwin'
        ? join(homeDir, 'Library', 'Application Support')
        : env.XDG_CONFIG_HOME || join(homeDir, '.config');
  return join(appData, APP_NAME);
}

export const DATA_SOURCE_IDS = ['statusline', 'agyUsage', 'events', 'state', 'cabinet'] as const;
export type DataSourceId = (typeof DATA_SOURCE_IDS)[number];

/** Custom Tier 1 notification sound filenames and MIME types, checked in this order (first found wins). */
export const CUSTOM_SOUND_FILES: readonly { name: string; mime: CustomSoundMime }[] = [
  { name: 'find-me-sound.wav', mime: 'audio/wav' },
  { name: 'find-me-sound.mp3', mime: 'audio/mpeg' },
  { name: 'find-me-sound.ogg', mime: 'audio/ogg' },
];
export const CUSTOM_SOUND_NAMES: readonly string[] = CUSTOM_SOUND_FILES.map((f) => f.name);

/** The drift log's file name (src/shared/drift.ts). */
export const DRIFT_LOG_NAME = 'drift.jsonl';

/** `isolated` reads every source from one data dir (tests, verify runs); `default` reads the user's real files. */
export type DataMode = 'isolated' | 'default';

export interface DataPathsInput {
  /** Absolute `PIXEL_OFFICE_DATA_DIR`, when set. */
  dataDir?: string;
  homeDir: string;
  /** Electron's `userData` before any override. */
  userDataDir: string;
  /** Absolute project dir from `PIXEL_OFFICE_PROJECT` or `--project`. */
  projectDir?: string;
  /** Absolute `CODEX_HOME`, when set: where Codex keeps its hooks.json. Default mode only. */
  codexHome?: string;
}

export interface DataPaths {
  mode: DataMode;
  dataDir: string | null;
  /** `state` is null in default mode without a project. `cabinet` is a directory. */
  sources: Readonly<Record<DataSourceId, string | null>>;
  /** `agy models` output: the fixture in isolated mode, else the app's cache of the last good run. Not a doctor source. */
  agyModels: string;
  /**
   * agy CLI's own data (12/8 v2): `conversation_summaries.db` and `conversations/<id>.db`, read only, for the switch menu's
   * conversation step. The data dir's `agy` folder in isolated mode. Not a doctor source.
   */
  agyDataDir: string;
  /** Claude Code's conversation records (`<key>/<id>.jsonl`), read only, for the same step. The data dir's `claude-projects` in isolated mode. Not a doctor source. */
  claudeProjectsDir: string;
  /**
   * Codex's session logs (12/9 第 4 點 L7), read only for its quota: `~/.codex/sessions`, the data dir's `codex-sessions`
   * in isolated mode. Not a doctor source.
   */
  codexSessionsDir: string;
  /** The AI 找我 log (M3 D4), next to the app's other files. Not a doctor source. */
  findMeLog: string;
  /**
   * What a CLI sent that the hook or the status line could not read (12/11, src/shared/drift.ts), next to the app's
   * other files. The doctor reads it, and the file it is set aside as, apart from the sources.
   */
  driftLog: string;
  /** Folder where optional custom sound (`find-me-sound.wav|mp3|ogg`) lives: dataDir in isolated mode, userData in default. */
  customSoundDir: string;
  /** The workflow board's settings (M8), next to the app's other files. Not a doctor source. */
  workflowFile: string;
  /**
   * The rules file the board writes for Claude Code (M8 D1): Claude Code's own rules folder in default mode, the data
   * dir's `claude-rules` in isolated mode, so a test never writes the real `~/.claude`. Not a doctor source.
   */
  workflowRules: string;
  /**
   * One-click setup (12/9 第 1 點): the home whose settings it changes, the user's own in default mode and the data
   * dir's `home` in isolated mode, so a test never touches the real `~/.claude` or `~/.gemini`. Not doctor sources.
   */
  setupHome: string;
  /** Claude Code's user settings: `<setupHome>/.claude/settings.json`. */
  claudeSettings: string;
  /** agy's hooks: `<setupHome>/.gemini/config/hooks.json`. */
  agyHooks: string;
  /**
   * Codex's user hooks (12/10 第 6 點): `<CODEX_HOME>/hooks.json` when it is set, else `<setupHome>/.codex/hooks.json`.
   * Isolated mode never reads `CODEX_HOME`.
   */
  codexHooks: string;
  /** The `.cmd` file Codex's hook command runs, next to the app's other files. */
  codexShim: string;
  /** The state the setup window last closed on, next to the app's other files. */
  setupFile: string;
  /** The office's own settings (12/10 第 7 點): whether the tutorial has been seen. Next to the app's other files. */
  settingsFile: string;
}

/** The setup files under `home`, and Codex's under `codexHome` when given. */
const setupPaths = (home: string, appDir: string, codexHome?: string) => ({
  setupHome: home,
  claudeSettings: join(home, '.claude', 'settings.json'),
  agyHooks: join(home, '.gemini', 'config', 'hooks.json'),
  codexHooks: join(codexHome ?? join(home, '.codex'), 'hooks.json'),
  codexShim: join(appDir, CODEX_SHIM_NAME),
  setupFile: join(appDir, 'setup.json'),
  settingsFile: join(appDir, 'settings.json'),
});

/** Where each source lives. Pure: no fs access. Isolated mode never points outside `dataDir`. */
export function resolveDataPaths({ dataDir, homeDir, userDataDir, projectDir, codexHome }: DataPathsInput): DataPaths {
  if (dataDir) {
    return {
      mode: 'isolated',
      dataDir,
      sources: {
        statusline: join(dataDir, 'statusline-state.json'),
        agyUsage: join(dataDir, 'agy-usage.json'),
        events: join(dataDir, 'events.jsonl'),
        state: join(dataDir, 'STATE.md'),
        cabinet: join(dataDir, 'cabinet'),
      },
      agyModels: join(dataDir, 'agy-models.txt'),
      agyDataDir: join(dataDir, 'agy'),
      claudeProjectsDir: join(dataDir, 'claude-projects'),
      codexSessionsDir: join(dataDir, 'codex-sessions'),
      findMeLog: join(dataDir, 'find-me.jsonl'),
      driftLog: join(dataDir, DRIFT_LOG_NAME),
      customSoundDir: dataDir,
      workflowFile: join(dataDir, 'workflow.json'),
      workflowRules: join(dataDir, 'claude-rules', RULES_FILE_NAME),
      ...setupPaths(join(dataDir, 'home'), dataDir),
    };
  }
  return {
    mode: 'default',
    dataDir: null,
    sources: {
      statusline: join(homeDir, '.claude', 'statusline-state.json'),
      agyUsage: join(userDataDir, 'agy-usage.json'),
      events: join(userDataDir, 'events.jsonl'),
      state: projectDir ? join(projectDir, '.ai', 'STATE.md') : null,
      cabinet: join(homeDir, '.claude'),
    },
    agyModels: join(userDataDir, 'agy-models.txt'),
    agyDataDir: join(homeDir, '.gemini', 'antigravity-cli'),
    claudeProjectsDir: join(homeDir, '.claude', 'projects'),
    codexSessionsDir: join(homeDir, '.codex', 'sessions'),
    findMeLog: join(userDataDir, 'find-me.jsonl'),
    driftLog: join(userDataDir, DRIFT_LOG_NAME),
    customSoundDir: userDataDir,
    workflowFile: join(userDataDir, 'workflow.json'),
    workflowRules: join(homeDir, '.claude', 'rules', RULES_FILE_NAME),
    ...setupPaths(homeDir, userDataDir, codexHome),
  };
}

/** Shows `~` for the home dir, so output never carries the account name. */
export function displayPath(path: string, homeDir: string): string {
  const home = homeDir.replace(/[\\/]+$/, '');
  const caseless = /^[a-z]:/i.test(home);
  const head = path.slice(0, home.length);
  const fold = (s: string) => s.replaceAll('\\', '/').toLowerCase();
  const same = caseless ? fold(head) === fold(home) : head === home;
  const rest = path.slice(home.length);
  return same && (rest === '' || /^[\\/]/.test(rest)) ? `~${rest}` : path;
}

/** The inverse of `displayPath` for a leading `~`, as `events.jsonl` stores paths. Anything else is returned as is. */
export function expandHome(path: string, homeDir: string): string {
  return /^~(?=$|[\\/])/.test(path) ? join(homeDir, path.slice(1)) : path;
}
