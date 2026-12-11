import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDataPaths } from './data-paths.ts';
import { checkDataDir, formatDoctor, runDoctor, type FsReader } from './doctor.ts';
import { driftLine, type DriftFinding } from './drift.ts';

const FIXTURES = resolve(import.meta.dirname, '..', '..', 'fixtures', 'demo-data');
const HOME = join(sep, 'home', 'someone');
const DATA_DIR = join(HOME, 'tmp', 'pixel-demo');
const MTIME = Date.parse('2026-12-04T01:00:00Z');
const NOW = new Date('2026-12-11T06:00:00Z');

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
const byId = (files: Record<string, string>) => Object.fromEntries(runDoctor('1.2.3', isolated, memoryReader(files), NOW).sources.map((s) => [s.id, s]));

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
    const text = formatDoctor(runDoctor('1.2.3', isolated, memoryReader(files), NOW), HOME);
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
    const text = formatDoctor(runDoctor('1.2.3', paths, memoryReader({}), NOW), HOME);
    expect(text).toContain('data dir: (none; default paths)');
    expect(text).toMatch(/\[warn\] state\n {2}path: -\n.*\n {2}summary: not configured/);
  });

  it('reports 自訂音效 沒有 or 有 without printing any custom sound path', () => {
    const absent = formatDoctor(runDoctor('1.2.3', isolated, memoryReader(fixtureFiles()), NOW), HOME);
    expect(absent).toContain('自訂音效: 沒有');
    expect(absent).not.toContain('find-me-sound');
    expect(absent.trim().split('\n').at(-1)).toBe('all sources ok');

    const withCustom = formatDoctor(runDoctor('1.2.3', isolated, memoryReader({ ...fixtureFiles(), [join(DATA_DIR, 'find-me-sound.mp3')]: 'mp3' }), NOW), HOME);
    expect(withCustom).toContain('自訂音效: 有');
    expect(withCustom).not.toContain('find-me-sound');
    expect(withCustom.trim().split('\n').at(-1)).toBe('all sources ok');
  });
});

describe('cli-format: what the hook and the status line could not read (12/11)', () => {
  const missing: DriftFinding = { source: 'claude', kind: 'missing-field', event: 'PreToolUse', field: 'session_id', keys: ['cwd', 'hook_event_name', 'sessionId'], version: null };
  const timeout: DriftFinding = { source: 'codex', kind: 'stdin-timeout', event: null, field: null, keys: [], version: null };
  const at = (iso: string, finding: DriftFinding) => driftLine(finding, new Date(iso));
  const report = (files: Record<string, string>) => runDoctor('1.2.3', isolated, memoryReader({ ...fixtureFiles(), ...files }), NOW);

  it('with no drift file, says every input was read whole, and stays all ok', () => {
    const r = report({});
    expect(r.drift).toEqual({ path: join(DATA_DIR, 'drift.jsonl'), groups: [] });
    const text = formatDoctor(r, HOME);
    expect(text).toContain(`[ok] cli-format\n  path: ~${sep}tmp${sep}pixel-demo${sep}drift.jsonl\n  summary: every hook and status line input of the last 7 days was read whole\n\nall sources ok`);
  });

  it('reads the file and the one it was set aside as, groups what repeats, and counts as one warning', () => {
    const r = report({
      [join(DATA_DIR, 'drift.old.jsonl')]: at('2026-12-09T01:00:00Z', missing) + at('2026-12-01T01:00:00Z', timeout),
      [join(DATA_DIR, 'drift.jsonl')]: at('2026-12-11T05:00:00Z', missing) + '{"v":1,"ts":"torn' + '\n' + at('2026-12-11T05:30:00Z', timeout),
    });
    expect(r.drift.groups.map((g) => [g.source, g.kind, g.count, g.first, g.last])).toEqual([
      ['codex', 'stdin-timeout', 1, '2026-12-11T05:30:00.000Z', '2026-12-11T05:30:00.000Z'],
      ['claude', 'missing-field', 2, '2026-12-09T01:00:00.000Z', '2026-12-11T05:00:00.000Z'],
    ]);
    const text = formatDoctor(r, HOME);
    expect(text).toContain(
      [
        '[warn] cli-format',
        `  path: ~${sep}tmp${sep}pixel-demo${sep}drift.jsonl`,
        '  summary: input the office could not read whole in the last 7 days; a repeat within the hour is noted once',
        '  Codex hook: input that never finished arriving, and was given up (noted once, 2026-12-11T05:30:00.000Z)',
        '  Claude Code hook: PreToolUse without session_id (noted 2 times, 2026-12-09T01:00:00.000Z to 2026-12-11T05:00:00.000Z; fields: cwd, hook_event_name, sessionId)',
        '',
        '1 warning(s)',
      ].join('\n'),
    );
    expect(text).not.toContain(HOME);
  });

  it('adds to the sources\' warnings, and forgets what is more than 7 days old', () => {
    const files = { [join(DATA_DIR, 'statusline-state.json')]: 'garbage\n', [join(DATA_DIR, 'drift.jsonl')]: at('2026-12-11T05:00:00Z', missing) };
    expect(formatDoctor(report(files), HOME).trim().split('\n').at(-1)).toBe('2 warning(s)');
    const old = report({ [join(DATA_DIR, 'drift.jsonl')]: at('2026-12-04T05:59:59Z', missing) });
    expect(old.drift.groups).toEqual([]);
    expect(formatDoctor(old, HOME).trim().split('\n').at(-1)).toBe('all sources ok');
  });

  it('a drift path that is a folder, or a file that cannot be read, holds nothing', () => {
    expect(report({ [join(DATA_DIR, 'drift.jsonl', 'x')]: 'inside a folder' }).drift.groups).toEqual([]);
    const reader = memoryReader({ ...fixtureFiles(), [join(DATA_DIR, 'drift.jsonl')]: at('2026-12-11T05:00:00Z', missing) });
    const locked: FsReader = { ...reader, readText: (path) => (path.endsWith('drift.jsonl') ? (() => { throw new Error('EBUSY'); })() : reader.readText(path)) };
    expect(runDoctor('1.2.3', isolated, locked, NOW).drift.groups).toEqual([]);
  });

  it('in default mode the file is in the app\'s folder', () => {
    const paths = resolveDataPaths({ homeDir: HOME, userDataDir: join(HOME, 'user-data') });
    expect(runDoctor('1.2.3', paths, memoryReader({ [join(HOME, 'user-data', 'drift.jsonl')]: at('2026-12-11T05:00:00Z', timeout) }), NOW).drift).toMatchObject({ path: join(HOME, 'user-data', 'drift.jsonl'), groups: [{ source: 'codex', count: 1 }] });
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
