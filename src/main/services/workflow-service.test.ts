import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgyUsage } from '../../shared/formats.ts';
import { parseAgyModels } from '../../shared/model-switch.ts';
import type { AgyModelEntry, FindMeCall } from '../../shared/types.ts';
import { BUILT_IN_TEMPLATES, STANDARD_ASSIGNMENT, WORKFLOW_FILE_BROKEN, parseWorkflowFile, type WorkflowQuotaInputs, type WorkflowStatus } from '../../shared/workflow.ts';
import { WORKFLOW_TEXT, createWorkflowService, type WorkflowServiceDeps } from './workflow-service.ts';

const NOW = Date.parse('2026-12-09T06:00:00Z');
const RESET = Date.parse('2026-12-12T22:23:00Z');
const HOUR = 3_600_000;
const ALL = parseAgyModels(readFileSync(join(import.meta.dirname, '..', '..', '..', 'fixtures', 'demo-data', 'agy-models.txt'), 'utf8'));
const CLAUDE_ONLY = BUILT_IN_TEMPLATES.find((t) => t.id === 'claude-only')!.assignment;

let dir: string;
let clock: number;
let quota: WorkflowQuotaInputs;
let models: AgyModelEntry[];
let calls: FindMeCall[];
let statuses: WorkflowStatus[];
let errors: unknown[];

const usage = (weekly: number, reset = RESET): AgyUsage => ({
  status: 'SUCCESS',
  command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen', buckets: [{ id: 'w', window: 'weekly', remaining_fraction: weekly, reset_time: new Date(reset).toISOString() }] }] } },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-workflow-'));
  clock = NOW;
  quota = { statusline: null, agyUsage: { data: usage(0.6), fetchedAtMs: NOW }, roomQuota: null, codexUsage: null };
  models = ALL;
  calls = [];
  statuses = [];
  errors = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const workflowFile = () => join(dir, 'workflow.json');
const rulesFile = () => join(dir, 'claude-rules', 'pixel-office-workflow.md');
const service = (over: Partial<WorkflowServiceDeps> = {}) =>
  createWorkflowService({
    file: workflowFile(),
    rulesFile: rulesFile(),
    homeDir: join(dir, 'home'),
    agyModels: async () => ({ all: models }),
    quotaInputs: () => quota,
    controller: () => 'claude',
    codexAccount: () => ({ installed: false, login: 'unknown' }),
    notify: (c) => void calls.push(...c),
    onStatus: (s) => void statuses.push(s),
    onError: (e) => void errors.push(e),
    now: () => clock,
    utcOffsetMin: () => 480,
    checkMs: 0,
    ...over,
  });
const saved = () => parseWorkflowFile(readFileSync(workflowFile(), 'utf8')).file;

describe('the board’s data', () => {
  it('before any write: no active workflow, no file written, and every role with its options and their quota', async () => {
    const data = await service().get();
    expect(data.active).toBeNull();
    expect(data.controllerLabel).toBe('Claude Code');
    expect(data.roles.map((r) => r.role)).toEqual(['analysis', 'review', 'risky_review', 'google', 'x', 'bulk_read']);
    expect(data.roles[0].options[0]).toMatchObject({ id: 'agy:gemini-4-neon-high', label: 'Neon High（推薦）', available: true, quota: { group: 'gemini', longPct: 60, span: 'week', pausedUntilMs: null } });
    expect(data.templates.map((t) => t.label)).toEqual(['標準分工（推薦）', '只用 Claude', '省額度']);
    expect(data.expiries).toEqual([{ choice: 'none', atMs: null }, { choice: 'gemini', atMs: RESET }, { choice: 'agy-claude', atMs: null }, { choice: 'codex', atMs: null }]);
    expect(data.rulesPath.endsWith('pixel-office-workflow.md')).toBe(true);
    expect(data.warning).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('marks an agy option agy does not list, and warns when there is no agy list at all', async () => {
    models = ALL.filter((m) => !m.id.startsWith('gemini-4-hydrogen'));
    const data = await service().get();
    expect(data.roles[0].options.find((o) => o.id === 'agy:gemini-4-hydrogen-high')!.available).toBe(false);
    expect(data.roles[0].options.find((o) => o.id === 'controller')!.available).toBe(true);
    models = [];
    expect((await service().get()).warning).toBe(WORKFLOW_TEXT.noAgy);
  });

  it('a broken workflow.json is kept as workflow.json.bak before anything overwrites it, and the warning goes once a write lands', async () => {
    writeFileSync(workflowFile(), '{ not json');
    const s = service();
    expect(await s.get()).toMatchObject({ active: null, warning: `${WORKFLOW_FILE_BROKEN}${WORKFLOW_TEXT.backedUp}` });
    expect(readFileSync(`${workflowFile()}.bak`, 'utf8')).toBe('{ not json');
    const result = await s.apply(CLAUDE_ONLY, 'none');
    expect(result.ok && result.data.warning).toBeNull();
  });

  it('says when the rules file is there with nothing recorded, or recorded and gone, so the board never claims what is not in effect', async () => {
    mkdirSync(join(dir, 'claude-rules'));
    writeFileSync(rulesFile(), '# an older workflow');
    expect(await service().get()).toMatchObject({ active: null, rulesOnDisk: true, warning: WORKFLOW_TEXT.rulesOrphaned });
    const s = service();
    await s.apply(CLAUDE_ONLY, 'none');
    expect(await s.get()).toMatchObject({ rulesOnDisk: true, warning: null });
    rmSync(rulesFile());
    expect(await s.get()).toMatchObject({ rulesOnDisk: false, warning: WORKFLOW_TEXT.rulesMissing });
  });

  it('names an agy controller with agy’s own model name', async () => {
    expect((await service({ controller: () => 'agy:claude-opus-5-5-high' }).get()).controllerLabel).toBe('agy · Claude Opus 5.5 (High)');
  });

  it('names Codex as the controller, and notes each Codex option while Codex is missing or logged out (第 4 點)', async () => {
    expect((await service({ controller: () => 'codex' }).get()).controllerLabel).toBe('ChatGPT · Codex');
    const notes = async (codex: ReturnType<WorkflowServiceDeps['codexAccount']>) =>
      (await service({ codexAccount: () => codex }).get()).roles.flatMap((r) => r.options.filter((o) => o.note !== null).map((o) => `${r.role} ${o.id} ${o.note}`));
    expect(await notes({ installed: false, login: 'unknown' })).toEqual(['analysis', 'review', 'risky_review', 'bulk_read'].map((role) => `${role} codex （Codex 沒有安裝）`));
    expect(await notes({ installed: true, login: 'logged_out' })).toHaveLength(4);
    expect(await notes({ installed: true, login: 'logged_in' })).toEqual([]);
  });
});

describe('apply', () => {
  it('writes the rules file, then workflow.json, and reports the new status', async () => {
    const result = await service().apply({ ...CLAUDE_ONLY }, 'none');
    expect(result.ok).toBe(true);
    const text = readFileSync(rulesFile(), 'utf8');
    expect(text).toContain('- 模板：只用 Claude');
    expect(text).toContain('- 寫入時間：2026-12-09 14:00 +08:00');
    expect(text).toContain('| 階段 3 程式碼審查（一般） | Sonnet 子代理 high |');
    expect(saved().active).toEqual({ assignment: CLAUDE_ONLY, templateId: 'claude-only', expiry: { kind: 'none' }, appliedAtMs: NOW });
    expect(statuses).toEqual([{ active: saved().active, templateName: '只用 Claude' }]);
    expect(result.ok && result.data.active?.templateId).toBe('claude-only');
    // Nothing else is written: no temp file left, nothing outside the two files.
    expect(readdirSync(dir).sort()).toEqual(['claude-rules', 'workflow.json']);
    expect(readdirSync(join(dir, 'claude-rules'))).toEqual(['pixel-office-workflow.md']);
  });

  it('a workflow.json that cannot be written puts the rules file back as it was, or removes a new one', async () => {
    const s = service();
    await s.apply(CLAUDE_ONLY, 'none');
    const before = readFileSync(rulesFile(), 'utf8');
    rmSync(workflowFile());
    mkdirSync(workflowFile()); // a folder where the file should be: the save fails
    const result = await s.apply(STANDARD_ASSIGNMENT, 'none');
    expect(!result.ok && result.error).toMatch(new RegExp(`^寫不進分工設定檔（E[A-Z]+）${WORKFLOW_TEXT.rolledBack}$`));
    expect(readFileSync(rulesFile(), 'utf8')).toBe(before);
    expect(s.status().active?.templateId).toBe('claude-only');
    // With no rules file before, the new one is removed.
    rmSync(rulesFile());
    const fresh = service();
    expect((await fresh.apply(STANDARD_ASSIGNMENT, 'none')).ok).toBe(false);
    expect(existsSync(rulesFile())).toBe(false);
  });

  it('until Gemini’s weekly reset: the time comes from agy usage and the rules file states it', async () => {
    expect(await service().apply(CLAUDE_ONLY, 'gemini')).toMatchObject({ ok: true });
    expect(saved().active!.expiry).toEqual({ kind: 'until-reset', group: 'gemini', atMs: RESET });
    expect(readFileSync(rulesFile(), 'utf8')).toContain('期限：到 2026-12-13 06:23 +08:00（Gemini 每週額度重置）');
  });

  it('refuses an expiry whose reset cannot be read, and writes nothing', async () => {
    expect(await service().apply(CLAUDE_ONLY, 'agy-claude')).toEqual({ ok: false, error: WORKFLOW_TEXT.noReset('agy-claude') });
    expect(existsSync(rulesFile())).toBe(false);
  });

  it.each([
    ['Grok for a code review', { ...CLAUDE_ONLY, review: 'grok' }, 'none', WORKFLOW_TEXT.badAssignment],
    ['a missing role', { analysis: 'controller' }, 'none', WORKFLOW_TEXT.badAssignment],
    ['an unknown expiry', CLAUDE_ONLY, 'forever', WORKFLOW_TEXT.badExpiry],
  ])('refuses %s, and writes nothing', async (_why, assignment, expiry, error) => {
    expect(await service().apply(assignment, expiry)).toEqual({ ok: false, error });
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses an agy model that agy does not list', async () => {
    models = ALL.filter((m) => m.id !== 'gemini-4-hydrogen-high');
    expect(await service().apply({ ...STANDARD_ASSIGNMENT, analysis: 'agy:gemini-4-hydrogen-high' }, 'none')).toEqual({ ok: false, error: WORKFLOW_TEXT.notListed(['gemini-4-hydrogen-high']) });
    expect(existsSync(rulesFile())).toBe(false);
  });

  it('a rules file that cannot be written leaves workflow.json alone and says why', async () => {
    writeFileSync(join(dir, 'claude-rules'), 'a file where the folder should be');
    const result = await service().apply(CLAUDE_ONLY, 'none');
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/^寫不進規則檔（E[A-Z]+），沒有寫入$/);
    expect(existsSync(workflowFile())).toBe(false);
  });
});

describe('templates', () => {
  it('saves the draft as 「自訂 N」, refuses a copy of a template, and deletes only custom ones', async () => {
    const s = service();
    const mix = { ...CLAUDE_ONLY, x: 'websearch' };
    const first = await s.saveTemplate(mix);
    expect(first.ok && first.data.templates.at(-1)).toMatchObject({ id: 'custom-1', label: '自訂 1（12/09）', builtIn: false, assignment: mix });
    expect(await s.saveTemplate(mix)).toEqual({ ok: false, error: WORKFLOW_TEXT.alreadyTemplate('自訂 1（12/09）') });
    expect(await s.saveTemplate(CLAUDE_ONLY)).toEqual({ ok: false, error: WORKFLOW_TEXT.alreadyTemplate('只用 Claude') });
    expect(await s.deleteTemplate('standard')).toEqual({ ok: false, error: WORKFLOW_TEXT.builtIn });
    expect(await s.deleteTemplate('custom-7')).toEqual({ ok: false, error: WORKFLOW_TEXT.noSuchTemplate });
    expect(await s.deleteTemplate({ toString: () => 'custom-1' })).toEqual({ ok: false, error: WORKFLOW_TEXT.noSuchTemplate });
    expect(saved().custom.map((t) => t.id)).toEqual(['custom-1']);
    expect((await s.deleteTemplate('custom-1')).ok).toBe(true);
    expect(saved().custom).toEqual([]);
  });

  it('stops at nine custom templates', async () => {
    const s = service();
    const ids = ['sub:fable-medium', 'sub:opus-medium', 'sub:sonnet-medium', 'agy:gemini-4-carbon-high', 'agy:gemini-4-hydrogen-high'] as const;
    let saves = 0;
    for (const review of ids) for (const x of ['websearch', 'agy:gemini-4-neon-high'] as const) if ((await s.saveTemplate({ ...CLAUDE_ONLY, review, x })).ok) saves++;
    expect(saves).toBe(9);
    expect(await s.saveTemplate({ ...CLAUDE_ONLY, bulk_read: 'sub:sonnet-medium' })).toEqual({ ok: false, error: WORKFLOW_TEXT.tooMany });
  });

  it('deleting the written workflow’s template keeps the workflow, without the name', async () => {
    const s = service();
    const mix = { ...CLAUDE_ONLY, x: 'websearch' };
    await s.saveTemplate(mix);
    await s.apply(mix, 'none');
    expect(s.status().templateName).toBe('自訂 1（12/09）');
    await s.deleteTemplate('custom-1');
    expect(s.status()).toEqual({ active: { ...saved().active!, templateId: null }, templateName: null });
  });
});

describe('notices', () => {
  it('a Gemini week that ran low is remembered on disk, and announced once after its reset when it rose', async () => {
    quota = { ...quota, agyUsage: { data: usage(0.0625), fetchedAtMs: NOW } };
    service().check(NOW);
    expect(saved().lowQuotas).toEqual({ gemini: { remainingPct: 6.25, resetsAtMs: RESET, span: 'week' } });
    // A restart after the reset still announces it.
    quota = { ...quota, agyUsage: { data: usage(1, RESET + 168 * HOUR), fetchedAtMs: RESET + 60_000 } };
    const s = service();
    s.check(RESET + 60_000);
    s.check(RESET + 61_000);
    expect(calls).toEqual([expect.objectContaining({ reason: 'quota_reset', model: 'neon', tier: 1, summary: 'Gemini 每週額度恢復了' })]);
    expect(saved().lowQuotas).toEqual({});
  });

  it('a workflow until a reset is announced once when its time comes, across restarts', async () => {
    await service().apply(CLAUDE_ONLY, 'gemini');
    service().check(RESET - 1);
    expect(calls).toEqual([]);
    service().check(RESET);
    service().check(RESET + 1000);
    expect(calls).toEqual([expect.objectContaining({ reason: 'workflow_expired', model: 'opus', tier: 1, summary: '暫行分工到期，點這裡改回標準分工' })]);
    expect(saved().expiryNoticeSent).toBe(true);
    // Writing the standard workflow clears it.
    clock = RESET + 2000;
    quota = { ...quota, agyUsage: { data: usage(1, RESET + 168 * HOUR), fetchedAtMs: clock } };
    await service().apply(STANDARD_ASSIGNMENT, 'none');
    expect(saved()).toMatchObject({ expiryNoticeSent: false, active: { templateId: 'standard', expiry: { kind: 'none' } } });
  });

  it('without notify (--dump-state) it checks nothing and writes nothing, not even a backup of a broken file', () => {
    quota = { ...quota, agyUsage: { data: usage(0.07), fetchedAtMs: NOW } };
    service({ notify: undefined }).check(NOW);
    expect(readdirSync(dir)).toEqual([]);
    writeFileSync(workflowFile(), '{ not json');
    service({ notify: undefined });
    expect(readdirSync(dir)).toEqual(['workflow.json']);
  });
});

describe('disable', () => {
  it('deletes the rules file, records that nothing is written, and can run again', async () => {
    const s = service();
    await s.apply(CLAUDE_ONLY, 'gemini');
    const result = await s.disable();
    expect(result.ok && result.data).toMatchObject({ active: null, rulesOnDisk: false, warning: null });
    expect(existsSync(rulesFile())).toBe(false);
    expect(saved()).toMatchObject({ active: null, expiryNoticeSent: false });
    expect(statuses.at(-1)).toEqual({ active: null, templateName: null });
    expect((await s.disable()).ok).toBe(true);
    // Nothing is written any more, so no expiry notice comes.
    s.check(RESET + 1000);
    expect(calls.filter((c) => c.reason === 'workflow_expired')).toEqual([]);
  });
});
