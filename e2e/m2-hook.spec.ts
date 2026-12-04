import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEMO_HOME, FAKE_KEY, permissionRequest, preToolUse, stop, subagentStart, subagentStop } from '../fixtures/hook-payloads.ts';
import { expandHome } from '../src/shared/data-paths.ts';
import { parsePixelEvent, type PixelEvent } from '../src/shared/formats.ts';
import { HOOK_EVENTS, type HookSnippet } from '../src/shared/hook-snippet.ts';
import type { CreatureDump, ModelId } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const ELECTRON = createRequire(import.meta.url)('electron') as string;
const HOOK = join(ROOT, 'dist-electron', 'hook', 'pixel-hook.js');
const PRINT_SNIPPET = join(ROOT, 'dist-electron', 'hook', 'print-snippet.js');
/** Git Bash, the shell Claude Code runs hook commands in on Windows. */
const BASH = process.platform === 'win32' ? (process.env.CLAUDE_CODE_GIT_BASH_PATH ?? 'C:\\Program Files\\Git\\bin\\bash.exe') : '/bin/bash';

let dir: string;
let dataDir: string;
let app: ElectronApplication;
let page: Page;

/** The hook sees the demo home, so paths under it in a payload must come out as `~`. */
const hookEnv = (extra: Record<string, string>) => ({ ...process.env, USERPROFILE: DEMO_HOME, HOME: DEMO_HOME, ...extra });

/** Runs the compiled hook the way Claude Code does: payload on stdin, nothing expected back. */
function hook(stdin: string, env = hookEnv({ PIXEL_OFFICE_DATA_DIR: dataDir })) {
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, env, encoding: 'utf8', timeout: 15_000 });
  expect(r).toMatchObject({ status: 0, stdout: '', stderr: '' });
}

const events = (path = join(dataDir, 'events.jsonl')): PixelEvent[] =>
  readFileSync(path, 'utf8').split('\n').filter(Boolean).map(parsePixelEvent);

const creature = async (id: ModelId): Promise<CreatureDump> =>
  (await page.evaluate(() => window.__pixelOffice.state())).creatures.find((c) => c.id === id)!;
const expectCreature = (id: ModelId, fields: Partial<CreatureDump>) => expect.poll(() => creature(id), { timeout: 10_000 }).toMatchObject(fields);

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('M2-U3 the compiled hook feeds the running office, redacted', async () => {
  const before = events().length;

  await test.step('an agy -p call with a key in its prompt puts neon to work', async () => {
    const command = `agy -p "read ${DEMO_HOME}\\secret-plan.md and use ${FAKE_KEY}" --model gemini-4-neon-high`;
    hook(JSON.stringify(preToolUse('Bash', { command }, 'toolu_hook_1')));
    await expectCreature('neon', { state: 'working' });
    await expectCreature('opus', { state: 'delegating' });
  });

  await test.step('a permission request makes Opus wait for the user, with the ! bubble; Stop clears it', async () => {
    hook(JSON.stringify(permissionRequest('Bash', { command: 'rm -rf build' })));
    await expectCreature('opus', { state: 'waiting_user', bubble: '!' });
    hook(JSON.stringify(stop()));
    await expectCreature('opus', { bubble: null });
  });

  await test.step('stdin that is not a hook payload exits 0 and appends nothing', () => {
    const count = events().length;
    hook('{not json');
    hook('{"tool_name":"Bash"}');
    expect(events().length).toBe(count);
  });

  await test.step('events.jsonl holds no key, no prompt, and no home path outside cwd', () => {
    const written = events().slice(before);
    expect(written.map((e) => e.event)).toEqual(['PreToolUse', 'PermissionRequest', 'Stop']);
    const text = readFileSync(join(dataDir, 'events.jsonl'), 'utf8');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toContain('secret-plan');
    // cwd stays a real local path (plan correction 5) so the office can find the project; nothing else may.
    for (const e of written) expect(JSON.stringify({ ...e, cwd: null })).not.toContain(JSON.stringify(DEMO_HOME).slice(1, -1));
    expect(written[0].command_preview).toContain('--model gemini-4-neon-high');
  });
});

test('M2-U3 the printed snippet, run by Git Bash as Claude Code would, reaches the office', async () => {
  test.skip(!existsSync(BASH), 'no Git Bash');
  const r = spawnSync(process.execPath, [PRINT_SNIPPET], { encoding: 'utf8', timeout: 15_000 });
  expect(r.status, r.stderr).toBe(0);
  const { hooks } = JSON.parse(r.stdout) as HookSnippet;
  expect(Object.keys(hooks)).toEqual([...HOOK_EVENTS]);
  const commands = new Set(Object.values(hooks).flatMap((entries) => entries.flatMap((e) => e.hooks.map((h) => h.command))));
  expect(commands.size).toBe(1);
  const [command] = commands;
  for (const entries of Object.values(hooks)) expect(entries).toEqual([{ hooks: [{ type: 'command', command, async: true, timeout: 5 }] }]);

  const run = (payload: object) => {
    const b = spawnSync(BASH, ['-c', command], { input: JSON.stringify(payload), env: hookEnv({ PIXEL_OFFICE_DATA_DIR: dataDir }), encoding: 'utf8', timeout: 15_000 });
    expect(b, b.stderr).toMatchObject({ status: 0, stdout: '', stderr: '' });
  };
  run(subagentStart('agent-hook-1', 'Explore'));
  await expectCreature('sonnet', { state: 'working', subagent: { agentId: 'agent-hook-1', agentType: 'Explore', actualModel: null } });
  const finished = subagentStop('agent-hook-1', 'Explore');
  expect(JSON.stringify(finished)).toContain(FAKE_KEY); // in last_assistant_message, which must not reach the file
  run(finished);
  await expectCreature('sonnet', { state: 'idle', subagent: null });
  expect(readFileSync(join(dataDir, 'events.jsonl'), 'utf8')).not.toContain(FAKE_KEY);
});

test('M2-U3 with no data dir, the hook writes the events file the app reads in default mode', () => {
  // A fake home, as in m1-u3: neither the app nor the hook may touch the real ~/.claude or AppData.
  const fakeHome = join(dir, 'home');
  const homeEnv = { USERPROFILE: fakeHome, HOME: fakeHome, APPDATA: join(fakeHome, 'AppData', 'Roaming'), PIXEL_OFFICE_DATA_DIR: '' };
  mkdirSync(homeEnv.APPDATA, { recursive: true });
  const doctor = spawnSync(ELECTRON, ['.', '--doctor'], { cwd: ROOT, env: { ...process.env, ...homeEnv }, encoding: 'utf8', timeout: 60_000 });
  expect(doctor.status, doctor.stderr).toBe(0);
  const shown = /\[(?:ok|warn)\] events\r?\n {2}path: (.+?)\r?\n/.exec(doctor.stdout)?.[1];
  expect(shown, doctor.stdout).toBeDefined();
  const appPath = expandHome(shown!, fakeHome);
  expect(existsSync(appPath)).toBe(false);

  hook(JSON.stringify(stop()), { ...process.env, ...homeEnv });
  expect(events(appPath).map((e) => e.event)).toEqual(['Stop']);
});
