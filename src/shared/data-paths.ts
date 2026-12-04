import { join } from 'node:path';

export const DATA_SOURCE_IDS = ['statusline', 'agyUsage', 'events', 'state', 'cabinet'] as const;
export type DataSourceId = (typeof DATA_SOURCE_IDS)[number];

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
}

export interface DataPaths {
  mode: DataMode;
  dataDir: string | null;
  /** `state` is null in default mode without a project. `cabinet` is a directory. */
  sources: Readonly<Record<DataSourceId, string | null>>;
}

/** Where each source lives. Pure: no fs access. Isolated mode never points outside `dataDir`. */
export function resolveDataPaths({ dataDir, homeDir, userDataDir, projectDir }: DataPathsInput): DataPaths {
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

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replaces the home dir anywhere in free text (error messages, summaries) with `~`.
 * On Windows it ignores case and accepts either separator. It never cuts a longer name
 * (home `C:\Users\me` leaves `C:\Users\meg` alone).
 */
export function redactHome(text: string, homeDir: string): string {
  const home = homeDir.replace(/[\\/]+$/, '');
  if (home === '') return text;
  const pattern = home.split(/[\\/]+/).map(escapeRegExp).join('[\\\\/]+');
  const flags = /^[a-z]:/i.test(home) ? 'gi' : 'g';
  return text.replace(new RegExp(`${pattern}(?![\\w.-])`, flags), '~');
}
