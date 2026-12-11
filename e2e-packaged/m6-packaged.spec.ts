import { listPackage } from '@electron/asar';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CODEX_MODEL, codexStop } from '../fixtures/codex-hook-payloads.ts';
import { postToolUse } from '../fixtures/hook-payloads.ts';
import { firstRoomTab } from '../fixtures/terminal-tab.ts';
import { HOOK_WAIT_MS } from '../src/hook/record-hook.ts';
import { parseDriftLog } from '../src/shared/drift.ts';
import { HOOK_EVENTS, codexShimText, packagedAgyHookSnippet, packagedHookSnippet } from '../src/shared/hook-snippet.ts';
import { findWindowsTerminal, switchTerminalCommand } from '../src/shared/launcher.ts';
import { linkExists, terminalPrograms } from '../src/shared/system-exe.ts';
import { findGitBash, statuslineCommand } from '../src/shared/statusline.ts';
import { TUTORIAL_PAGE_IDS, tutorialImage } from '../src/shared/tutorial.ts';

const ROOT = resolve(import.meta.dirname, '..');
const UNPACKED = join(ROOT, 'release', 'win-unpacked');
const EXE = join(UNPACKED, 'Pixel Office.exe');
const SHOTS = join(ROOT, 'test-results', 'm6-packaged');
/** Windows itself and nothing else: no node, no git, as on a PC that only has the installed app. */
const BARE_PATH = [process.env.SystemRoot ?? 'C:\\Windows', 'System32'].join('\\');

let dir: string;
let dataDir: string;
let project: string;
let record: string;
let env: Record<string, string>;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeAll(() => {
  if (!existsSync(EXE)) throw new Error('release/win-unpacked is missing: run `npm run e2e:packaged`, which packs first');
  mkdirSync(SHOTS, { recursive: true });
});
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-packaged-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  project = join(dir, 'alpha');
  mkdirSync(project);
  const fake = join(dir, 'fake-terminal.cjs');
  record = join(dir, 'terminal.json');
  writeFileSync(fake, `require('fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ plan: JSON.parse(process.argv[2]), cwd: process.cwd() }));\n`);
  env = { ...(process.env as Record<string, string>), PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake };
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const state = () => page.evaluate(() => window.__pixelOffice.state());
const snippetFile = () => join(dataDir, 'hook-snippet.json');
const eventLines = () => readFileSync(join(dataDir, 'events.jsonl'), 'utf8').trim().split('\n');
const driftFile = () => join(dataDir, 'drift.jsonl');

/** A package's name from its folder path: what follows the last `node_modules/`, scope included. */
const packageName = (path: string) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);

/**
 * The names of the packages `npm install --omit=dev` would install (electron-updater and what it needs). By name, not
 * path: electron-builder lifts a nested runtime package to the top of the asar's node_modules.
 */
const RUNTIME_PACKAGES: ReadonlySet<string> = (() => {
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { dev?: boolean }> };
  return new Set(Object.entries(lock.packages).filter(([path, entry]) => path.startsWith('node_modules/') && !entry.dev).map(([path]) => packageName(path)));
})();

test('M6 the package holds only what runs: no sprite source, no tests, no src, and only the runtime node_modules', () => {
  const files = listPackage(join(UNPACKED, 'resources', 'app.asar'), { isPack: false }).map((f) => f.replace(/\\/g, '/'));
  // The entry, which runs a hook without loading the app (12/11), and the app it loads otherwise.
  expect(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).main).toBe('dist-electron/main/boot.js');
  expect(files).toContain('/dist-electron/main/boot.js');
  expect(files).toContain('/dist-electron/main/index.js');
  expect(files).toContain('/dist/index.html');
  expect(files).toContain('/dist/sfx/find-me.wav');
  expect(files).toContain('/dist/sprites/manifest.json');
  // The tutorial's pictures (12/10 第 7 點), one per page.
  for (const id of TUTORIAL_PAGE_IDS) expect(files).toContain(`/dist/${tutorialImage(id)}`);
  expect(files).toContain('/node_modules/electron-updater/out/main.js');
  const ours = files.filter((f) => !f.startsWith('/node_modules/'));
  for (const banned of ['/dist/art-src/', '/src/', '/.ai/', '/fixtures/']) expect(ours.filter((f) => f.startsWith(banned)), banned).toEqual([]);
  expect(ours.filter((f) => f.endsWith('.test.js'))).toEqual([]);
  // Every package in the asar, scoped or nested, by name: each one a runtime package, none a dev tool.
  const packages = new Set(files.flatMap((f) => [...f.matchAll(/\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/g)].map((m) => packageName(m[0].slice(1)))));
  expect(packages.size).toBeGreaterThan(1);
  expect([...packages].filter((name) => !RUNTIME_PACKAGES.has(name))).toEqual([]);
  for (const dev of ['phaser', 'electron', 'electron-builder', 'vite', 'vitest', 'typescript', '@playwright/test']) expect(packages.has(dev), dev).toBe(false);
});

test('M7 the packaged app opens the last project on a plain start, and offers an update from the isolated fake', async () => {
  mkdirSync(join(dataDir, 'electron-user-data'), { recursive: true });
  writeFileSync(join(dataDir, 'electron-user-data', 'launcher.json'), JSON.stringify({ lastProject: project }));
  writeFileSync(join(dataDir, 'fake-update.json'), JSON.stringify({ version: '9.9.9' }));
  app = await electron.launch({ executablePath: EXE, args: [], env });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);

  await test.step('no dialog: Claude Code opened in the last project, and the window is bound to it', async () => {
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(JSON.parse(readFileSync(record, 'utf8')).cwd).toBe(project);
    expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))).toEqual(['Pixel Office: alpha']);
  });

  await test.step('the update banner and box show, and a click on the banner ends in the install record', async () => {
    await expect.poll(async () => (await state()).update).toEqual({ phase: 'available', version: '9.9.9', bannerShown: true });
    await page.screenshot({ path: join(SHOTS, 'packaged-update.png') });
    await page.locator('#update-banner').click();
    await expect.poll(() => existsSync(join(dataDir, 'update-install.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(dataDir, 'update-install.json'), 'utf8'))).toEqual({ version: '9.9.9', silent: true, runAfter: true });
  });

  await test.step("the real backend loads electron-updater from the asar through the app's own import, and turns off its automatic download (no check, no network)", async () => {
    const loaded = await app!.evaluate(async () => {
      const builtin = (process as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule;
      const { createRequire } = builtin('node:module') as typeof import('node:module');
      const { join: joinPath } = builtin('node:path') as typeof import('node:path');
      const fromApp = createRequire(joinPath(process.resourcesPath, 'app.asar', 'package.json'));
      // The compiled update service, as main runs it; `electronUpdaterBackend` does the `import('electron-updater')`.
      const service = fromApp('./dist-electron/main/services/update-service.js') as typeof import('../src/main/services/update-service.ts');
      const backend = await service.electronUpdaterBackend({ log: () => undefined });
      const updater = (fromApp('electron-updater') as { autoUpdater: { autoDownload: boolean; autoInstallOnAppQuit: boolean; constructor: { name: string } } }).autoUpdater;
      return { backend: Object.keys(backend).sort(), updater: updater.constructor.name, autoDownload: updater.autoDownload, autoInstallOnAppQuit: updater.autoInstallOnAppQuit };
    });
    expect(loaded).toEqual({ backend: ['check', 'download', 'install'], updater: 'NsisUpdater', autoDownload: false, autoInstallOnAppQuit: false });
  });
});

test('M6 with no mode flag the packaged app launches: Claude Code in the project, then the office, and a hook snippet', async () => {
  app = await electron.launch({ executablePath: EXE, args: ['--project', project], env });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);

  await test.step('the launch opened Claude Code in the project through the fake terminal', async () => {
    await expect.poll(() => existsSync(record)).toBe(true);
    // Its tab is named and coloured as the project's room (12/10), as in e2e/m1-u3.
    const plan = { ...switchTerminalCommand({ system: terminalPrograms(), projectDir: project, wtPath: findWindowsTerminal(process.env, linkExists), controller: 'claude', tab: firstRoomTab(project) }), cwd: project };
    expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual({ plan, cwd: project });
    expect(JSON.parse(readFileSync(join(dataDir, 'electron-user-data', 'launcher.json'), 'utf8'))).toEqual({ lastProject: project, projects: [project] });
  });

  await test.step('the window is the office, titled Pixel Office and the folder name', async () => {
    // Windows names the app from the shortcut and the exe's version info (productName); app.getName() stays the package name.
    expect(await app!.evaluate(({ app: a, BrowserWindow }) => [a.isPackaged, BrowserWindow.getAllWindows().map((w) => w.getTitle())])).toEqual([true, ['Pixel Office: alpha']]);
    expect((await state()).snapshotSeq).toBeGreaterThan(0);
    await page.screenshot({ path: join(SHOTS, 'packaged-office.png') });
  });

  await test.step('hook-snippet.json runs this exe with --hook for every office event, no node and no shell', async () => {
    const snippet = JSON.parse(readFileSync(snippetFile(), 'utf8')) as { hooks: Record<string, { hooks: { command: string; args: string[] }[] }[]> };
    expect(Object.keys(snippet.hooks)).toEqual([...HOOK_EVENTS]);
    for (const event of HOOK_EVENTS) expect(snippet.hooks[event][0].hooks[0]).toEqual({ type: 'command', command: EXE, args: ['--hook'], async: true, timeout: 5 });
  });

  await test.step('agy-hook-snippet.json is a whole agy hooks.json that runs this exe, quoted, with --hook', async () => {
    const snippet = JSON.parse(readFileSync(join(dataDir, 'agy-hook-snippet.json'), 'utf8')) as unknown;
    expect(snippet).toEqual(packagedAgyHookSnippet(EXE));
    expect(JSON.stringify(snippet)).toContain(JSON.stringify(`"${EXE}" "--hook"`));
  });
});

test('M6 the snippet command records a hook event with only Windows on PATH, quickly and silently', () => {
  // The snippet as an installed app writes it; the exe path is all it holds.
  const payload = JSON.stringify(postToolUse('Read', { file_path: 'C:\\Users\\demo\\demo-office\\README.md' }, 'toolu_packaged_1', { content: 'x' }));
  const hookEnv = { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', PATH: BARE_PATH, PIXEL_OFFICE_DATA_DIR: dataDir };
  const before = existsSync(join(dataDir, 'events.jsonl')) ? eventLines().length : 0;
  const start = Date.now();
  const r = spawnSync(EXE, ['--hook'], { input: payload, env: hookEnv, encoding: 'utf8', timeout: 30_000 });
  const ms = Date.now() - start;
  expect(r.status, r.stderr).toBe(0);
  // Only the line break a GUI exe prints when it attaches to the caller's console; Claude Code ignores async hook output.
  expect(r.stdout.trim()).toBe('');
  expect(ms).toBeLessThan(5_000);
  const lines = eventLines();
  expect(lines).toHaveLength(before + 1);
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({ v: 2, source: 'hook', event: 'PostToolUse', tool_name: 'Read', tool_use_id: 'toolu_packaged_1' });
  // A payload read whole leaves nothing for the doctor.
  expect(existsSync(driftFile())).toBe(false);
  // A broken payload is lost, never an error Claude Code would show.
  expect(spawnSync(EXE, ['--hook'], { input: 'not json', env: hookEnv, timeout: 30_000 }).status).toBe(0);
  expect(eventLines()).toHaveLength(before + 1);
});

test('M6 (12/11) the hook never waits on its caller: a stdin left open costs it 0.2 s, and what it could not read is in --doctor', async () => {
  const hookEnv = { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', PATH: BARE_PATH, PIXEL_OFFICE_DATA_DIR: dataDir };
  rmSync(driftFile(), { force: true });
  const before = eventLines().length;
  /** The hook as a caller that writes `stdin` and never closes it would see it. */
  const runOpen = (stdin: string, args: string[] = []) =>
    new Promise<{ code: number | null; ms: number }>((done, fail) => {
      const start = Date.now();
      const child = spawn(EXE, ['--hook', ...args], { env: hookEnv, stdio: ['pipe', 'ignore', 'ignore'] });
      child.stdin.on('error', () => undefined);
      child.stdin.write(stdin);
      child.once('error', fail);
      child.once('exit', (code) => {
        child.stdin.destroy();
        done({ code, ms: Date.now() - start });
      });
    });
  const payload = JSON.stringify(postToolUse('Read', { file_path: 'C:\\Users\\demo\\demo-office\\README.md' }, 'toolu_packaged_open', { content: 'x' }));

  await test.step('a whole payload on a stdin that never ends is recorded, the hook gone long before its 5 s timeout', async () => {
    const r = await runOpen(payload);
    expect(r.code).toBe(0);
    expect(r.ms).toBeGreaterThanOrEqual(HOOK_WAIT_MS - 50);
    expect(r.ms).toBeLessThan(3_000);
    expect(JSON.parse(eventLines().at(-1)!)).toMatchObject({ event: 'PostToolUse', tool_use_id: 'toolu_packaged_open' });
    expect(eventLines()).toHaveLength(before + 1);
  });

  await test.step('half a payload is given up, and a Codex payload without its folder is kept: each leaves its line, once', async () => {
    expect((await runOpen(payload.slice(0, 40), ['--codex'])).code).toBe(0);
    const { cwd: _folder, ...noFolder } = codexStop();
    expect(spawnSync(EXE, ['--hook', '--codex'], { input: JSON.stringify(noFolder), env: hookEnv, timeout: 30_000 }).status).toBe(0);
    // Twice: what was already said within the hour is not said again.
    for (let i = 0; i < 2; i++) expect(spawnSync(EXE, ['--hook'], { input: 'not json', env: hookEnv, timeout: 30_000 }).status).toBe(0);
    expect(eventLines()).toHaveLength(before + 2);
    expect(parseDriftLog(readFileSync(driftFile(), 'utf8')).map((d) => `${d.source} ${d.kind} ${d.event} ${d.field}`)).toEqual([
      'claude stdin-open PostToolUse null',
      'codex stdin-timeout null null',
      'codex missing-field Stop cwd',
      'hook unreadable null null',
    ]);
    // Names only: nothing of the payloads.
    expect(readFileSync(driftFile(), 'utf8')).not.toMatch(/demo-office|README|codex-session|sk-test/);
  });

  await test.step('--doctor reads them back as one warning, and is all ok again once the file is gone', () => {
    const out = join(dir, 'doctor-drift.txt');
    const doctor = () => {
      const r = spawnSync(EXE, ['--doctor', '--out', out], { env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8', timeout: 60_000 });
      expect(r.status, r.stderr).toBe(0);
      return readFileSync(out, 'utf8');
    };
    const report = doctor();
    expect(report).toContain('[warn] cli-format');
    expect(report).toMatch(/ {2}Codex hook: Stop without cwd \(noted once, [^)]*; fields: [a-z_, ]*hook_event_name[a-z_, ]*\)/);
    expect(report).toMatch(/ {2}Codex hook: input that never finished arriving, and was given up \(noted once/);
    expect(report).toMatch(/ {2}Claude Code hook: PostToolUse kept, on a stdin its caller never closed: the hook waited its whole time \(noted once/);
    expect(report).toMatch(/ {2}hook: input that is not a JSON object \(noted once/);
    expect(report.trim().split('\n').at(-1)).toBe('1 warning(s)');
    rmSync(driftFile());
    expect(doctor()).toContain('[ok] cli-format');
  });
});

test('M6 in default mode the packaged app keeps its data in claude-pixel-office, where the hook writes, not in Pixel Office', () => {
  // A fresh, empty Windows profile: HOME, USERPROFILE and APPDATA all point into the temp dir, so nothing real is read.
  const home = join(dir, 'home');
  const appData = join(home, 'AppData', 'Roaming');
  mkdirSync(appData, { recursive: true });
  const out = join(dir, 'doctor-default.txt');
  const profile = { HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: join(home, 'AppData', 'Local') };
  const { PIXEL_OFFICE_DATA_DIR: _isolated, ...rest } = process.env;
  const r = spawnSync(EXE, ['--doctor', '--out', out], { env: { ...rest, ...profile }, encoding: 'utf8', timeout: 60_000 });
  expect(r.status, r.stderr).toBe(0);
  const report = readFileSync(out, 'utf8');
  expect(report).toContain('mode: default');
  expect(report).toContain(join('~', 'AppData', 'Roaming', 'claude-pixel-office', 'events.jsonl'));
  const paths = [...report.matchAll(/^ {2}path: (.*)$/gm)].map((m) => m[1]);
  expect(paths.filter((p) => p.includes('Pixel Office'))).toEqual([]);
});

test('M6 --dump-state stays read-only in the packaged app: no hook snippet', () => {
  const out = join(dir, 'dump.json');
  const r = spawnSync(EXE, ['--dump-state', '--out', out], { env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8', timeout: 60_000 });
  expect(r.status, r.stderr).toBe(0);
  expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ mode: 'isolated' });
  expect(existsSync(snippetFile())).toBe(false);
});

test('M6 --doctor in the packaged app reads every fixture source and writes its report with --out', () => {
  const out = join(dir, 'doctor.txt');
  const r = spawnSync(EXE, ['--doctor', '--out', out], { env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8', timeout: 60_000 });
  expect(r.status, r.stderr).toBe(0);
  const report = readFileSync(out, 'utf8');
  expect(report).toContain('mode: isolated');
  // The five sources, and the CLI formats (12/11): nothing unread in a data dir no broken payload reached.
  expect(report.match(/^\[ok\] /gm)).toHaveLength(6);
  expect(report).toContain('[ok] cli-format');
  expect(report).toContain('all sources ok');
  expect(existsSync(snippetFile())).toBe(false);
});

// ---- Codex's hook (12/10 第 6 點): the shim the setup writes, run bare as Codex would run it ----

test("the Codex shim runs the installed exe with --hook --codex from cmd and from PowerShell, unquoted, and records Codex's Stop", () => {
  const shim = join(dataDir, 'pixel-office-codex-hook.cmd');
  writeFileSync(shim, codexShimText(EXE));
  const before = eventLines().length;
  // Codex's documentation names no Windows shell: the bare path must run in both, with no quotes around it.
  const runs = [
    spawnSync('cmd.exe', ['/d', '/c', shim], { input: JSON.stringify(codexStop()), env: { ...env, CLAUDECODE: '' }, encoding: 'utf8', timeout: 30_000 }),
    spawnSync('powershell.exe', ['-NoProfile', '-Command', shim], { input: JSON.stringify(codexStop()), env: { ...env, CLAUDECODE: '' }, encoding: 'utf8', timeout: 30_000 }),
  ];
  for (const r of runs) expect([r.status, r.stdout.trim(), r.stderr.trim()]).toEqual([0, '', '']);
  const lines = eventLines().slice(before).map((l) => JSON.parse(l) as { event: string; codex: unknown });
  expect(lines.map((l) => [l.event, l.codex])).toEqual([
    ['Stop', { model: CODEX_MODEL }],
    ['Stop', { model: CODEX_MODEL }],
  ]);
  // Started by Claude Code's Bash tool: nothing more is recorded.
  const fromClaude = spawnSync('cmd.exe', ['/d', '/c', shim], { input: JSON.stringify(codexStop()), env: { ...env, CLAUDECODE: '1' }, encoding: 'utf8', timeout: 30_000 });
  expect(fromClaude.status).toBe(0);
  expect(eventLines()).toHaveLength(before + 2);
});

// ---- One-click setup (12/9 第 1 點): the installed exe's own status line and --unsetup ----

const STATUSLINE_JS = join(UNPACKED, 'resources', 'app.asar', 'dist-electron', 'hook', 'pixel-statusline.js');
const GIT_BASH = findGitBash(process.env, existsSync);
/** Claude Code's stdin for one status line update, both windows resetting in the future. */
const statuslineStdin = () => {
  const resets = Math.floor(Date.now() / 1000) + 3600;
  return JSON.stringify({ model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, rate_limits: { five_hour: { used_percentage: 24, resets_at: resets }, seven_day: { used_percentage: 41, resets_at: resets + 86400 } }, cwd: project });
};

/** Runs `command` as Claude Code runs a status line, `runs` times; the output of the last run and every run's time. */
function runStatusline(shell: 'bash' | 'powershell', command: string, runs: number, extraEnv: Record<string, string> = {}): { stdout: string; status: number | null; ms: number[] } {
  const ms: number[] = [];
  let last = spawnSync('cmd', ['/c', 'exit 0']);
  for (let i = 0; i < runs; i++) {
    const start = Date.now();
    last = shell === 'bash'
      ? spawnSync(GIT_BASH!, ['-c', command], { input: statuslineStdin(), env: { ...env, ...extraEnv }, timeout: 30_000 })
      : spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { input: statuslineStdin(), env: { ...env, ...extraEnv }, timeout: 30_000 });
    ms.push(Date.now() - start);
  }
  return { stdout: last.stdout.toString('utf8'), status: last.status, ms };
}
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

test.describe('one-click setup in the packaged app', () => {
  test.skip(GIT_BASH === null, 'needs Git Bash, as Claude Code does');

  test('the window writes a status line that Git Bash runs in well under the update rate, with no blank first row; it records the quota and wraps the user own', async () => {
    const home = join(dataDir, 'home');
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), `${JSON.stringify({ statusLine: { type: 'command', command: 'cat >/dev/null; echo "mine $((6*7))"' } }, null, 2)}\n`);
    app = await electron.launch({ executablePath: EXE, args: ['--project', project], env });
    page = await app.firstWindow();
    await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
    await expect.poll(async () => (await state()).setup?.items.map((i) => i.status)).toEqual(['missing', 'other', 'not-installed', 'not-installed']);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await state()).setup?.items.map((i) => i.status)).toEqual(['installed', 'wrapped', 'not-installed', 'not-installed']);
    await page.screenshot({ path: join(SHOTS, 'packaged-setup-written.png') });
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    expect(settings.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: EXE, args: ['--hook'], async: true, timeout: 5 }] }]);
    const wrapped: string = settings.statusLine.command;
    expect(wrapped.startsWith(statuslineCommand({ exe: EXE, script: STATUSLINE_JS, shell: 'bash' }, null))).toBe(true);
    await app.close();
    app = undefined;

    await test.step("the wrapped command: the user's own output and exit code, the quota recorded on the way", async () => {
      const r = runStatusline('bash', wrapped, 1);
      expect([r.status, r.stdout]).toEqual([0, 'mine 42\n']);
      const recorded = JSON.parse(readFileSync(join(dataDir, 'statusline-state.json'), 'utf8'));
      expect(recorded).toMatchObject({ model: 'Opus 5.5', rate_limits: { five_hour: { used_percentage: 24 }, seven_day: { used_percentage: 41 } } });
    });

    await test.step('the office own line, in Git Bash and in PowerShell: exactly one line, and fast', async () => {
      const bash = runStatusline('bash', statuslineCommand({ exe: EXE, script: STATUSLINE_JS, shell: 'bash' }, null), 7);
      expect([bash.status, bash.stdout]).toEqual([0, 'Opus 5.5 | 5h 24% | 7d 41%\n']);
      const ps = runStatusline('powershell', statuslineCommand({ exe: EXE, script: STATUSLINE_JS, shell: 'powershell' }, null), 3);
      expect([ps.status, ps.stdout.replace(/\r\n/g, '\n')]).toEqual([0, 'Opus 5.5 | 5h 24% | 7d 41%\n']);
      // Only Windows on PATH, as on a PC with no node: the exe alone runs it.
      const bare = spawnSync(EXE, [STATUSLINE_JS], { input: statuslineStdin(), env: { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', PATH: BARE_PATH, PIXEL_OFFICE_DATA_DIR: dataDir, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000 });
      expect([bare.status, bare.stdout.toString('utf8')]).toEqual([0, 'Opus 5.5 | 5h 24% | 7d 41%\n']);
      const timing = { gitBashMs: bash.ms, powershellMs: ps.ms, gitBashMedian: median(bash.ms), powershellMedian: median(ps.ms) };
      writeFileSync(join(SHOTS, 'statusline-timing.json'), `${JSON.stringify(timing, null, 2)}\n`);
      console.log(`statusline timing ${JSON.stringify(timing)}`);
      // Claude Code updates at most every 300 ms and cancels a run still going; the office's own share must stay far below.
      expect(median(bash.ms)).toBeLessThan(1_000);
    });
  });

  test('--unsetup takes the office out of the isolated home, with a backup, and leaves the rest', () => {
    const home = join(dataDir, 'home');
    mkdirSync(join(home, '.claude'), { recursive: true });
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
    const theirs = { model: 'opus', statusLine: { type: 'command', command: 'echo mine' } };
    const office = { ...theirs, hooks: packagedHookSnippet(EXE).hooks, statusLine: { type: 'command', command: statuslineCommand({ exe: EXE, script: STATUSLINE_JS, shell: 'bash' }, 'echo mine') } };
    writeFileSync(join(home, '.claude', 'settings.json'), `${JSON.stringify(office, null, 2)}\n`);
    writeFileSync(join(home, '.gemini', 'config', 'hooks.json'), `${JSON.stringify({ mine: {}, ...packagedAgyHookSnippet(EXE) }, null, 2)}\n`);
    const out = join(dir, 'unsetup.txt');
    const r = spawnSync(EXE, ['--unsetup', '--out', out], { env, encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(out, 'utf8')).toMatch(/^Pixel Office unsetup\nremoved: hooks, statusline, agy\nbackup: ~\/\.claude\/settings\.json\.pixel-office-backup-\d{8}-\d{6}\nbackup: ~\/\.gemini\/config\/hooks\.json\.pixel-office-backup-\d{8}-\d{6}\n$/);
    expect(JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'))).toEqual(theirs);
    expect(JSON.parse(readFileSync(join(home, '.gemini', 'config', 'hooks.json'), 'utf8'))).toEqual({ mine: {} });
  });

  test('--unsetup with no console, as the uninstaller starts it, exits within seconds, with --out and without', () => {
    const home = join(dataDir, 'home');
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), `${JSON.stringify({ hooks: packagedHookSnippet(EXE).hooks }, null, 2)}\n`);
    const out = join(dir, 'unsetup.txt');
    for (const args of [['--unsetup', '--out', out], ['--unsetup']]) {
      const start = Date.now();
      const r = spawnSync(EXE, args, { env, stdio: 'ignore', timeout: 30_000 });
      const ms = Date.now() - start;
      console.log(`--unsetup ${args.length > 1 ? 'with' : 'without'} --out, stdio ignore: ${ms} ms, exit ${r.status}`);
      expect(r.error, args.join(' ')).toBeUndefined();
      expect(r.status, args.join(' ')).toBe(0);
      expect(ms, args.join(' ')).toBeLessThan(10_000);
    }
    expect(readFileSync(out, 'utf8')).toMatch(/^Pixel Office unsetup\nremoved: hooks\n/);
    expect(JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'))).toEqual({});
  });

  test('--unsetup with no console on a settings file it cannot read exits 1 within seconds and changes nothing', () => {
    const home = join(dataDir, 'home');
    mkdirSync(join(home, '.claude', 'settings.json'), { recursive: true });
    const out = join(dir, 'unsetup.txt');
    const start = Date.now();
    const r = spawnSync(EXE, ['--unsetup', '--out', out], { env, stdio: 'ignore', timeout: 30_000 });
    const ms = Date.now() - start;
    console.log(`--unsetup on an unreadable settings.json, stdio ignore: ${ms} ms, exit ${r.status}`);
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(1);
    expect(ms).toBeLessThan(10_000);
    expect(readFileSync(out, 'utf8')).toBe('Pixel Office unsetup\nremoved: nothing (none of the office settings were there)\nerror: 讀不到 ~/.claude/settings.json（EISDIR），沒有改它\n');
    expect(readdirSync(join(home, '.claude'))).toEqual(['settings.json']);
    expect(readdirSync(join(home, '.claude', 'settings.json'))).toEqual([]);
  });

  test('the installer build carries the uninstall step: never on an update or a silent uninstall, else it asks first, writes its report to a file and says when it failed', () => {
    const nsh = readFileSync(join(ROOT, 'build-resources', 'installer.nsh'), 'utf8');
    expect(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')).toMatch(/^ {2}include: build-resources\/installer\.nsh$/m);
    expect(nsh).toMatch(/!macro customUnInstall\n {2}\$\{ifNot\} \$\{isUpdated\}\n {4}\$\{ifNot\} \$\{Silent\}\n {6}MessageBox MB_YESNO[^\n]*\/SD IDNO IDNO pixelOfficeKeepSettings\n/);
    expect(nsh).toContain(`ExecWait '"$INSTDIR\\\${APP_EXECUTABLE_FILENAME}" --unsetup --out "$PLUGINSDIR\\unsetup.txt"' $0\n`);
    expect(nsh).toMatch(/\n {8}InitPluginsDir\n {8}ClearErrors\n {8}ExecWait [^\n]+\n {8}\$\{if\} \$\{Errors\}\n {8}\$\{orIf\} \$0 != 0\n {10}MessageBox MB_OK[^\n]*沒有拿掉[^\n]*\n {8}\$\{endIf\}\n/);
  });
});
