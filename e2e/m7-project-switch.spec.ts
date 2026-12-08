import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SHOTS = join(ROOT, 'test-results', 'm7-project-switch');

let dir: string;
let dataDir: string;
let alpha: string;
let beta: string;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-switch-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  alpha = join(dir, 'alpha');
  beta = join(dir, 'beta');
  mkdirSync(alpha);
  mkdirSync(beta);
  mkdirSync(SHOTS, { recursive: true });
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const hud = () => page.locator('#project-hud');
const relaunches = () => join(dataDir, 'relaunches.jsonl');
const relaunchLines = (): string[][] => (existsSync(relaunches()) ? readFileSync(relaunches(), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]) : []);
const launcherConfig = () => join(dataDir, 'electron-user-data', 'launcher.json');
/** The isolated stand-in for the folder dialog: the folder it would return, or none (a cancel). */
const pickNext = (folder: string | null) => (folder === null ? rmSync(join(dataDir, 'pick-folder.txt'), { force: true }) : writeFileSync(join(dataDir, 'pick-folder.txt'), folder));
/** Main has answered every click so far: a round trip through the same IPC queue. */
const settled = () => page.evaluate(() => window.pixelApi.listFindMe());

test('M7 a click on the project name switches the project: the folder is asked, remembered, and the app restarts there', async () => {
  app = await electron.launch({ args: ['.', '--project', alpha], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
  await expect(hud()).toHaveText('專案：alpha');

  await test.step('a cancel changes nothing: no restart, nothing remembered', async () => {
    pickNext(null);
    await hud().click();
    await settled();
    expect(relaunchLines()).toEqual([]);
    expect(existsSync(launcherConfig())).toBe(false);
  });

  await test.step('the same folder again changes nothing', async () => {
    pickNext(alpha);
    await hud().click();
    await settled();
    expect(relaunchLines()).toEqual([]);
  });

  await test.step('with a window open the click waits for it: nothing is asked', async () => {
    pickNext(beta);
    await page.keyboard.press('m');
    await expect.poll(async () => (await page.evaluate(() => window.__pixelOffice.state())).modelMenu?.open ?? false).toBe(true);
    await hud().click({ force: true });
    await settled();
    expect(relaunchLines()).toEqual([]);
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await page.evaluate(() => window.__pixelOffice.state())).modelMenu?.open ?? false).toBe(false);
  });

  await test.step('the same folder spelled another way (case, trailing separator) changes nothing (Neon review)', async () => {
    pickNext(`${alpha.toUpperCase()}\\`);
    await hud().click();
    await settled();
    expect(relaunchLines()).toEqual([]);
  });

  await test.step('a new folder: remembered, and the restart launches there with no trace of the old --project', async () => {
    pickNext(beta);
    await hud().hover();
    await page.screenshot({ path: join(SHOTS, 'hud-hover.png') });
    await hud().click();
    await expect.poll(() => relaunchLines().length).toBe(1);
    const [args] = relaunchLines();
    expect(args.slice(-3)).toEqual(['--launch', '--project', beta]);
    expect(args).not.toContain(alpha);
    expect(args.filter((a) => a === '--project')).toHaveLength(1);
    expect(JSON.parse(readFileSync(launcherConfig(), 'utf8'))).toEqual({ lastProject: beta });
  });
});

test('M7 main refuses a project switch while an update downloads, even asked directly (Neon review)', async () => {
  // A slow fake download, so it is still downloading while the switch is asked for.
  writeFileSync(join(dataDir, 'fake-update.json'), JSON.stringify({ version: '0.2.1', stepMs: 60_000 }));
  app = await electron.launch({ args: ['.', '--project', alpha], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().update.phase === 'available');
  await page.locator('#update-banner').click();
  await page.waitForFunction(() => window.__pixelOffice.state().update.phase === 'downloading');
  pickNext(beta);
  // Past the renderer, which ignores the click on the name while it downloads: main must say no on its own.
  expect(await page.evaluate(() => window.pixelApi.switchProject())).toBe(false);
  await settled();
  expect(relaunchLines()).toEqual([]);
  expect(existsSync(launcherConfig())).toBe(false);
});
