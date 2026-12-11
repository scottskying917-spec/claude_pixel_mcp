import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { displayPath } from '../src/shared/data-paths.ts';
import { OFFICE_ROWS, parseOffice } from '../src/shared/office.ts';
import type { OfficeStateDump } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const ELECTRON = createRequire(import.meta.url)('electron') as string;
const office = parseOffice(OFFICE_ROWS);

let dir: string;
let dataDir: string;
let app: ElectronApplication | undefined;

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

const launch = (args: string[]) => electron.launch({ args: ['.', ...args], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir } });

/** Runs the app once, the way a terminal would, against `data`. */
function run(args: string[], data = dataDir) {
  const r = spawnSync(ELECTRON, ['.', ...args], { cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: data }, encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function emit(args: string[]): void {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'emit.ts'), ...args], { env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

const summaryOf = (doctor: string, id: string) => doctor.match(new RegExp(`\\] ${id}\\n(?:.*\\n){2}\\s+summary: (.*)`))?.[1];

test.describe('--doctor', () => {
  test('reads every fixture source, shows only paths inside the data dir, exits 0', () => {
    const { code, stdout } = run(['--doctor']);
    expect(code).toBe(0);
    expect(stdout).toContain('mode: isolated');
    // The five sources, and the CLI formats (12/11).
    expect(stdout.match(/^\[ok\] /gm)).toHaveLength(6);
    expect(stdout).toContain('[ok] cli-format');
    expect(stdout).toContain('all sources ok');
    const shown = displayPath(dataDir, homedir());
    const paths = [...stdout.matchAll(/^ {2}path: (.*)$/gm)].map((m) => m[1]);
    // drift.jsonl's too, which need not exist.
    expect(paths).toHaveLength(6);
    for (const path of paths) expect(path.startsWith(shown)).toBe(true);
    expect(stdout).not.toContain(homedir());
  });

  test('a data dir that does not exist is fatal', () => {
    const { code, stdout, stderr } = run(['--doctor'], join(dir, 'missing'));
    expect(code).toBe(2);
    expect(stdout.trim()).toBe('');
    expect(stderr).toContain(`PIXEL_OFFICE_DATA_DIR does not exist: ${displayPath(join(dir, 'missing'), homedir())}`);
  });

  test('a flag without its value, or an --out file it cannot write, fails at once', () => {
    for (const args of [['--doctor', '--out'], ['--doctor', '--project', '--out', join(dir, 'x.txt')]]) {
      const r = run(args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.stderr, args.join(' ')).toMatch(/--(out|project) needs a value/);
    }
    const r = run(['--doctor', '--out', dataDir]); // a directory, not a file
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('cannot write --out file');
    expect(r.stderr).not.toContain(homedir());
  });

  test('a corrupt JSON file is a warning, not a failure', () => {
    writeFileSync(join(dataDir, 'agy-usage.json'), '{"status": "SUCC');
    const { code, stdout } = run(['--doctor']);
    expect(code).toBe(0);
    expect(stdout).toContain('[warn] agyUsage');
    expect(summaryOf(stdout, 'agyUsage')).toMatch(/not JSON/);
    expect(stdout).toContain('1 warning(s)');
  });

  test('sees what emit writes', () => {
    emit(['quota', '--model', 'neon', '--remaining', '0']);
    emit(['notify', '--model', 'opus', '--summary', '任務完成']);
    const { stdout } = run(['--doctor']);
    expect(summaryOf(stdout, 'agyUsage')).toMatch(/^Neon\/Hydrogen 0% remaining/);
    expect(summaryOf(stdout, 'events')).toMatch(/^6 lines, 0 unparsable/);
  });
});

test('--dump-state prints the office from a hidden window and exits 0', async () => {
  const running = (app = await launch(['--dump-state']));
  const child = running.process();
  let stdout = '';
  child.stdout!.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  const exited = new Promise<number | null>((done) => child.once('exit', done));

  await running.firstWindow();
  expect(await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()))).toEqual([false]);

  expect(await exited).toBe(0);
  const dump = JSON.parse(stdout) as { office: OfficeStateDump; dataDir: string; mode: string };
  expect(dump.mode).toBe('isolated');
  expect(dump.dataDir).toBe(displayPath(dataDir, homedir()));
  expect(dump.office.player).toEqual({ tile: office.spawn, facing: 'down', moving: false, frame: 0, route: null });
  expect(dump.office.creatures.map((c) => c.id).sort()).toEqual(['grok', 'hydrogen', 'neon', 'opus', 'sonnet']);
});

test('keys never walk the player while another window has focus', async () => {
  const running = (app = await launch([]));
  const page = await running.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined);
  const tile = async () => (await page.evaluate(() => window.__pixelOffice.state())).player.tile;
  const press = async (key: string) => {
    await page.keyboard.press(key);
    await page.waitForTimeout(400);
  };

  await test.step('(a) no arrow key is a global shortcut', async () => {
    const registered = await running.evaluate(({ globalShortcut }) => ['Up', 'Down', 'Left', 'Right'].filter((k) => globalShortcut.isRegistered(k)));
    expect(registered).toEqual([]);
  });

  await test.step('(b) a key sent while another window has focus is ignored', async () => {
    const start = await tile();
    await running.evaluate(({ BrowserWindow }) => new BrowserWindow({ width: 200, height: 200, title: 'other' }).focus());
    await page.waitForFunction(() => !window.pixelApi.isWindowFocused());
    // The office's title names its room's project, `Pixel Office: <name>` (12/10 第 11 點).
    expect(await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.getTitle() !== 'other').map((w) => w.isFocused()))).toEqual([false]);
    await press('ArrowUp');
    await press('ArrowLeft');
    expect(await tile()).toEqual(start);

    // The same key walks once the office has focus again, so the check above is not vacuous.
    await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith('Pixel Office'))!.focus());
    await page.waitForFunction(() => window.pixelApi.isWindowFocused());
    await press('ArrowUp');
    expect(await tile()).toEqual({ x: start.x, y: start.y - 1 });
  });

  await test.step('(c) a key held while another window takes focus stops walking', async () => {
    const start = await tile();
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction((x) => window.__pixelOffice.state().player.tile.x > x, start.x);
    await running.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'other')!.focus());
    await page.waitForFunction(() => !window.pixelApi.isWindowFocused());
    await page.waitForTimeout(400); // let the step under way finish
    const stopped = await tile();
    await page.waitForTimeout(800); // four more steps' worth of time while the key is still down
    expect(await tile()).toEqual(stopped);
    expect((await page.evaluate(() => window.__pixelOffice.state())).player.moving).toBe(false);
    await page.keyboard.up('ArrowRight');
  });
});
