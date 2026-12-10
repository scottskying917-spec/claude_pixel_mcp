import { existsSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cabinetItemId, cabinetSpec, isWithin, parseInstalledPlugins, readFrontmatter } from './cabinet.ts';
import { FormatError } from './formats.ts';

const HOME = join(sep, 'Users', 'demo');
const DATA = join(sep, 'tmp', 'pixel-demo');
const PROJECT = join(HOME, 'projects', 'demo-office');

describe('readFrontmatter', () => {
  const NONE = { name: null, description: null };

  it('reads name and description', () => {
    expect(readFrontmatter('---\nname: demo-lint\ndescription: Lints the demo.\n---\n# Body\n')).toEqual({ name: 'demo-lint', description: 'Lints the demo.' });
  });

  it('reads CRLF endings and a byte order mark', () => {
    expect(readFrontmatter('\uFEFF---\r\nname: demo-lint\r\ndescription: Lints.\r\n---\r\nbody\r\n')).toEqual({ name: 'demo-lint', description: 'Lints.' });
  });

  it('is empty without frontmatter, or when it never closes', () => {
    expect(readFrontmatter('# CLAUDE.md\nname: not frontmatter\n')).toEqual(NONE);
    expect(readFrontmatter('---\nname: demo\ndescription: open\n')).toEqual(NONE);
    expect(readFrontmatter('')).toEqual(NONE);
  });

  it('takes off quotes, and keeps a colon inside a value', () => {
    expect(readFrontmatter(`---\nname: "demo-lint"\ndescription: 'Use when: it''s time'\n---\n`)).toEqual({ name: 'demo-lint', description: "Use when: it's time" });
  });

  it('joins a folded description', () => {
    expect(readFrontmatter('---\nname: demo\ndescription: >\n  Lints the demo\n  every day.\n---\n')).toEqual({ name: 'demo', description: 'Lints the demo every day.' });
  });

  it('keeps reading a block description past a blank line, up to the next top-level key', () => {
    const text = (style: string) => `---\nname: demo\ndescription: ${style}\n\n  First part.\n\n  Second part.\nlicense: MIT\n---\n`;
    expect(readFrontmatter(text('>')).description).toBe('First part. Second part.');
    expect(readFrontmatter(text('|')).description).toBe('First part.\n\nSecond part.');
  });

  it('ignores nested keys and other keys, and reads a missing one as null', () => {
    expect(readFrontmatter('---\nmetadata:\n  name: nested\n  description: nested\nlicense: MIT\nname: top\n---\n')).toEqual({ name: 'top', description: null });
  });

  it('never reads past the frontmatter into the body', () => {
    expect(readFrontmatter('---\nname: demo\n---\ndescription: SECRET_PLUGIN_BODY_MUST_NOT_APPEAR\n')).toEqual({ name: 'demo', description: null });
  });
});

describe('isWithin', () => {
  it.each([
    ['C:\\a', 'C:\\a\\b', true],
    ['C:\\a', 'C:\\a', true],
    ['C:\\a\\', 'C:\\a\\b\\c.md', true],
    ['C:\\A', 'c:/a/B/SKILL.md', true],
    ['C:\\a', 'C:\\ab', false],
    ['C:\\a', 'C:\\ab\\x', false],
    ['C:\\a', 'C:\\a\\..\\b', false],
    ['C:\\a', 'D:\\a\\b', false],
    ['C:\\a\\b', 'C:\\a', false],
  ])('%s holds %s: %s', (root, target, expected) => {
    expect(isWithin(root, target)).toBe(expected);
  });
});

describe('parseInstalledPlugins', () => {
  const ROOT = join(HOME, '.claude', 'plugins');
  const index = (installPath: unknown) => JSON.stringify({ version: 2, plugins: { 'demo-toolkit@demo-market': [{ installPath, scope: 'user', version: '1.0.0' }] } });

  it('resolves a relative installPath from the plugins folder', () => {
    expect(parseInstalledPlugins(index('cache/demo-market/demo-toolkit/1.0.0'), ROOT)).toEqual([
      { plugin: 'demo-toolkit', installPath: join(ROOT, 'cache', 'demo-market', 'demo-toolkit', '1.0.0') },
    ]);
  });

  it('keeps an absolute installPath', () => {
    const abs = join(ROOT, 'cache', 'demo-market', 'demo-toolkit', '1.0.0');
    expect(parseInstalledPlugins(index(abs), ROOT)).toEqual([{ plugin: 'demo-toolkit', installPath: abs }]);
  });

  it('lists every install of every plugin, and skips an install with no path', () => {
    const text = JSON.stringify({
      version: 2,
      plugins: {
        'a@m': [{ installPath: 'cache/m/a/1' }, { installPath: 'cache/m/a/2' }],
        'b@m': [{ scope: 'user' }],
        c: [{ installPath: 'cache/m/c/1' }],
      },
    });
    expect(parseInstalledPlugins(text, ROOT).map((p) => p.plugin)).toEqual(['a', 'a', 'c']);
  });

  it.each([['not json', '{'], ['no plugins', '{"version":2}'], ['plugins not an object', '{"plugins":[]}'], ['installs not a list', '{"plugins":{"a@m":{}}}']])(
    'rejects %s',
    (_, text) => {
      expect(() => parseInstalledPlugins(text, ROOT)).toThrow(FormatError);
    },
  );
});

describe('cabinetSpec', () => {
  it('isolated mode keeps every path inside <dataDir>/cabinet, project or not', () => {
    const cabinet = join(DATA, 'cabinet');
    const project = join(cabinet, 'project');
    expect(cabinetSpec({ dataDir: DATA, homeDir: HOME, projectDir: PROJECT })).toEqual({
      files: [
        { tab: 'claude_md', scope: 'global', root: cabinet, path: join(cabinet, 'CLAUDE.md') },
        { tab: 'claude_md', scope: 'project', root: project, path: join(project, 'CLAUDE.md') },
        { tab: 'claude_md', scope: 'project', root: project, path: join(project, '.claude', 'CLAUDE.md') },
      ],
      skillDirs: [
        { scope: 'global', root: cabinet, dir: join(cabinet, 'skills') },
        { scope: 'project', root: project, dir: join(project, '.claude', 'skills') },
      ],
      plugins: { root: cabinet, dir: join(cabinet, 'plugins'), index: join(cabinet, 'plugins', 'installed_plugins.json') },
      projectName: 'project',
    });
  });

  it('default mode reads ~/.claude and the bound project', () => {
    const claude = join(HOME, '.claude');
    expect(cabinetSpec({ homeDir: HOME, projectDir: PROJECT })).toEqual({
      files: [
        { tab: 'claude_md', scope: 'global', root: claude, path: join(claude, 'CLAUDE.md') },
        { tab: 'claude_md', scope: 'project', root: PROJECT, path: join(PROJECT, 'CLAUDE.md') },
        { tab: 'claude_md', scope: 'project', root: PROJECT, path: join(PROJECT, '.claude', 'CLAUDE.md') },
      ],
      skillDirs: [
        { scope: 'global', root: claude, dir: join(claude, 'skills') },
        { scope: 'project', root: PROJECT, dir: join(PROJECT, '.claude', 'skills') },
      ],
      plugins: { root: claude, dir: join(claude, 'plugins'), index: join(claude, 'plugins', 'installed_plugins.json') },
      projectName: 'demo-office',
    });
  });

  it("names the project as its room's tab does, so twin folders of one name are told apart; the isolated layout keeps its own (優化第 4 點)", () => {
    expect(cabinetSpec({ homeDir: HOME, projectDir: PROJECT, projectLabel: 'demo-office（projects）' }).projectName).toBe('demo-office（projects）');
    expect(cabinetSpec({ homeDir: HOME, projectDir: PROJECT, projectLabel: null }).projectName).toBe('demo-office');
    expect(cabinetSpec({ dataDir: 'C:\\data', homeDir: HOME, projectLabel: 'demo-office（projects）' }).projectName).toBe('project');
  });

  it('a project at a drive root is named by its path, as the rest of the app names it', () => {
    const root = `C:${sep}`;
    expect(cabinetSpec({ homeDir: HOME, projectDir: root }).projectName).toBe(root);
  });

  it('default mode with no project lists no project items', () => {
    const spec = cabinetSpec({ homeDir: HOME });
    expect(spec.files.map((f) => f.scope)).toEqual(['global']);
    expect(spec.skillDirs.map((d) => d.scope)).toEqual(['global']);
    expect(spec.projectName).toBeNull();
  });
});

describe('cabinetItemId', () => {
  const file = `${PROJECT}\\CLAUDE.md`;

  it('is the same for the same item, and never shows its path', () => {
    const id = cabinetItemId('claude_md', file);
    expect(cabinetItemId('claude_md', file)).toBe(id);
    expect(id).toMatch(/^[0-9a-f]{16,}$/);
    expect(id).not.toMatch(/demo|CLAUDE/i);
  });

  it('differs between items, and between tabs for one file', () => {
    const ids = [cabinetItemId('claude_md', file), cabinetItemId('claude_md', `${PROJECT}\\.claude\\CLAUDE.md`), cabinetItemId('skills', file), cabinetItemId('plugins', file)];
    expect(new Set(ids).size).toBe(4);
  });
});

describe('the demo cabinet fixture', () => {
  const spec = cabinetSpec({ dataDir: join(import.meta.dirname, '..', '..', 'fixtures', 'demo-data'), homeDir: HOME });

  it('has every CLAUDE.md the isolated whitelist names, and a project skill', () => {
    for (const { path } of spec.files) expect(existsSync(path), path).toBe(true);
    const deploy = readFrontmatter(readFileSync(join(spec.skillDirs[1].dir, 'demo-deploy', 'SKILL.md'), 'utf8'));
    expect(deploy.name).toBe('demo-deploy');
  });

  it('installs one plugin by a relative path inside the plugins folder, whose skill names itself without its body', () => {
    const installs = parseInstalledPlugins(readFileSync(spec.plugins.index, 'utf8'), spec.plugins.dir);
    expect(installs.map((p) => p.plugin)).toEqual(['demo-toolkit']);
    expect(isWithin(spec.plugins.dir, installs[0].installPath)).toBe(true);
    const text = readFileSync(join(installs[0].installPath, 'skills', 'demo-lint', 'SKILL.md'), 'utf8');
    expect(text).toContain('SECRET_PLUGIN_BODY_MUST_NOT_APPEAR');
    const front = readFrontmatter(text);
    expect(front).toEqual({ name: 'demo-lint', description: expect.any(String) });
    expect(JSON.stringify(front)).not.toContain('SECRET_PLUGIN_BODY_MUST_NOT_APPEAR');
  });
});
