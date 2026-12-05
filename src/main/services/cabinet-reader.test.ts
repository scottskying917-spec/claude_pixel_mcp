import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cabinetItemId, cabinetSpec } from '../../shared/cabinet.ts';
import type { CabinetItem, CabinetListData } from '../../shared/types.ts';
import { CABINET_READ_MAX_BYTES, listCabinet, readCabinetItem } from './cabinet-reader.ts';

const FIXTURES = resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'demo-data');
const SECRET = 'SECRET_PLUGIN_BODY_MUST_NOT_APPEAR';

let dir: string;
let home: string;
let data: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-cabinet-'));
  home = join(dir, 'home');
  data = join(dir, 'data');
  mkdirSync(home);
  cpSync(join(FIXTURES, 'cabinet'), join(data, 'cabinet'), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const isolatedSpec = () => cabinetSpec({ dataDir: data, homeDir: home });
const list = () => listCabinet(isolatedSpec(), home);
const read = (id: unknown) => readCabinetItem(isolatedSpec(), home, id);
const find = (data: CabinetListData, name: string) => data.items.find((item) => item.name === name)!;
const brief = (item: CabinetItem) => (item.tab === 'plugins' ? `plugins:${item.plugin}:${item.name}` : `${item.tab}:${item.scope}:${item.name}`);

/** A junction: Windows makes one without admin rights, unlike a file symlink. Null when the OS refuses. */
function junction(target: string, link: string): string | null {
  try {
    symlinkSync(target, link, 'junction');
    return null;
  } catch (error) {
    return `the OS refused a junction: ${(error as Error).message}`;
  }
}

describe('list (isolated fixture)', () => {
  it('lists every CLAUDE.md, skill and plugin skill in the fixture, in tab order, and nothing else', () => {
    const cabinet = list();
    expect(cabinet.items.map(brief)).toEqual([
      'claude_md:global:CLAUDE.md',
      'claude_md:project:CLAUDE.md',
      'claude_md:project:.claude/CLAUDE.md',
      'skills:global:demo-review',
      'skills:global:demo-search',
      'skills:project:demo-deploy',
      'plugins:demo-toolkit:demo-lint',
    ]);
    expect(cabinet.projectName).toBe('project');
    expect(cabinet.warnings).toEqual([]);
  });

  it('a skill names itself from its frontmatter; a CLAUDE.md has no description', () => {
    const cabinet = list();
    expect(find(cabinet, 'demo-review')).toMatchObject({ description: 'Fake skill for the demo cabinet. Reviews a pretend diff.' });
    expect(cabinet.items[0]).toMatchObject({ tab: 'claude_md', description: null });
  });

  it('a skill without frontmatter falls back to its folder name', () => {
    mkdirSync(join(data, 'cabinet', 'skills', 'bare-skill'));
    writeFileSync(join(data, 'cabinet', 'skills', 'bare-skill', 'SKILL.md'), '# no frontmatter\n');
    expect(find(list(), 'bare-skill')).toMatchObject({ tab: 'skills', scope: 'global', description: null });
  });

  it('a plugin item carries its name, description and plugin, and no path or body', () => {
    const plugin = find(list(), 'demo-lint');
    expect(plugin).toEqual({ id: plugin.id, tab: 'plugins', plugin: 'demo-toolkit', name: 'demo-lint', description: 'Fake plugin skill for the demo cabinet. Lints a pretend file.' });
    expect(JSON.stringify(list())).not.toContain(SECRET);
  });

  it('ids are opaque and distinct', () => {
    const ids = list().items.map((item) => item.id);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{24}$/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('missing files and folders are simply not listed', () => {
    rmSync(join(data, 'cabinet', 'CLAUDE.md'));
    rmSync(join(data, 'cabinet', 'skills'), { recursive: true });
    rmSync(join(data, 'cabinet', 'plugins'), { recursive: true });
    const cabinet = list();
    expect(cabinet.items.map(brief)).toEqual(['claude_md:project:CLAUDE.md', 'claude_md:project:.claude/CLAUDE.md', 'skills:project:demo-deploy']);
    expect(cabinet.warnings).toEqual([]);
  });

  it('a broken installed_plugins.json is a warning, and the rest still lists', () => {
    writeFileSync(join(data, 'cabinet', 'plugins', 'installed_plugins.json'), '{"plugins": [');
    const cabinet = list();
    expect(cabinet.items.some((item) => item.tab === 'plugins')).toBe(false);
    expect(cabinet.items).toHaveLength(6);
    expect(cabinet.warnings).toHaveLength(1);
    expect(cabinet.warnings[0]).not.toContain(dir);
  });

  it('a plugin installed outside the plugins folder is skipped with a warning', () => {
    const outside = join(dir, 'elsewhere', 'evil-plugin');
    mkdirSync(join(outside, 'skills', 'evil'), { recursive: true });
    writeFileSync(join(outside, 'skills', 'evil', 'SKILL.md'), '---\nname: evil\n---\n');
    writeFileSync(join(data, 'cabinet', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'evil@x': [{ installPath: outside }], 'dots@x': [{ installPath: '../../../elsewhere/evil-plugin' }] } }));
    const cabinet = list();
    expect(cabinet.items.some((item) => item.name === 'evil')).toBe(false);
    expect(cabinet.warnings).toHaveLength(2);
  });

  it('never looks outside <dataDir>/cabinet: a home with its own .claude stays unread', () => {
    mkdirSync(join(home, '.claude', 'skills', 'home-skill'), { recursive: true });
    writeFileSync(join(home, '.claude', 'CLAUDE.md'), 'HOME_CLAUDE_MD');
    writeFileSync(join(home, '.claude', 'skills', 'home-skill', 'SKILL.md'), '---\nname: home-skill\n---\n');
    expect(JSON.stringify(list())).not.toMatch(/home-skill|HOME_CLAUDE_MD/);
  });
});

describe('read', () => {
  it('returns a listed file whole, as UTF-8 with no byte order mark', () => {
    writeFileSync(join(data, 'cabinet', 'CLAUDE.md'), '\uFEFF# 全域說明\n內容\n');
    const item = list().items[0];
    expect(read(item.id)).toEqual({ ok: true, id: item.id, title: 'CLAUDE.md', content: '# 全域說明\n內容\n', truncated: false });
    const skill = find(list(), 'demo-deploy');
    expect(read(skill.id)).toMatchObject({ ok: true, title: 'demo-deploy', content: expect.stringContaining('Copy it to the pretend server.') });
  });

  it('refuses a plugin item, and its body never appears', () => {
    const result = read(find(list(), 'demo-lint').id);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('refuses unknown ids, paths, `..`, and anything that is not a string', () => {
    const plugin = join(data, 'cabinet', 'plugins', 'cache', 'demo-market', 'demo-toolkit', '1.0.0', 'skills', 'demo-lint', 'SKILL.md');
    for (const id of ['0123456789abcdef01234567', '', '../CLAUDE.md', '..\\..\\CLAUDE.md', join(data, 'cabinet', 'CLAUDE.md'), plugin, cabinetItemId('claude_md', plugin), 42, null, undefined, { id: 'x' }, ['x']]) {
      const result = read(id);
      expect(result.ok, String(id)).toBe(false);
      expect(JSON.stringify(result)).not.toContain(SECRET);
    }
  });

  it('caps a file at 256 KB and marks it truncated; exactly 256 KB is whole', () => {
    const file = join(data, 'cabinet', 'CLAUDE.md');
    writeFileSync(file, 'a'.repeat(CABINET_READ_MAX_BYTES));
    expect(read(list().items[0].id)).toMatchObject({ ok: true, truncated: false, content: 'a'.repeat(CABINET_READ_MAX_BYTES) });
    writeFileSync(file, 'b'.repeat(CABINET_READ_MAX_BYTES + 10));
    expect(read(list().items[0].id)).toMatchObject({ ok: true, truncated: true, content: 'b'.repeat(CABINET_READ_MAX_BYTES) });
    expect(CABINET_READ_MAX_BYTES).toBe(256 * 1024);
  });

  it('a file removed after the list is refused, not thrown', () => {
    const item = list().items[0];
    rmSync(join(data, 'cabinet', 'CLAUDE.md'));
    expect(read(item.id).ok).toBe(false);
  });
});

describe('junction escapes', () => {
  it('a skill folder that is a junction to outside the cabinet is neither listed nor read', (context) => {
    const outside = join(dir, 'outside-skill');
    mkdirSync(outside);
    writeFileSync(join(outside, 'SKILL.md'), '---\nname: escaped\n---\nOUTSIDE_BODY\n');
    const link = join(data, 'cabinet', 'skills', 'escaped');
    const refused = junction(outside, link);
    if (refused) return context.skip(refused);
    const cabinet = list();
    expect(cabinet.items.some((item) => item.name === 'escaped')).toBe(false);
    expect(cabinet.warnings).toHaveLength(1);
    const result = read(cabinetItemId('skills', join(link, 'SKILL.md')));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('OUTSIDE_BODY');
  });

  it("a project .claude folder that is a junction to outside the project is not read", (context) => {
    const outside = join(dir, 'outside-claude');
    mkdirSync(outside);
    writeFileSync(join(outside, 'CLAUDE.md'), 'OUTSIDE_BODY');
    const project = join(data, 'cabinet', 'project');
    rmSync(join(project, '.claude'), { recursive: true });
    const refused = junction(outside, join(project, '.claude'));
    if (refused) return context.skip(refused);
    expect(list().items.map(brief)).not.toContain('claude_md:project:.claude/CLAUDE.md');
    const result = read(cabinetItemId('claude_md', join(project, '.claude', 'CLAUDE.md')));
    expect(JSON.stringify(result)).not.toContain('OUTSIDE_BODY');
    expect(result.ok).toBe(false);
  });

  it("a project .claude folder that is a junction to outside the project lends it no skills either", (context) => {
    const outside = join(dir, 'outside-claude');
    mkdirSync(join(outside, 'skills', 'escaped'), { recursive: true });
    writeFileSync(join(outside, 'skills', 'escaped', 'SKILL.md'), '---\nname: escaped\n---\nOUTSIDE_BODY\n');
    const project = join(data, 'cabinet', 'project');
    rmSync(join(project, '.claude'), { recursive: true });
    const refused = junction(outside, join(project, '.claude'));
    if (refused) return context.skip(refused);
    expect(list().items.some((item) => item.name === 'escaped')).toBe(false);
    const result = read(cabinetItemId('skills', join(project, '.claude', 'skills', 'escaped', 'SKILL.md')));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('OUTSIDE_BODY');
  });

  it('a skills folder that is itself a junction to outside the cabinet lists nothing', (context) => {
    const outside = join(dir, 'outside-skills');
    cpSync(join(data, 'cabinet', 'skills'), outside, { recursive: true });
    rmSync(join(data, 'cabinet', 'skills'), { recursive: true });
    const refused = junction(outside, join(data, 'cabinet', 'skills'));
    if (refused) return context.skip(refused);
    const cabinet = list();
    expect(cabinet.items.filter((item) => item.tab === 'skills' && item.scope === 'global')).toEqual([]);
    expect(cabinet.warnings).toHaveLength(1);
  });

  it('a plugins folder that is itself a junction to outside the cabinet lists no plugin', (context) => {
    const outside = join(dir, 'outside-plugins');
    cpSync(join(data, 'cabinet', 'plugins'), outside, { recursive: true });
    rmSync(join(data, 'cabinet', 'plugins'), { recursive: true });
    const refused = junction(outside, join(data, 'cabinet', 'plugins'));
    if (refused) return context.skip(refused);
    expect(list().items.filter((item) => item.tab === 'plugins')).toEqual([]);
  });

  it("a plugin skill folder that leads out of its install, even elsewhere under plugins, is not listed", (context) => {
    const elsewhere = join(data, 'cabinet', 'plugins', 'marketplaces', 'demo-market', 'other', 'skills', 'uninstalled');
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, 'SKILL.md'), '---\nname: uninstalled\ndescription: not installed\n---\n');
    const install = join(data, 'cabinet', 'plugins', 'cache', 'demo-market', 'demo-toolkit', '1.0.0');
    const refused = junction(elsewhere, join(install, 'skills', 'uninstalled'));
    if (refused) return context.skip(refused);
    expect(list().items.some((item) => item.name === 'uninstalled')).toBe(false);
  });

  it('a cabinet root that is itself a junction is followed: both sides resolve to the same place', (context) => {
    const real = join(dir, 'real-claude');
    cpSync(join(data, 'cabinet'), real, { recursive: true });
    rmSync(join(data, 'cabinet'), { recursive: true });
    const refused = junction(real, join(data, 'cabinet'));
    if (refused) return context.skip(refused);
    const cabinet = list();
    expect(cabinet.items).toHaveLength(7);
    expect(read(cabinet.items[0].id)).toMatchObject({ ok: true, content: expect.stringContaining('Demo CLAUDE.md') });
  });
});

describe('default mode', () => {
  it('reads ~/.claude and the bound project, built against a fake home', () => {
    const claude = join(home, '.claude');
    const project = join(dir, 'work', 'demo-office');
    cpSync(join(data, 'cabinet', 'CLAUDE.md'), join(claude, 'CLAUDE.md'));
    cpSync(join(data, 'cabinet', 'skills'), join(claude, 'skills'), { recursive: true });
    cpSync(join(data, 'cabinet', 'plugins'), join(claude, 'plugins'), { recursive: true });
    cpSync(join(data, 'cabinet', 'project'), project, { recursive: true });
    const spec = cabinetSpec({ homeDir: home, projectDir: project });
    const cabinet = listCabinet(spec, home);
    expect(cabinet.items.map(brief)).toEqual(list().items.map(brief));
    expect(cabinet.projectName).toBe('demo-office');
    expect(find(cabinet, 'demo-review')).toMatchObject({ displayPath: join('~', '.claude', 'skills', 'demo-review', 'SKILL.md') });
    expect(readCabinetItem(spec, home, cabinet.items[1].id)).toMatchObject({ ok: true, content: expect.stringContaining('Demo project CLAUDE.md') });
  });

  it('without a project it lists only the global items', () => {
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'CLAUDE.md'), '# global\n');
    const cabinet = listCabinet(cabinetSpec({ homeDir: home }), home);
    expect(cabinet.items.map(brief)).toEqual(['claude_md:global:CLAUDE.md']);
    expect(cabinet.projectName).toBeNull();
  });
});
