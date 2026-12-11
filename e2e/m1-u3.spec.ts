import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { displayPath } from '../src/shared/data-paths.ts';
import { findWindowsTerminal, switchTerminalCommand } from '../src/shared/launcher.ts';
import { firstRoomTab } from '../fixtures/terminal-tab.ts';
import { linkExists, terminalPrograms } from '../src/shared/system-exe.ts';

const ROOT = resolve(import.meta.dirname, '..');
const ELECTRON = createRequire(import.meta.url)('electron') as string;

let dir: string;
let dataDir: string;
let record: string;
let env: Record<string, string | undefined>;
let app: ElectronApplication | undefined;

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-e2e-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  // The fake terminal records what the launcher would have started, and where it ran.
  const fake = join(dir, 'fake-terminal.cjs');
  record = join(dir, 'terminal.json');
  writeFileSync(fake, `require('fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ plan: JSON.parse(process.argv[2]), cwd: process.cwd() }));\n`);
  env = { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_TERMINAL: fake };
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('--launch --project opens the terminal in the project, then the office bound to it', async () => {
  const project = join(dir, 'my project; new-tab calc');
  mkdirSync(project);
  app = await electron.launch({ args: ['.', '--launch', '--project', project], cwd: ROOT, env: env as Record<string, string> });
  const page = await app.firstWindow();

  await test.step('the window title names the folder', async () => {
    await page.waitForLoadState('domcontentloaded');
    expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))).toEqual(['Pixel Office: my project; new-tab calc']);
  });

  await test.step('the terminal got the folder intact, as its cwd and as the wt -d argument', async () => {
    await expect.poll(() => existsSync(record)).toBe(true);
    const { plan, cwd } = JSON.parse(readFileSync(record, 'utf8')) as { plan: { file: string; args: string[]; cwd: string }; cwd: string };
    expect(cwd).toBe(project);
    expect(plan).toEqual({ ...switchTerminalCommand({ system: terminalPrograms(), projectDir: project, wtPath: findWindowsTerminal(process.env, linkExists), controller: 'claude', tab: firstRoomTab(project) }), cwd: project });
  });

  await test.step('launcher.json in the isolated userData remembers the project', () => {
    const config = JSON.parse(readFileSync(join(dataDir, 'electron-user-data', 'launcher.json'), 'utf8'));
    // The project's room is pinned too (12/10 第 11 點).
    expect(config).toEqual({ lastProject: project, projects: [project] });
  });
});

test('--doctor --project points STATE.md inside the project (default mode, read-only, no lock)', () => {
  const project = join(dir, 'demo project');
  // Default mode reads ~/.claude: point the home dir at an empty temp folder so the test never sees the real one.
  const fakeHome = join(dir, 'home');
  const homeEnv = { USERPROFILE: fakeHome, HOME: fakeHome, APPDATA: join(fakeHome, 'AppData', 'Roaming') };
  mkdirSync(homeEnv.APPDATA, { recursive: true }); // Electron derives userData from APPDATA and fails if it is missing
  const r = spawnSync(ELECTRON, ['.', '--doctor', '--project', project], { cwd: ROOT, env: { ...process.env, ...homeEnv, PIXEL_OFFICE_DATA_DIR: '' }, encoding: 'utf8', timeout: 60_000 });
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toContain(`path: ${displayPath(join(project, '.ai', 'STATE.md'), fakeHome)}`);
  expect(r.stdout).toContain(`path: ${join('~', '.claude', 'statusline-state.json')}`);
  expect(r.stdout).not.toContain(join(homedir(), '.claude'));
});

test('--launch --project with a missing folder exits 2 and starts nothing', () => {
  const missing = join(dir, 'missing');
  const r = spawnSync(ELECTRON, ['.', '--launch', '--project', missing], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  expect(r.status).toBe(2);
  expect(r.stderr).toContain(`--launch: not a folder: ${displayPath(missing, homedir())}`);
  expect(r.stderr).not.toContain(homedir());
  expect(existsSync(record)).toBe(false);
  expect(existsSync(join(dataDir, 'electron-user-data', 'launcher.json'))).toBe(false);
});

/** Writes the isolated userData's launcher.json, as an earlier launch would have. */
const rememberLast = (folder: string) => {
  mkdirSync(join(dataDir, 'electron-user-data'), { recursive: true });
  writeFileSync(join(dataDir, 'electron-user-data', 'launcher.json'), JSON.stringify({ lastProject: folder }));
};
const titles = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()));

test('--launch with no --project opens the last project straight away: no folder dialog, Claude Code there', async () => {
  const project = join(dir, 'alpha');
  mkdirSync(project);
  rememberLast(project);
  // No pick-folder.txt: had it asked, the isolated stand-in for the dialog would have cancelled and quit.
  app = await electron.launch({ args: ['.', '--launch'], cwd: ROOT, env: env as Record<string, string> });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  expect(await titles()).toEqual(['Pixel Office: alpha']);
  await expect.poll(() => existsSync(record)).toBe(true);
  expect(JSON.parse(readFileSync(record, 'utf8')).cwd).toBe(project);
});

test('--launch --updated (the installer restarting the app after an update) reopens the office on the last project, with no second Claude Code', async () => {
  const project = join(dir, 'alpha');
  mkdirSync(project);
  rememberLast(project);
  app = await electron.launch({ args: ['.', '--launch', '--updated'], cwd: ROOT, env: env as Record<string, string> });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
  expect(await titles()).toEqual(['Pixel Office: alpha']);
  expect(existsSync(record)).toBe(false);
});

test('the first --launch asks for the folder: a cancel quits with nothing started, a pick opens Claude Code there and is remembered', async () => {
  await test.step('cancel (no pick-folder.txt): exit 0, no terminal, nothing remembered', () => {
    const r = spawnSync(ELECTRON, ['.', '--launch'], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(record)).toBe(false);
    expect(existsSync(join(dataDir, 'electron-user-data', 'launcher.json'))).toBe(false);
  });

  await test.step('a pick: the terminal opens in that folder, and launcher.json remembers it', async () => {
    const project = join(dir, 'picked');
    mkdirSync(project);
    writeFileSync(join(dataDir, 'pick-folder.txt'), project);
    app = await electron.launch({ args: ['.', '--launch'], cwd: ROOT, env: env as Record<string, string> });
    await (await app.firstWindow()).waitForLoadState('domcontentloaded');
    expect(await titles()).toEqual(['Pixel Office: picked']);
    await expect.poll(() => existsSync(record)).toBe(true);
    expect(JSON.parse(readFileSync(record, 'utf8')).cwd).toBe(project);
    expect(JSON.parse(readFileSync(join(dataDir, 'electron-user-data', 'launcher.json'), 'utf8'))).toEqual({ lastProject: project, projects: [project] });
  });
});
