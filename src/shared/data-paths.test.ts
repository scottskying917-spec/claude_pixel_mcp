import { readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_NAME, APP_USER_MODEL_ID, DATA_SOURCE_IDS, appUserModelId, defaultUserDataDir, displayPath, expandHome, resolveDataPaths } from './data-paths.ts';

const home = join(sep, 'home', 'someone');
const userData = join(home, 'app-data', 'pixel-office');
const project = join(sep, 'work', 'demo-project');
const dataDir = join(sep, 'tmp', 'pixel-office-demo');

describe('resolveDataPaths', () => {
  it('isolated: every source sits inside the data dir, whatever the other inputs say', () => {
    const paths = resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData, projectDir: project });
    expect(paths.mode).toBe('isolated');
    expect(paths.dataDir).toBe(dataDir);
    expect(paths.sources).toEqual({
      statusline: join(dataDir, 'statusline-state.json'),
      agyUsage: join(dataDir, 'agy-usage.json'),
      events: join(dataDir, 'events.jsonl'),
      state: join(dataDir, 'STATE.md'),
      cabinet: join(dataDir, 'cabinet'),
    });
    for (const id of DATA_SOURCE_IDS) expect(paths.sources[id]!.startsWith(dataDir + sep), id).toBe(true);
  });

  it('default: Claude files under home, app files under userData, STATE.md under the project', () => {
    const paths = resolveDataPaths({ homeDir: home, userDataDir: userData, projectDir: project });
    expect(paths.mode).toBe('default');
    expect(paths.dataDir).toBeNull();
    expect(paths.sources).toEqual({
      statusline: join(home, '.claude', 'statusline-state.json'),
      agyUsage: join(userData, 'agy-usage.json'),
      events: join(userData, 'events.jsonl'),
      state: join(project, '.ai', 'STATE.md'),
      cabinet: join(home, '.claude'),
    });
  });

  it('default without a project has no STATE.md', () => {
    expect(resolveDataPaths({ homeDir: home, userDataDir: userData }).sources.state).toBeNull();
  });

  it('an empty data dir counts as unset', () => {
    expect(resolveDataPaths({ dataDir: '', homeDir: home, userDataDir: userData }).mode).toBe('default');
  });
});

describe('defaultUserDataDir', () => {
  it('APP_NAME is the folder Electron picks: package.json name, with no productName to override it', () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8'));
    expect(pkg.name).toBe(APP_NAME);
    expect(pkg.productName).toBeUndefined();
  });

  it('Windows: APPDATA, else the roaming folder under home', () => {
    expect(defaultUserDataDir('win32', { APPDATA: join(home, 'Roam') }, home)).toBe(join(home, 'Roam', APP_NAME));
    expect(defaultUserDataDir('win32', {}, home)).toBe(join(home, 'AppData', 'Roaming', APP_NAME));
  });

  it('macOS: Application Support; Linux: XDG_CONFIG_HOME, else ~/.config', () => {
    expect(defaultUserDataDir('darwin', { XDG_CONFIG_HOME: join(home, 'x') }, home)).toBe(join(home, 'Library', 'Application Support', APP_NAME));
    expect(defaultUserDataDir('linux', { XDG_CONFIG_HOME: join(home, 'x') }, home)).toBe(join(home, 'x', APP_NAME));
    expect(defaultUserDataDir('linux', {}, home)).toBe(join(home, '.config', APP_NAME));
  });
});

describe('appUserModelId', () => {
  it("is the installer's appId only for the installed app; `electron .` never claims it", () => {
    const appId = /^appId:\s*(\S+)\s*$/m.exec(readFileSync(resolve('electron-builder.yml'), 'utf8'))?.[1];
    expect(appUserModelId(true)).toBe(APP_USER_MODEL_ID);
    expect(appId).toBe(APP_USER_MODEL_ID);
    expect(appUserModelId(false)).not.toBe(APP_USER_MODEL_ID);
    expect(appUserModelId(false)).toBe(`${APP_USER_MODEL_ID}.dev`);
  });
});

describe('displayPath', () => {
  it('replaces the home dir with ~', () => {
    expect(displayPath(join(home, '.claude', 'x.json'), home)).toBe(`~${sep}.claude${sep}x.json`);
    expect(displayPath(home, home)).toBe('~');
  });

  it('matches Windows drive paths without regard to case', () => {
    expect(displayPath('c:\\Users\\Someone\\AppData\\x', 'C:\\Users\\someone')).toBe('~\\AppData\\x');
  });

  it('leaves other paths and look-alike prefixes alone', () => {
    expect(displayPath(join(sep, 'work', 'x'), home)).toBe(join(sep, 'work', 'x'));
    expect(displayPath(`${home}-other${sep}x`, home)).toBe(`${home}-other${sep}x`);
  });

  it('matches Windows paths written with the other separator', () => {
    expect(displayPath('c:/users/someone/AppData/x', 'C:\\Users\\Someone')).toBe('~/AppData/x');
  });
});

describe('expandHome', () => {
  const home = join(sep, 'home', 'demo');
  it('turns a leading ~ back into the home dir, with either separator', () => {
    expect(expandHome('~/tasks/a.output', home)).toBe(join(home, 'tasks', 'a.output'));
    expect(expandHome('~\\tasks\\a.output', home)).toBe(join(home, 'tasks', 'a.output'));
    expect(expandHome('~', home)).toBe(home);
  });

  it('leaves other paths alone, including a name that starts with ~', () => {
    expect(expandHome(join(sep, 'tmp', 'a.output'), home)).toBe(join(sep, 'tmp', 'a.output'));
    expect(expandHome('~other/a', home)).toBe('~other/a');
  });

  it('undoes displayPath', () => {
    const file = join(home, 'AppData', 'x.output');
    expect(expandHome(displayPath(file, home), home)).toBe(file);
  });
});

describe('conversation folders (12/8 v2)', () => {
  it('isolated: folders inside the data dir; default: agy CLI and Claude Code own folders in the home dir', () => {
    const isolated = resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData });
    expect(isolated.agyDataDir).toBe(join(dataDir, 'agy'));
    expect(isolated.claudeProjectsDir).toBe(join(dataDir, 'claude-projects'));
    const real = resolveDataPaths({ homeDir: home, userDataDir: userData, projectDir: project });
    expect(real.agyDataDir).toBe(join(home, '.gemini', 'antigravity-cli'));
    expect(real.claudeProjectsDir).toBe(join(home, '.claude', 'projects'));
  });

  it('are not doctor sources', () => {
    const sources = Object.values(resolveDataPaths({ homeDir: home, userDataDir: userData, projectDir: project }).sources);
    expect(sources).not.toContain(join(home, '.gemini', 'antigravity-cli'));
    expect(sources).not.toContain(join(home, '.claude', 'projects'));
  });
});

describe('agyModels', () => {
  it('isolated: the fixture in the data dir; default: the cache in userData', () => {
    expect(resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData }).agyModels).toBe(join(dataDir, 'agy-models.txt'));
    expect(resolveDataPaths({ homeDir: home, userDataDir: userData, projectDir: project }).agyModels).toBe(join(userData, 'agy-models.txt'));
  });

  it('is not a doctor source: the doctor still lists five (e2e/m1-u2 asserts it)', () => {
    expect(DATA_SOURCE_IDS).toEqual(['statusline', 'agyUsage', 'events', 'state', 'cabinet']);
  });
});

describe('driftLog (12/11)', () => {
  it('isolated: drift.jsonl in the data dir; default: in userData beside events.jsonl; never a doctor source', () => {
    expect(resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData, projectDir: project }).driftLog).toBe(join(dataDir, 'drift.jsonl'));
    const paths = resolveDataPaths({ homeDir: home, userDataDir: userData, projectDir: project });
    expect(paths.driftLog).toBe(join(userData, 'drift.jsonl'));
    expect(dirname(paths.driftLog)).toBe(dirname(paths.sources.events!));
    expect(DATA_SOURCE_IDS).not.toContain('driftLog');
  });
});

describe('findMeLog', () => {
  it('isolated: find-me.jsonl in the data dir; default: in userData; never a doctor source', () => {
    expect(resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData, projectDir: project }).findMeLog).toBe(join(dataDir, 'find-me.jsonl'));
    expect(resolveDataPaths({ homeDir: home, userDataDir: userData, projectDir: project }).findMeLog).toBe(join(userData, 'find-me.jsonl'));
    expect(DATA_SOURCE_IDS).not.toContain('findMeLog');
  });
});

describe('customSoundDir', () => {
  it('isolated: data dir; default: userData; never a doctor source', () => {
    expect(resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData, projectDir: project }).customSoundDir).toBe(dataDir);
    expect(resolveDataPaths({ homeDir: home, userDataDir: userData, projectDir: project }).customSoundDir).toBe(userData);
    expect(DATA_SOURCE_IDS).not.toContain('customSoundDir');
  });
});

describe('workflow board files (M8)', () => {
  it('isolated: workflow.json and the rules file stay inside the data dir, never the real ~/.claude', () => {
    const paths = resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData, projectDir: project });
    expect(paths.workflowFile).toBe(join(dataDir, 'workflow.json'));
    expect(paths.workflowRules).toBe(join(dataDir, 'claude-rules', 'pixel-office-workflow.md'));
    for (const file of [paths.workflowFile, paths.workflowRules]) {
      expect(file.startsWith(dataDir + sep)).toBe(true);
      expect(file.startsWith(home + sep)).toBe(false);
    }
  });

  it('default: workflow.json in userData, the rules file in Claude Code’s own rules folder; never a doctor source', () => {
    const paths = resolveDataPaths({ homeDir: home, userDataDir: userData, projectDir: project });
    expect(paths.workflowFile).toBe(join(userData, 'workflow.json'));
    expect(paths.workflowRules).toBe(join(home, '.claude', 'rules', 'pixel-office-workflow.md'));
    expect(DATA_SOURCE_IDS).not.toContain('workflowRules');
  });
});

describe('the office settings (12/10 第 7 點)', () => {
  it('isolated: settings.json in the data dir; default: in userData', () => {
    expect(resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData, projectDir: project }).settingsFile).toBe(join(dataDir, 'settings.json'));
    expect(resolveDataPaths({ homeDir: home, userDataDir: userData, projectDir: project }).settingsFile).toBe(join(userData, 'settings.json'));
  });
});

describe('one-click setup files (12/9 第 1 點)', () => {
  it("isolated: the settings it changes live under the data dir's home, never the real ~/.claude or ~/.gemini", () => {
    const paths = resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData, projectDir: project });
    expect(paths.setupHome).toBe(join(dataDir, 'home'));
    expect(paths.claudeSettings).toBe(join(dataDir, 'home', '.claude', 'settings.json'));
    expect(paths.agyHooks).toBe(join(dataDir, 'home', '.gemini', 'config', 'hooks.json'));
    expect(paths.setupFile).toBe(join(dataDir, 'setup.json'));
    expect(paths.codexHooks).toBe(join(dataDir, 'home', '.codex', 'hooks.json'));
    expect(paths.codexShim).toBe(join(dataDir, 'pixel-office-codex-hook.cmd'));
    // CODEX_HOME may point at the real Codex folder: an isolated run never reads it.
    expect(resolveDataPaths({ dataDir, homeDir: home, userDataDir: userData, codexHome: join(home, 'codex-elsewhere') }).codexHooks).toBe(paths.codexHooks);
    for (const file of [paths.claudeSettings, paths.agyHooks, paths.codexHooks, paths.codexShim, paths.setupFile]) {
      expect(file.startsWith(dataDir + sep)).toBe(true);
      expect(file.startsWith(home + sep)).toBe(false);
    }
  });

  it("default: the user's own settings, and setup.json in userData", () => {
    const paths = resolveDataPaths({ homeDir: home, userDataDir: userData });
    expect(paths).toMatchObject({ setupHome: home, claudeSettings: join(home, '.claude', 'settings.json'), agyHooks: join(home, '.gemini', 'config', 'hooks.json'), setupFile: join(userData, 'setup.json') });
  });

  it("default: Codex's hooks.json under CODEX_HOME when it is set, else ~/.codex; the shim in userData (12/10 第 6 點)", () => {
    expect(resolveDataPaths({ homeDir: home, userDataDir: userData })).toMatchObject({ codexHooks: join(home, '.codex', 'hooks.json'), codexShim: join(userData, 'pixel-office-codex-hook.cmd') });
    expect(resolveDataPaths({ homeDir: home, userDataDir: userData, codexHome: join(home, 'codex-elsewhere') }).codexHooks).toBe(join(home, 'codex-elsewhere', 'hooks.json'));
  });
});
