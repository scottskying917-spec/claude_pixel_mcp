import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentInput, agentLaunched, postToolUse, preToolUse, subagentStart, subagentStop } from '../fixtures/hook-payloads.ts';
import type { CreatureDump, ModelId } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const HOUR = 3_600_000;

let dir: string;
let dataDir: string;
let app: ElectronApplication;
let page: Page;

/** Runs scripts/emit.ts against the isolated data dir; `payload` goes to stdin for `hook`. */
function emit(args: string[], payload?: object): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], {
    env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir },
    encoding: 'utf8',
    input: payload ? JSON.stringify(payload) : '',
  });
  expect(r.status, r.stderr).toBe(0);
}

/** A fixed creature by its model, or a subagent's own creature (M4 D6) by its instanceId. */
const creature = async (id: ModelId | `subagent:${string}`): Promise<CreatureDump> =>
  (await page.evaluate(() => window.__pixelOffice.state())).creatures.find((c) => c.id === id || c.instanceId === id)!;
/** Polls one creature's fields until they match. */
const expectCreature = (id: ModelId | `subagent:${string}`, fields: Partial<CreatureDump>) => expect.poll(() => creature(id), { timeout: 10_000 }).toMatchObject(fields);

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  // Written before the window opens and an hour old: replay must not bring this work back.
  emit(['activity', '--model', 'grok', '--state', 'working', '--task', 'old search', '--ts', new Date(Date.now() - HOUR).toISOString()]);
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('M2-U2 the running office follows its data sources live', async () => {
  await test.step('a replayed hour-old activity is idle after load; a fresh one is working', async () => {
    expect(await creature('grok')).toMatchObject({ state: 'idle', task: null });
    emit(['activity', '--model', 'grok', '--state', 'working', '--task', 'new search']);
    await expectCreature('grok', { state: 'working', task: 'new search' });
  });

  await test.step('neon at 0% exhausts neon and hydrogen together, with a countdown', async () => {
    emit(['quota', '--model', 'neon', '--remaining', '0']);
    for (const id of ['neon', 'hydrogen'] as const) await expectCreature(id, { state: 'exhausted', quotaColor: 'red', remainingPct: 0 });
    for (const id of ['neon', 'hydrogen'] as const) expect((await creature(id)).countdownSec).toBeGreaterThan(0);
  });

  await test.step('neon at 50% brings both back', async () => {
    emit(['quota', '--model', 'neon', '--remaining', '50']);
    for (const id of ['neon', 'hydrogen'] as const) await expectCreature(id, { state: 'idle', quotaColor: 'normal', remainingPct: 50, countdownSec: null });
  });

  await test.step('a fresh statusline shows Opus; a stale one turns it gray', async () => {
    emit(['quota', '--model', 'opus', '--used', '10']);
    await expectCreature('opus', { quotaColor: 'normal', remainingPct: 45 }); // the fixture's 7d window (55% used) is tighter
    emit(['quota', '--model', 'opus', '--used', '10', '--stale']);
    await expectCreature('opus', { quotaColor: 'gray', remainingPct: null });
  });

  await test.step('an agy -p --model gemini-4-neon-high call puts neon to work', async () => {
    emit(['hook'], preToolUse('Bash', { command: 'agy -p "review the diff" --model gemini-4-neon-high' }, 'toolu_e2e_1'));
    await expectCreature('neon', { state: 'working' });
    await expectCreature('opus', { state: 'delegating' });
  });

  await test.step('a subagent comes in as its own creature with its resolved model, then gets up to leave; Melo stays Sonnet itself', async () => {
    emit(['hook'], subagentStart('agent-e2e-1', 'Explore'));
    await expectCreature('subagent:agent-e2e-1', { state: 'working', subagent: { agentId: 'agent-e2e-1', agentType: 'Explore', actualModel: null } });
    emit(['hook'], postToolUse('Agent', agentInput('Explore'), 'toolu_e2e_2', agentLaunched('agent-e2e-1', 'claude-sonnet-5')));
    await expectCreature('subagent:agent-e2e-1', { subagent: { agentId: 'agent-e2e-1', agentType: 'Explore', actualModel: 'claude-sonnet-5' } });
    emit(['hook'], subagentStop('agent-e2e-1', 'Explore'));
    // It got up to leave by the door, its work done; Melo never stood in for it.
    await expectCreature('subagent:agent-e2e-1', { state: 'idle', seat: null });
    await expectCreature('sonnet', { instanceId: 'model:sonnet', state: 'idle', subagent: null });
  });
});
