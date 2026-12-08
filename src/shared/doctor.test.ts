import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDataPaths } from './data-paths.ts';
import { checkDataDir, formatDoctor, runDoctor, type FsReader } from './doctor.ts';

const FIXTURES = resolve(import.meta.dirname, '..', '..', 'fixtures', 'demo-data');
const HOME = join(sep, 'home', 'someone');
const DATA_DIR = join(HOME, 'tmp', 'pixel-demo');
const MTIME = Date.parse('2026-12-04T01:00:00Z');

/** An in-memory tree: file path -> text. Directories are implied by the files under them. */
function memoryReader(files: Record<string, string>): FsReader {
  const isDir = (path: string) => Object.keys(files).some((f) => f.startsWith(path + sep));
  return {
    stat: (path) => (path in files ? { isDirectory: false, mtimeMs: MTIME } : isDir(path) ? { isDirectory: true, mtimeMs: MTIME } : null),
    readText: (path) => {
      if (!(path in files)) throw new Error(`ENOENT ${path}`);
      return files[path];
    },
    readDir: (path) => {
      if (path in files) throw new Error(`ENOTDIR ${path}`);
      return [...new Set(Object.keys(files).filter((f) => f.startsWith(path + sep)).map((f) => f.slice(path.length + 1).split(sep)[0]))];
    },
  };
}

/** The shipped fixtures, mounted at DATA_DIR. */
function fixtureFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else files[join(DATA_DIR, relative(FIXTURES, full))] = readFileSync(full, 'utf8');
    }
  };
  walk(FIXTURES);
  return files;
}

const isolated = resolveDataPaths({ dataDir: DATA_DIR, homeDir: HOME, userDataDir: join(HOME, 'user-data') });
const byId = (files: Record<string, string>) => Object.fromEntries(runDoctor('1.2.3', isolated, memoryReader(files)).sources.map((s) => [s.id, s]));

describe('runDoctor on the demo fixtures', () => {
  it('finds all five sources readable and parsed, with what each says', () => {
    const s = byId(fixtureFiles());
    for (const source of Object.values(s)) expect(source, source.id).toMatchObject({ exists: true, readable: true, parses: true, modified: '2026-12-04T01:00:00.000Z' });
    expect(s.statusline.summary).toContain('5h 40% used');
    expect(s.agyUsage.summary).toContain('Neon/Hydrogen 8% remaining');
    expect(s.events.summary).toMatch(/^5 lines, 0 unparsable/);
    expect(s.state.summary).toContain('grok exhausted until 2026-12-04T10:10:00+08:00');
    expect(s.cabinet.summary).toBe('CLAUDE.md present, 2 skills (demo-review, demo-search)');
  });

  it('a corrupt JSON file is a parse warning on that source only', () => {
    const files = { ...fixtureFiles(), [join(DATA_DIR, 'agy-usage.json')]: '{"status": "SUCC' };
    const s = byId(files);
    expect(s.agyUsage).toMatchObject({ exists: true, readable: true, parses: false });
    expect(s.agyUsage.summary).toMatch(/not JSON/);
    expect(Object.values(s).filter((x) => !x.parses).map((x) => x.id)).toEqual(['agyUsage']);
  });

  it('a Neon group whose only window agy marks disabled parses, and says it has no active window', () => {
    const group = { name: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon', buckets: [{ id: 'g-5h', window: '5h', disabled: true, remaining_fraction: 1 }] };
    const usage = JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [group] } } });
    const s = byId({ ...fixtureFiles(), [join(DATA_DIR, 'agy-usage.json')]: usage });
    expect(s.agyUsage).toMatchObject({ parses: true, summary: 'Neon/Hydrogen group has no active window' });
  });

  it('a missing file is reported, not thrown', () => {
    const files = fixtureFiles();
    delete files[join(DATA_DIR, 'events.jsonl')];
    expect(byId(files).events).toMatchObject({ exists: false, readable: false, parses: false, summary: 'missing' });
  });

  it('counts unparsable event lines and flags the file as not parsing', () => {
    const files = { ...fixtureFiles(), [join(DATA_DIR, 'events.jsonl')]: '{"v":1,"ts":"2026-12-04T01:00:00Z","source":"emit","event":"Activity"}\nnot json\n' };
    expect(byId(files).events).toMatchObject({ readable: true, parses: false, summary: '2 lines, 1 unparsable, last 2026-12-04T01:00:00Z Activity' });
  });

  it('a file named skills in the cabinet is not a skills folder', () => {
    const skillsDir = join(DATA_DIR, 'cabinet', 'skills');
    const files = Object.fromEntries(Object.entries(fixtureFiles()).filter(([f]) => !f.startsWith(skillsDir + sep)));
    files[skillsDir] = 'not a folder';
    expect(byId(files).cabinet).toMatchObject({ readable: true, parses: true, summary: 'CLAUDE.md present, 0 skills' });
  });
});

describe('formatDoctor', () => {
  it('shows ~ for the home dir, never the home dir itself, and flags warnings', () => {
    const files = { ...fixtureFiles(), [join(DATA_DIR, 'statusline-state.json')]: 'garbage\n' };
    const text = formatDoctor(runDoctor('1.2.3', isolated, memoryReader(files)), HOME);
    expect(text).not.toContain(HOME);
    expect(text).toContain(`data dir: ~${sep}tmp${sep}pixel-demo`);
    expect(text).toContain('mode: isolated');
    expect(text).toContain('[warn] statusline');
    // The parse error quotes the file, newline included; the summary still takes one line.
    expect(text).toMatch(/\[warn\] statusline\n(?:.*\n){2} {2}summary: statusline: not JSON .*\n\n\[ok\] agyUsage/);
    expect(text).toContain('[ok] cabinet');
    expect(text).toContain('1 warning(s)');
  });

  it('default mode without a project says STATE.md is not configured', () => {
    const paths = resolveDataPaths({ homeDir: HOME, userDataDir: join(HOME, 'user-data') });
    const text = formatDoctor(runDoctor('1.2.3', paths, memoryReader({})), HOME);
    expect(text).toContain('data dir: (none; default paths)');
    expect(text).toMatch(/\[warn\] state\n {2}path: -\n.*\n {2}summary: not configured/);
  });

  it('reports 自訂音效 沒有 or 有 without printing any custom sound path', () => {
    const absent = formatDoctor(runDoctor('1.2.3', isolated, memoryReader(fixtureFiles())), HOME);
    expect(absent).toContain('自訂音效: 沒有');
    expect(absent).not.toContain('find-me-sound');
    expect(absent.trim().split('\n').at(-1)).toBe('all sources ok');

    const withCustom = formatDoctor(runDoctor('1.2.3', isolated, memoryReader({ ...fixtureFiles(), [join(DATA_DIR, 'find-me-sound.mp3')]: 'mp3' })), HOME);
    expect(withCustom).toContain('自訂音效: 有');
    expect(withCustom).not.toContain('find-me-sound');
    expect(withCustom.trim().split('\n').at(-1)).toBe('all sources ok');
  });
});

describe('checkDataDir', () => {
  const reader = memoryReader({ [join(DATA_DIR, 'a.json')]: '{}' });

  it('is fatal only for a data dir that is set but not a directory', () => {
    expect(checkDataDir(undefined, HOME, reader)).toBeNull();
    expect(checkDataDir(DATA_DIR, HOME, reader)).toBeNull();
    expect(checkDataDir(join(HOME, 'nope'), HOME, reader)).toBe(`PIXEL_OFFICE_DATA_DIR does not exist: ~${sep}nope`);
    expect(checkDataDir(join(DATA_DIR, 'a.json'), HOME, reader)).toMatch(/not a directory/);
  });
});
