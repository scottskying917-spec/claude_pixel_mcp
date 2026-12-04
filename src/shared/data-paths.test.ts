import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATA_SOURCE_IDS, displayPath, expandHome, resolveDataPaths } from './data-paths.ts';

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
