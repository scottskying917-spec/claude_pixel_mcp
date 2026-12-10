import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AGY_SUMMARY, agyPostInvocation, agyPostToolUse, agyPreInvocation, agyPreToolUse, agySessionStart, agyStop, readFile, runCommand } from '../fixtures/agy-hook-payloads.ts';
import { DEMO_HOME, FAKE_KEY, bashOutput, postToolUse, preToolUse } from '../fixtures/hook-payloads.ts';
import { parsePixelEvent, type PixelEvent } from '../src/shared/formats.ts';
import { AGY_HOOK_EVENTS, type AgyHookSnippet } from '../src/shared/hook-snippet.ts';
import type { ControllerId, CreatureDump, ModelId } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const HOOK = join(ROOT, 'dist-electron', 'hook', 'pixel-hook.js');
const PRINT_SNIPPET = join(ROOT, 'dist-electron', 'hook', 'print-snippet.js');
const SHOTS = join(ROOT, 'test-results', 'm10-agy-hook');
const AGY_OPUS: ControllerId = 'agy:claude-opus-5-5-high';
const NEON_CALL = { command: 'agy -p "review the plan" --model gemini-4-neon-low', description: 'Neon：審查計畫' };

let dir: string;
let dataDir: string;
/** The project a switchable office is bound to; null when it is opened with no project. */
let project: string | null = null;
let app: ElectronApplication;
let page: Page;

/** Who started the agy whose hook runs: the user, Claude Code's `agy -p`, or the office's model switch. */
type Origin = 'own' | 'claude' | 'controller';

/**
 * The hook as agy runs it: the demo home, so paths fold to `~`, CLAUDECODE set only when Claude Code started agy, and
 * PIXEL_OFFICE_AGY_ROLE only when the office started it as the controller. The runner itself may be under Claude
 * Code, so both are always given.
 */
const hookEnv = (origin: Origin) => ({
  ...process.env,
  USERPROFILE: DEMO_HOME,
  HOME: DEMO_HOME,
  PIXEL_OFFICE_DATA_DIR: dataDir,
  CLAUDECODE: origin === 'claude' ? '1' : '',
  PIXEL_OFFICE_AGY_ROLE: origin === 'controller' ? 'controller' : '',
});

/** The hook, as it runs for `payload`; bound to a project, the payload works in it, so its events land in that room. */
function hook(payload: object, origin: Origin = 'own') {
  const input = JSON.stringify(project === null ? payload : { ...payload, cwd: project });
  const r = spawnSync(process.execPath, [HOOK], { input, env: hookEnv(origin), encoding: 'utf8', timeout: 15_000 });
  expect(r).toMatchObject({ status: 0, stdout: '', stderr: '' });
}

const events = (): PixelEvent[] => readFileSync(join(dataDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(parsePixelEvent);
const creature = async (id: ModelId): Promise<CreatureDump> => (await page.evaluate(() => window.__pixelOffice.state())).creatures.find((c) => c.id === id)!;
const expectCreature = (id: ModelId, fields: Partial<CreatureDump>) => expect.poll(() => creature(id), { timeout: 10_000 }).toMatchObject(fields);
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

/**
 * An isolated office on demo data with `controller` saved; toasts are stubbed so a finished task never reaches the
 * screen. `switchable` binds a project and fakes the terminal, so the model switch can run: the fake only records what
 * the real terminal would start.
 */
async function open(controller: ControllerId, { switchable = false } = {}): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  mkdirSync(join(dataDir, 'electron-user-data'), { recursive: true });
  writeFileSync(join(dataDir, 'electron-user-data', 'controller.json'), JSON.stringify({ controller }));
  const args = ['.'];
  project = null;
  const env: Record<string, string> = { ...(process.env as Record<string, string>), PIXEL_OFFICE_DATA_DIR: dataDir };
  if (switchable) {
    // A room is its folder (優化第 4 點): hook() sends the payloads from this one.
    project = join(dir, 'demo-office');
    mkdirSync(project);
    const fake = join(dir, 'fake-terminal.cjs');
    writeFileSync(fake, `require('fs').appendFileSync(${JSON.stringify(join(dir, 'terminal.jsonl'))}, process.argv[2] + '\\n');\n`);
    args.push('--project', project);
    Object.assign(env, { PIXEL_OFFICE_TERMINAL: fake, PIXEL_OFFICE_CLAUDE_CMD: 'echo claude' });
  }
  app = await electron.launch({ args, cwd: ROOT, env });
  await app.evaluate(({ Notification }) => {
    Notification.prototype.show = () => undefined;
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
  expect(await page.evaluate(() => window.__pixelOffice.state().controller)).toBe(controller);
}

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));

test.afterEach(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test("M10 under Claude Code, the user's own agy puts Neon to work, and Claude's agy -p only shows agy's step", async () => {
  await open('claude');
  const before = events().length;

  await test.step("the user's own agy: Neon thinks, then verifies on agy's own summary, and goes idle at Stop", async () => {
    hook(agySessionStart());
    hook(agyPreInvocation(0));
    await expectCreature('neon', { state: 'working', task: '思考中' });
    hook(agyPreToolUse(runCommand('call-run-1')));
    await expectCreature('neon', { state: 'verifying', task: AGY_SUMMARY });
    await shot('neon-own-agy');
    hook(agyPostToolUse(runCommand('call-run-1')));
    hook(agyPostInvocation(0));
    hook(agyStop());
    await expectCreature('neon', { state: 'idle', task: null });
    expect((await creature('opus')).state).not.toMatch(/working|verifying|delegating/);
  });

  await test.step("Claude's agy -p: agy's step shows on Neon's card; agy's Stop leaves the work to Claude's PostToolUse", async () => {
    hook(preToolUse('Bash', NEON_CALL, 'toolu_agy_1'));
    await expectCreature('neon', { state: 'working', task: 'Neon：審查計畫' });
    hook(agyPreToolUse(readFile('call-read-1')), 'claude');
    await expectCreature('neon', { state: 'working', task: '讀檔案' });
    await shot('neon-claude-agy-step');
    hook(agyStop(), 'claude');
    await expect.poll(() => events().length).toBe(before + 7);
    expect(await creature('neon')).toMatchObject({ state: 'working', task: '讀檔案' });
    hook(postToolUse('Bash', NEON_CALL, 'toolu_agy_1', bashOutput('looks fine')));
    await expectCreature('neon', { state: 'idle', task: null });
  });

  await test.step('events.jsonl holds only the kept agy events, redacted: no prompt, command, output, key or transcript', () => {
    const written = events().slice(before);
    expect(written.map((e) => [e.event, e.antigravity?.from_claude ?? 'claude'])).toEqual([
      ['PreInvocation', false],
      ['PreToolUse', false],
      ['PostToolUse', false],
      ['Stop', false],
      ['PreToolUse', 'claude'],
      ['PreToolUse', true],
      ['Stop', true],
      ['PostToolUse', 'claude'],
    ]);
    const text = readFileSync(join(dataDir, 'events.jsonl'), 'utf8');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toMatch(/secret-plan|antigravity-cli|npm test|output with|README/);
  });
});

test("M10 the printed agy hooks.json runs through a shell as one command line and reaches the office", async () => {
  await open('claude');
  const r = spawnSync(process.execPath, [PRINT_SNIPPET, '--agy'], { encoding: 'utf8', timeout: 15_000 });
  expect(r.status, r.stderr).toBe(0);
  const snippet = JSON.parse(r.stdout) as AgyHookSnippet;
  expect(Object.keys(snippet['pixel-office'])).toEqual([...AGY_HOOK_EVENTS]);
  const [{ command }] = snippet['pixel-office'].Stop as { command: string }[];
  expect(command).toBe(`"${process.execPath}" "${HOOK}"`);

  // agy runs its command line as `cmd /s /c "<line>"` (measured, agy 1.5.27): the same here, so the quoting is proven.
  const run = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
    input: JSON.stringify(agyPreToolUse(readFile('call-shell-1'))),
    env: hookEnv('own'),
    encoding: 'utf8',
    timeout: 15_000,
    windowsVerbatimArguments: true,
  });
  expect(run, run.stderr).toMatchObject({ status: 0, stdout: '', stderr: '' });
  await expectCreature('neon', { state: 'working', task: '讀檔案' });
});

test("M10 the agy the office starts as the controller works at Koru's seat by its own marker, and switching back to Claude Code frees Koru", async () => {
  await open('claude', { switchable: true });
  const record = join(dir, 'terminal.jsonl');
  const launches = () => (existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { args: string[] }) : []);

  await test.step("marked lines land on Koru even while the office's controller is still Claude Code", async () => {
    hook(agyPreInvocation(0), 'controller');
    await expectCreature('opus', { state: 'working', task: '思考中' });
    hook(agyPreToolUse(runCommand('call-run-1')), 'controller');
    await expectCreature('opus', { state: 'verifying', task: AGY_SUMMARY });
    await shot('koru-agy-controller');
    hook(agyPostToolUse(runCommand('call-run-1')), 'controller');
    hook(agyStop(), 'controller');
    await expectCreature('opus', { state: 'waiting_user', bubble: '!', task: '等你回覆' });
    expect((await creature('neon')).state).toBe('idle');
    expect(events().slice(-4).map((e) => [e.event, e.antigravity?.controller])).toEqual([
      ['PreInvocation', true],
      ['PreToolUse', true],
      ['PostToolUse', true],
      ['Stop', true],
    ]);
  });

  await test.step('switching to agy starts it marked as the controller, and the wait stays', async () => {
    expect(await page.evaluate((c) => window.pixelApi.switchController(c), AGY_OPUS)).toEqual({ ok: true, controller: AGY_OPUS });
    await expect.poll(() => launches().length).toBe(1);
    expect(launches()[0].args.at(-1)!.replaceAll('\\;', ';')).toMatch(/^\$env:PIXEL_OFFICE_AGY_ROLE='controller'; try \{ agy --model claude-opus-5-5-high -i '.*' \} finally \{ Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue \}$/);
    expect(await creature('opus')).toMatchObject({ state: 'waiting_user', bubble: '!' });
  });

  await test.step("switching back to Claude Code clears agy's wait, which no Claude session can answer", async () => {
    expect(await page.evaluate(() => window.pixelApi.switchController('claude'))).toEqual({ ok: true, controller: 'claude' });
    await expectCreature('opus', { state: 'idle', bubble: null });
    await shot('koru-agy-wait-released');
  });
});
