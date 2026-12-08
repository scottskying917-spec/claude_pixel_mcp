import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_WATCHED_PROJECTS, PROJECT_IDLE_MS, createProjectQuotas, type ProjectQuotasOptions } from './project-quotas.ts';

const T0 = Date.parse('2026-12-06T12:00:00Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** What a STATE.md says besides its 額度 block: none of it may ever come out. */
const MARKER = 'FREE-TEXT-MARKER-7f3a';

let dir: string;
let data: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-projects-'));
  data = join(dir, 'data');
  mkdirSync(data);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A STATE.md with a task and a phase in free text, and the given quota lines in its 額度 block. */
const stateMd = (...quotaLines: string[]) => `# STATE\n\n## 目前任務\n- ${MARKER} task\n- 階段：${MARKER}\n\n## 額度\n${quotaLines.join('\n')}\n`;
const grokOut = (model = 'grok', resetsMs = T0 + 30 * MIN) => `- ${model} exhausted_at=${iso(T0)} resets_at=${iso(resetsMs)}`;

/** A project folder under `root`; `text` is written to its `.ai/STATE.md` unless null. */
function project(name: string, text: string | null, root = data): string {
  const cwd = join(root, name);
  mkdirSync(join(cwd, '.ai'), { recursive: true });
  if (text !== null) writeFileSync(join(cwd, '.ai', 'STATE.md'), text);
  return cwd;
}

/** A junction: Windows makes one without admin rights. Null when the OS refuses. */
function junction(target: string, link: string): string | null {
  try {
    symlinkSync(target, link, 'junction');
    return null;
  } catch (error) {
    return `the OS refused a junction: ${(error as Error).message}`;
  }
}

const isolated = (bound: ProjectQuotasOptions['bound'] = { name: null, file: null }) => createProjectQuotas({ homeDir: join(dir, 'home'), bound, confineTo: data });
const models = (lines: { modelId: string }[] | null) => lines?.map((l) => l.modelId) ?? null;

describe('watching the STATE.md of each project an event comes from', () => {
  it('starts on a new cwd: its 額度 lines join the merged list once read, and its own project is marked', async () => {
    const quotas = isolated();
    const beta = project('beta', stateMd(grokOut()));
    expect(quotas.merged()).toBeNull();
    quotas.touch(beta, 'beta', T0);
    expect(await quotas.refresh(T0)).toBe(true);
    expect(models(quotas.merged())).toEqual(['grok']);
    expect([...quotas.grokOut(T0)]).toEqual(['beta']);
    expect(await quotas.refresh(T0 + 1_000)).toBe(false);
  });

  it('merges every project, and marks only those whose own file says Grok is out', async () => {
    const alphaFile = join(project('alpha', stateMd()), '.ai', 'STATE.md');
    const quotas = isolated({ name: 'alpha', file: alphaFile });
    quotas.touch(project('beta', stateMd(grokOut('grok-beta'))), 'beta', T0);
    quotas.touch(project('gamma', stateMd(grokOut('grok-gamma', T0 - MIN))), 'gamma', T0);
    await quotas.refresh(T0);
    expect(models(quotas.merged())?.sort()).toEqual(['grok-beta', 'grok-gamma']);
    expect([...quotas.grokOut(T0)]).toEqual(['beta']);
    // Beta's reset passes: nobody is out any more.
    expect([...quotas.grokOut(T0 + 31 * MIN)]).toEqual([]);
  });

  it('merges two folders with the same name under that one name', async () => {
    const quotas = isolated();
    quotas.touch(project(join('one', 'app'), stateMd()), 'app', T0);
    quotas.touch(project(join('two', 'app'), stateMd(grokOut())), 'app', T0);
    await quotas.refresh(T0);
    expect([...quotas.grokOut(T0)]).toEqual(['app']);
  });

  it('re-reads a file that changed, and the same event again changes nothing', async () => {
    const quotas = isolated();
    const beta = project('beta', stateMd());
    quotas.touch(beta, 'beta', T0);
    await quotas.refresh(T0);
    expect(models(quotas.merged())).toEqual([]);
    writeFileSync(join(beta, '.ai', 'STATE.md'), stateMd(grokOut(), grokOut('grok-2')));
    quotas.touch(beta, 'beta', T0 + 1_000);
    expect(await quotas.refresh(T0 + 1_000)).toBe(true);
    expect(models(quotas.merged())).toEqual(['grok', 'grok-2']);
  });

  it(`watches at most ${MAX_WATCHED_PROJECTS} files, the bound one included, letting the least recently active go`, async () => {
    expect(MAX_WATCHED_PROJECTS).toBe(16);
    const boundFile = join(project('bound', stateMd(grokOut('grok-bound'))), '.ai', 'STATE.md');
    const quotas = isolated({ name: 'bound', file: boundFile });
    // The bound one and p1..p15 fill every place.
    for (let i = 1; i < MAX_WATCHED_PROJECTS; i++) quotas.touch(project(`p${i}`, stateMd(grokOut(`grok-p${i}`))), `p${i}`, T0 + i * 1_000);
    await quotas.refresh(T0 + 15_000);
    expect(models(quotas.merged())).toHaveLength(MAX_WATCHED_PROJECTS);
    // p1 has an event again after p2..p15, so p2 is the least recently active when p16 comes.
    quotas.touch(join(data, 'p1'), 'p1', T0 + 20_000);
    quotas.touch(project('p16', stateMd(grokOut('grok-p16'))), 'p16', T0 + 21_000);
    await quotas.refresh(T0 + 21_000);
    const seen = models(quotas.merged())!;
    expect(seen).toHaveLength(MAX_WATCHED_PROJECTS);
    expect(seen).toContain('grok-bound');
    expect(seen).toContain('grok-p1');
    expect(seen).toContain('grok-p16');
    expect(seen).not.toContain('grok-p2');
  });

  it('a stale event never pushes out a project more recently active', async () => {
    const quotas = isolated();
    for (let i = 1; i <= MAX_WATCHED_PROJECTS; i++) quotas.touch(project(`p${i}`, stateMd(grokOut(`grok-p${i}`))), `p${i}`, T0 + i * 1_000);
    // Older than every watched project, p1 included.
    quotas.touch(project('late', stateMd(grokOut('grok-late'))), 'late', T0);
    await quotas.refresh(T0 + 20_000);
    const seen = models(quotas.merged())!;
    expect(seen).toHaveLength(MAX_WATCHED_PROJECTS);
    expect(seen).toContain('grok-p1');
    expect(seen).not.toContain('grok-late');
  });

  it('stops watching a project an hour after its last event, never the bound one', async () => {
    expect(PROJECT_IDLE_MS).toBe(60 * MIN);
    const boundFile = join(project('alpha', stateMd(grokOut('grok-alpha'))), '.ai', 'STATE.md');
    const quotas = isolated({ name: 'alpha', file: boundFile });
    const beta = project('beta', stateMd(grokOut('grok-beta')));
    quotas.touch(beta, 'beta', T0);
    quotas.touch(beta, 'beta', T0 + 10 * MIN);
    await quotas.refresh(T0 + 10 * MIN);
    expect(models(quotas.merged())).toEqual(['grok-alpha', 'grok-beta']);
    expect(await quotas.refresh(T0 + 70 * MIN - 1)).toBe(false);
    expect(await quotas.refresh(T0 + 70 * MIN)).toBe(true);
    expect(models(quotas.merged())).toEqual(['grok-alpha']);
    expect(await quotas.refresh(T0 + 10 * 60 * MIN)).toBe(false);
  });

  it('never reads a cwd whose last event is an hour old, as a replay brings back', async () => {
    const quotas = isolated();
    quotas.touch(project('beta', stateMd(grokOut())), 'beta', T0 - 2 * 60 * MIN);
    await quotas.refresh(T0);
    expect(quotas.merged()).toBeNull();
  });

  it('treats a missing or broken STATE.md as no data, never an error', async () => {
    const quotas = isolated();
    quotas.touch(project('missing', null), 'missing', T0);
    quotas.touch(project('broken', `## 額度\n- grok exhausted_at=soon resets_at=${MARKER}\n`), 'broken', T0);
    quotas.touch(join(data, 'no-such-folder'), 'gone', T0);
    expect(await quotas.refresh(T0)).toBe(false);
    expect(quotas.merged()).toBeNull();
    quotas.touch(project('fine', stateMd()), 'fine', T0);
    await quotas.refresh(T0);
    expect(quotas.merged()).toEqual([]);
    expect([...quotas.grokOut(T0)]).toEqual([]);
  });

  it('keeps nothing of a STATE.md but its 額度 lines', async () => {
    const quotas = isolated();
    quotas.touch(project('beta', stateMd(grokOut())), 'beta', T0);
    await quotas.refresh(T0);
    const out = JSON.stringify({ merged: quotas.merged(), out: [...quotas.grokOut(T0)] });
    expect(out).not.toContain(MARKER);
    expect(out).not.toContain('任務');
    expect(out).not.toContain(dir.replaceAll('\\', '\\\\'));
  });

  it('names a project after its folder when the event names none', async () => {
    const quotas = isolated();
    quotas.touch(project('delta', stateMd(grokOut())), null, T0);
    await quotas.refresh(T0);
    expect([...quotas.grokOut(T0)]).toEqual(['delta']);
  });
});

describe('isolated mode keeps every read inside the data dir', () => {
  it('ignores a cwd outside the data dir', async () => {
    const quotas = isolated();
    quotas.touch(project('outside', stateMd(grokOut()), dir), 'outside', T0);
    await quotas.refresh(T0);
    expect(quotas.merged()).toBeNull();
  });

  it('ignores a cwd inside the data dir that is a junction to a folder outside', async (context) => {
    const outside = project('outside', stateMd(grokOut()), dir);
    const link = join(data, 'linked');
    const refused = junction(outside, link);
    if (refused) return context.skip(refused);
    const quotas = isolated();
    quotas.touch(link, 'linked', T0);
    await quotas.refresh(T0);
    expect(quotas.merged()).toBeNull();
  });

  it("reads no STATE.md whose .ai folder is a junction to outside", async (context) => {
    const outside = project('outside', stateMd(grokOut()), dir);
    const cwd = join(data, 'sneaky');
    mkdirSync(cwd);
    const refused = junction(join(outside, '.ai'), join(cwd, '.ai'));
    if (refused) return context.skip(refused);
    const quotas = isolated();
    quotas.touch(cwd, 'sneaky', T0);
    await quotas.refresh(T0);
    expect(quotas.merged()).toBeNull();
  });

  it('reads a cwd outside any data dir in default mode', async () => {
    const quotas = createProjectQuotas({ homeDir: join(dir, 'home'), bound: { name: null, file: null }, confineTo: null });
    quotas.touch(project('real', stateMd(grokOut()), dir), 'real', T0);
    await quotas.refresh(T0);
    expect([...quotas.grokOut(T0)]).toEqual(['real']);
  });
});

describe('the bound project’s own lines (M8 D7)', () => {
  it('are the bound file’s 額度 lines only, never another project’s; null without a bound file', async () => {
    const alpha = project('alpha', stateMd(grokOut('gemini-4-neon-high')));
    const quotas = isolated({ name: 'alpha', file: join(alpha, '.ai', 'STATE.md') });
    quotas.touch(project('beta', stateMd(grokOut())), 'beta', T0);
    await quotas.refresh(T0);
    expect(models(quotas.boundLines())).toEqual(['gemini-4-neon-high']);
    expect(models(quotas.merged())).toEqual(['gemini-4-neon-high', 'grok']);
    expect(isolated().boundLines()).toBeNull();
  });
});
