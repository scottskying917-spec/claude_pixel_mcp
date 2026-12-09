import { listPackage } from '@electron/asar';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { postToolUse } from '../fixtures/hook-payloads.ts';
import { HOOK_EVENTS, packagedAgyHookSnippet } from '../src/shared/hook-snippet.ts';
import { findWindowsTerminal, switchTerminalCommand } from '../src/shared/launcher.ts';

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

const linkExists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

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
  expect(files).toContain('/dist-electron/main/index.js');
  expect(files).toContain('/dist/index.html');
  expect(files).toContain('/dist/sfx/find-me.wav');
  expect(files).toContain('/dist/sprites/manifest.json');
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
    const plan = { ...switchTerminalCommand({ projectDir: project, wtPath: findWindowsTerminal(process.env, linkExists), controller: 'claude' }), cwd: project };
    expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual({ plan, cwd: project });
    expect(JSON.parse(readFileSync(join(dataDir, 'electron-user-data', 'launcher.json'), 'utf8'))).toEqual({ lastProject: project });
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
  // A broken payload is lost, never an error Claude Code would show.
  expect(spawnSync(EXE, ['--hook'], { input: 'not json', env: hookEnv, timeout: 30_000 }).status).toBe(0);
  expect(eventLines()).toHaveLength(before + 1);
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
  expect(report.match(/^\[ok\] /gm)).toHaveLength(5);
  expect(report).toContain('all sources ok');
  expect(existsSync(snippetFile())).toBe(false);
});
