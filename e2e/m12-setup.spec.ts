import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HOOK_EVENTS, packagedAgyHookSnippet } from '../src/shared/hook-snippet.ts';
import { encodeWrap, findGitBash } from '../src/shared/statusline.ts';
import type { OfficeStateDump } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const ELECTRON = createRequire(import.meta.url)('electron') as string;
const SHOTS = join(ROOT, 'test-results', 'm12-setup');
const STATUSLINE_JS = join(ROOT, 'dist-electron', 'hook', 'pixel-statusline.js');

/** The user's own: a hook and a status line the setup must leave exactly as they are, and a key order to keep. */
const THEIR_HOOK = { type: 'command', command: 'C:\\tools\\notify.exe', args: ['--done'] };
const THEIR_LINE = { type: 'command', command: 'python ~/.claude/statusline.py', padding: 0 };
const THEIRS = { model: 'opus', hooks: { Stop: [{ matcher: '', hooks: [THEIR_HOOK] }] }, statusLine: THEIR_LINE, permissions: { allow: ['Bash(npm test)'] } };
const THEIRS_TEXT = `${JSON.stringify(THEIRS, null, 2)}\n`;

let dir: string;
let dataDir: string;
let home: string;
let exe: string;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-setup-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  // The isolated home: Claude Code has run here and agy is installed, nothing set up yet.
  home = join(dataDir, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(join(home, '.gemini'), { recursive: true });
  writeFileSync(settingsFile(), THEIRS_TEXT);
  exe = join(dir, 'Programs', 'Pixel Office', 'Pixel Office.exe');
  mkdirSync(SHOTS, { recursive: true });
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const settingsFile = () => join(home, '.claude', 'settings.json');
const agyFile = () => join(home, '.gemini', 'config', 'hooks.json');
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const backups = (folder: string) => readdirSync(folder).filter((f) => f.includes('.pixel-office-backup-'));

/** An isolated office whose setup names `installed` as the exe (a source run's electron.exe is not one it recognises). */
async function open(installed = exe): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_FAKE_EXE: installed } });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
}
async function close(): Promise<void> {
  await app?.close();
  app = undefined;
}

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const setup = async () => (await state()).setup;
const lines = () => page.locator('#setup-window > div').allTextContents();
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
async function key(name: string): Promise<void> {
  await page.keyboard.press(name);
  await page.waitForTimeout(60);
}

test('M12 a first start opens the setup by itself; it asks twice, writes only the office own entries, backs up, and stays shut once closed', async () => {
  await open();

  await test.step('it opens by itself with what needs doing checked, and the player cannot walk under it', async () => {
    await expect.poll(async () => (await setup())?.step).toBe('items');
    expect((await setup())!.items.map((i) => [i.id, i.status, i.checked])).toEqual([
      ['hooks', 'missing', true],
      ['statusline', 'other', true],
      ['agy', 'missing', true],
      ['codex', 'not-installed', false],
    ]);
    const text = await lines();
    expect(text.slice(0, 2)).toEqual(['模型 hook 設定', '讓辦公室看得到 Claude Code、agy 和 Codex 在做什麼。寫入前會先備份，只加辦公室自己的設定。']);
    expect(text[2]).toBe('▶ [x] Claude Code hook：未設定 → 加入 9 個事件到 ~/.claude/settings.json');
    expect(text[3]).toBe('  [x] Claude Code 狀態列：你的狀態列沒有記錄額度 → 包起來：照樣顯示原本的內容，並記錄額度');
    expect(text.at(-1)).toBe('↑↓ 選擇 · 空白鍵 勾選 · Enter 執行 · Esc 關閉');
    // Every row is one line inside the window.
    const fits = await page.locator('#setup-window').evaluate((box) => ({ right: box.getBoundingClientRect().right, bottom: box.getBoundingClientRect().bottom, width: window.innerWidth, height: window.innerHeight, spill: [...box.children].some((c) => c.scrollWidth > c.clientWidth) }));
    expect(fits.right <= fits.width && fits.bottom <= fits.height && !fits.spill, JSON.stringify(fits)).toBe(true);
    const tile = (await state()).player.tile;
    await key('ArrowUp');
    expect((await state()).player.tile).toEqual(tile);
    await shot('01-opens-by-itself');
  });

  await test.step('Space unchecks agy; Enter lists the one file it will change and writes nothing yet', async () => {
    await key('ArrowDown');
    await key('ArrowDown');
    await key('Space');
    expect((await setup())!.items.map((i) => i.checked)).toEqual([true, true, false, false]);
    await key('Enter');
    expect(await setup()).toMatchObject({ step: 'confirm', op: 'install', files: ['~/.claude/settings.json（Claude Code hook、Claude Code 狀態列）'] });
    expect(readFileSync(settingsFile(), 'utf8')).toBe(THEIRS_TEXT);
    // The status line is written for the shell Claude Code will run it in, and the step says which.
    const shell = findGitBash(process.env, existsSync) === null ? 'PowerShell' : 'Git Bash';
    expect((await lines()).slice(-2)).toEqual([`狀態列會用 ${shell} 執行（Claude Code 會用的 shell）`, 'Enter 確定寫入 · Esc 返回']);
    await shot('02-confirm');
  });

  await test.step('the second Enter writes: the office hook on every event, their hook and keys kept, their status line wrapped; a backup of the original', async () => {
    await key('Enter');
    await expect.poll(async () => (await setup())?.changed).toEqual(['hooks', 'statusline']);
    const settings = readJson(settingsFile());
    expect(Object.keys(settings)).toEqual(['model', 'hooks', 'statusLine', 'permissions']);
    expect(settings.permissions).toEqual(THEIRS.permissions);
    for (const event of HOOK_EVENTS) expect(settings.hooks[event].at(-1), event).toEqual({ hooks: [{ type: 'command', command: exe, args: ['--hook'], async: true, timeout: 5 }] });
    expect(settings.hooks.Stop[0]).toEqual(THEIRS.hooks.Stop[0]);
    expect(settings.statusLine.padding).toBe(0);
    expect(settings.statusLine.command).toContain(`--wrap ${encodeWrap(THEIR_LINE.command)}`);
    const [backup] = backups(join(home, '.claude'));
    expect(readFileSync(join(home, '.claude', backup), 'utf8')).toBe(THEIRS_TEXT);
    expect(existsSync(agyFile())).toBe(false);
    const text = await lines();
    expect(text).toContain('已寫入：Claude Code hook、Claude Code 狀態列');
    expect(text).toContain(`備份：~/.claude/${backup}`);
    expect(text).toContain('重新開 Claude Code／agy／Codex 之後生效');
    expect((await setup())!.items.map((i) => [i.status, i.checked])).toEqual([['installed', false], ['wrapped', false], ['missing', true], ['not-installed', false]]);
    await shot('03-written');
  });

  await test.step('Esc closes it, and the next start does not open it again', async () => {
    await key('Escape');
    expect(await setup()).toBeNull();
    expect(readJson(join(dataDir, 'setup.json'))).toEqual({ dismissed: 'hooks:installed,statusline:wrapped,agy:missing,codex:not-installed' });
    await close();
    await open();
    await page.waitForTimeout(1_000);
    expect(await setup()).toBeNull();
  });

  await test.step('after the install folder moves, it opens again, shows the old path, and moves the entries in place', async () => {
    await close();
    const moved = join(dir, 'Moved', 'Pixel Office', 'Pixel Office.exe');
    await open(moved);
    await expect.poll(async () => (await setup())?.items.map((i) => i.status)).toEqual(['stale', 'stale', 'missing', 'not-installed']);
    expect((await lines())[2]).toBe('▶ [x] Claude Code hook：和現在的安裝不一致 → 改成現在的寫法');
    await key('Enter');
    await key('Enter');
    await expect.poll(async () => (await setup())?.items.map((i) => i.status)).toEqual(['installed', 'wrapped', 'installed', 'not-installed']);
    const settings = readJson(settingsFile());
    for (const event of HOOK_EVENTS) expect(settings.hooks[event].filter((g: { hooks: { command: string }[] }) => g.hooks[0].command.endsWith('Pixel Office.exe')), event).toEqual([{ hooks: [{ type: 'command', command: moved, args: ['--hook'], async: true, timeout: 5 }] }]);
    expect(readJson(agyFile())).toEqual(packagedAgyHookSnippet(moved));
    await shot('04-moved');
  });
});

test('M12 the menu opens the setup; 全部拿掉 asks, then puts back the settings exactly as they were', async () => {
  writeFileSync(join(dataDir, 'setup.json'), JSON.stringify({ dismissed: 'hooks:missing,statusline:other,agy:missing,codex:not-installed' }));
  await open();
  await page.waitForTimeout(1_000);
  expect(await setup()).toBeNull();

  await test.step('M, then 模型 hook 設定 on the home step', async () => {
    await key('m');
    await expect.poll(async () => (await state()).modelMenu?.step).toBe('home');
    await key('ArrowUp');
    await key('ArrowUp');
    expect((await state()).modelMenu).toMatchObject({ homeItem: 'setup' });
    await key('Enter');
    await expect.poll(async () => (await setup())?.step).toBe('items');
    expect((await state()).modelMenu?.open).toBe(false);
  });

  await test.step('install everything, then 全部拿掉: the confirm step lists both files; afterwards both are as before', async () => {
    await key('Enter');
    await key('Enter');
    await expect.poll(async () => (await setup())?.items.map((i) => i.status)).toEqual(['installed', 'wrapped', 'installed', 'not-installed']);
    for (let i = 0; i < 5; i++) await key('ArrowDown');
    expect((await setup())!.row).toBe('remove');
    await key('Enter');
    expect(await setup()).toMatchObject({ step: 'confirm', op: 'remove', files: ['~/.claude/settings.json（Claude Code hook、Claude Code 狀態列）', '~/.gemini/config/hooks.json（agy hook）'] });
    await shot('05-remove-confirm');
    await key('Enter');
    await expect.poll(async () => (await setup())?.items.map((i) => i.status)).toEqual(['missing', 'other', 'missing', 'not-installed']);
    expect(readFileSync(settingsFile(), 'utf8')).toBe(THEIRS_TEXT);
    expect(readJson(agyFile())).toEqual({});
    expect((await lines())).toContain('已拿掉：Claude Code hook、Claude Code 狀態列、agy hook');
    await shot('06-removed');
  });
});

test('M12 the status line script records the quota where the office reads it, and Opus shows it', async () => {
  await open();
  await key('Escape');
  const resets = Math.floor(Date.now() / 1000) + 3600;
  const stdin = JSON.stringify({ model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' }, rate_limits: { five_hour: { used_percentage: 24, resets_at: resets }, seven_day: { used_percentage: 41, resets_at: resets + 86400 } } });
  // As the written command runs it: this exe as node on the built script.
  const r = spawnSync(ELECTRON, [STATUSLINE_JS], { input: stdin, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8', timeout: 30_000 });
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toBe('Opus 5.5 | 5h 24% | 7d 41%\n');
  await expect.poll(async () => (await state()).creatures.find((c) => c.id === 'opus')).toMatchObject({ quotaColor: 'normal', remainingPct: 59 });
  const wrapped = spawnSync(ELECTRON, [STATUSLINE_JS, '--shell', 'powershell', '--wrap', encodeWrap("Write-Output 'mine'; exit 3")], { input: stdin, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8', timeout: 30_000 });
  expect([wrapped.status, wrapped.stdout.trim()]).toEqual([3, 'mine']);
});

test('M12 --unsetup takes the office out with a backup and prints what it did; --dump-state never opens the setup', async () => {
  await open();
  await key('Enter');
  await key('Enter');
  await expect.poll(async () => (await setup())?.items.map((i) => i.status)).toEqual(['installed', 'wrapped', 'installed', 'not-installed']);
  await close();

  const dump = spawnSync(ELECTRON, ['.', '--dump-state'], { cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_FAKE_EXE: join(dir, 'Elsewhere', 'Pixel Office.exe') }, encoding: 'utf8', timeout: 60_000 });
  expect(dump.status, dump.stderr).toBe(0);
  expect(JSON.parse(dump.stdout.slice(dump.stdout.indexOf('{'))).office.setup).toBeNull();

  const before = backups(join(home, '.claude')).length;
  const r = spawnSync(ELECTRON, ['.', '--unsetup'], { cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_FAKE_EXE: exe }, encoding: 'utf8', timeout: 60_000 });
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toContain('removed: hooks, statusline, agy');
  expect(r.stdout).toMatch(/backup: ~\/\.claude\/settings\.json\.pixel-office-backup-\d{8}-\d{6}/);
  expect(readFileSync(settingsFile(), 'utf8')).toBe(THEIRS_TEXT);
  expect(readJson(agyFile())).toEqual({});
  expect(backups(join(home, '.claude'))).toHaveLength(before + 1);
  // Again: nothing of the office's is left, nothing is written.
  const again = spawnSync(ELECTRON, ['.', '--unsetup'], { cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir }, encoding: 'utf8', timeout: 60_000 });
  expect(again.status).toBe(0);
  expect(again.stdout).toContain('removed: nothing');
  expect(backups(join(home, '.claude'))).toHaveLength(before + 1);
});

test('M12 --unsetup on a settings file it cannot read fails fast with exit 1 and changes nothing', () => {
  rmSync(settingsFile());
  mkdirSync(settingsFile());
  mkdirSync(join(home, '.gemini', 'config'));
  const agyText = `${JSON.stringify({ mine: {} }, null, 2)}\n`;
  writeFileSync(agyFile(), agyText);
  const start = Date.now();
  const r = spawnSync(ELECTRON, ['.', '--unsetup'], { cwd: ROOT, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: dataDir, PIXEL_OFFICE_FAKE_EXE: exe }, encoding: 'utf8', timeout: 60_000 });
  expect(r.error).toBeUndefined();
  expect(Date.now() - start).toBeLessThan(15_000);
  expect(r.status, r.stderr).toBe(1);
  expect(r.stdout).toContain('removed: nothing');
  expect(r.stdout).toContain('error: 讀不到 ~/.claude/settings.json（EISDIR），沒有改它');
  expect(readdirSync(settingsFile())).toEqual([]);
  expect(readFileSync(agyFile(), 'utf8')).toBe(agyText);
  expect(backups(join(home, '.claude'))).toEqual([]);
});
