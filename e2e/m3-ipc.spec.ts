import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bashOutput, FAKE_KEY, GROK_COMMAND, postToolUse, preToolUse, stop } from '../fixtures/hook-payloads.ts';
import type { CabinetItem, FindMeEvent } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SECRET = 'SECRET_PLUGIN_BODY_MUST_NOT_APPEAR';
const GROK_TASK = 'Grok：查 demo office 的社群反應';

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;
let page: Page;

/** A raw Claude Code hook payload, through emit.ts's `hook`: converted and redacted like the real hook. */
function hook(payload: object): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), 'hook'], { input: JSON.stringify(payload), env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

/**
 * An isolated office. Before the page loads, main's `Notification.show` is replaced by a counter, so even a bug
 * could not put a real toast on the screen, and the page records every `office:find-me` push.
 */
async function open(): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
  await app.evaluate(({ Notification }) => {
    const shown = globalThis as { __toastsShown?: number };
    shown.__toastsShown = 0;
    Notification.prototype.show = () => void (shown.__toastsShown! += 1);
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
  await page.evaluate(() => {
    const seen: FindMeEvent[] = [];
    (window as unknown as { __findMe: FindMeEvent[] }).__findMe = seen;
    window.pixelApi.onFindMe((event) => seen.push(event));
  });
}

const received = () => page.evaluate(() => (window as unknown as { __findMe: FindMeEvent[] }).__findMe);
const toastsShown = () => app!.evaluate(() => (globalThis as { __toastsShown?: number }).__toastsShown);
const logFile = () => join(dataDir, 'find-me.jsonl');
const brief = (item: CabinetItem) => (item.tab === 'plugins' ? `plugins:${item.plugin}:${item.name}` : `${item.tab}:${item.scope}:${item.name}`);

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('M3-U2 a live Stop and a grok completion reach the renderer and the log; a replay never does', async () => {
  // Replayed on start: the fixture's own permission prompt and this turn end.
  hook(stop([], 'session-replayed'));
  await open();

  await test.step('the replay raises nothing: no push, no log file', async () => {
    await page.waitForTimeout(1500); // several ticks past the first load
    expect(await received()).toEqual([]);
    expect(existsSync(logFile())).toBe(false);
    expect(await page.evaluate(() => window.pixelApi.listFindMe())).toEqual([]);
  });

  await test.step("Opus's live Stop is Tier 1: toast-worthy, yet isolated mode shows no real toast", async () => {
    hook(stop([], 'session-live'));
    await expect.poll(received, { timeout: 10_000 }).toEqual([expect.objectContaining({ v: 1, model: 'opus', tier: 1, reason: 'opus_stop', summary: '這輪做完了', toast: true })]);
    expect(await toastsShown()).toBe(0);
  });

  await test.step('a finished grok call is Tier 2, not toast-worthy, logged by its plain task only', async () => {
    const input = { command: GROK_COMMAND, description: GROK_TASK };
    hook(preToolUse('Bash', input, 'toolu_m3_grok'));
    hook(postToolUse('Bash', input, 'toolu_m3_grok', bashOutput('people like it')));
    await expect.poll(async () => (await received()).length, { timeout: 10_000 }).toBe(2);
    expect((await received())[1]).toMatchObject({ model: 'grok', tier: 2, reason: 'delegate_done', summary: GROK_TASK, toast: false });
    expect(await toastsShown()).toBe(0);
  });

  await test.step('listFindMe shows both, newest first, with no command and no key', async () => {
    const listed = await page.evaluate(() => window.pixelApi.listFindMe());
    expect(listed.map((e) => `${e.model}:${e.reason}`)).toEqual(['grok:delegate_done', 'opus:opus_stop']);
    const log = readFileSync(logFile(), 'utf8');
    expect(log.trim().split('\n')).toHaveLength(2);
    for (const text of [log, JSON.stringify(listed), JSON.stringify(await received())]) {
      expect(text).not.toContain('grok -p');
      expect(text).not.toContain(FAKE_KEY);
    }
  });
});

test('M3-U2 the file cabinet lists the fixture and reads by id only; plugin skills and made-up ids are refused', async () => {
  await open();
  const cabinet = await page.evaluate(() => window.pixelApi.listCabinet());

  await test.step('listCabinet: every fixture item, the plugin skill by name and description only', async () => {
    expect(cabinet.items.map(brief)).toEqual([
      'claude_md:global:CLAUDE.md',
      'claude_md:project:CLAUDE.md',
      'claude_md:project:.claude/CLAUDE.md',
      'skills:global:demo-review',
      'skills:global:demo-search',
      'skills:project:demo-deploy',
      'plugins:demo-toolkit:demo-lint',
    ]);
    expect(cabinet).toMatchObject({ projectName: 'project', warnings: [] });
    expect(cabinet.items.at(-1)).toEqual({ id: expect.any(String), tab: 'plugins', plugin: 'demo-toolkit', name: 'demo-lint', description: 'Fake plugin skill for the demo cabinet. Lints a pretend file.' });
  });

  await test.step('readCabinetItem returns a listed file', async () => {
    const skill = cabinet.items.find((item) => item.name === 'demo-review')!;
    const result = await page.evaluate((id) => window.pixelApi.readCabinetItem(id), skill.id);
    expect(result).toMatchObject({ ok: true, id: skill.id, title: 'demo-review', truncated: false, content: expect.stringContaining('Read the pretend diff.') });
  });

  await test.step('the plugin item, a made-up id, a path and a non-string are refused, and no plugin body crosses IPC', async () => {
    const plugin = cabinet.items.find((item) => item.tab === 'plugins')!;
    const results = await page.evaluate(
      (ids) => Promise.all(ids.map((id) => window.pixelApi.readCabinetItem(id as string))),
      [plugin.id, '0123456789abcdef01234567', '..\\CLAUDE.md', join(dataDir, 'cabinet', 'CLAUDE.md'), 42, null],
    );
    for (const result of results) expect(result.ok).toBe(false);
    expect(JSON.stringify([cabinet, results])).not.toContain(SECRET);
  });
});
