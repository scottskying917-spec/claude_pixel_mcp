/**
 * 12/10 第 6 點: Codex as the controller. The one-click setup installs the office's hook into the isolated home's
 * `.codex/hooks.json` next to the user's own entry, and Codex's events, recorded through the hook with `--codex`, put
 * the controller seat to work and bring it to the player when a turn ends. Never the real `~/.codex`, never the real codex.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CODEX_MODEL, codexPreToolUse, codexPatch, codexPrompt, codexStop } from '../fixtures/codex-hook-payloads.ts';
import { DEMO_HOME, FAKE_KEY } from '../fixtures/hook-payloads.ts';
import { parsePixelEvent } from '../src/shared/formats.ts';
import { CODEX_HOOK_EVENTS } from '../src/shared/hook-snippet.ts';
import { OFFICE_ROWS, TILE_SIZE, parseOffice } from '../src/shared/office.ts';
import type { CreatureDump, OfficeStateDump } from '../src/shared/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const HOOK = join(ROOT, 'dist-electron', 'hook', 'pixel-hook.js');
const SHOTS = join(ROOT, 'test-results', 'm16-codex');
const VISIT_TIMEOUT = 15_000;
const office = parseOffice(OFFICE_ROWS);
const ZOOM = 3;
const UNTRUSTED = '看進度：到 Codex 輸入 /hooks 信任辦公室的 hook';
const NO_HOOK = '看進度：用模型 hook 設定裝好，再 /hooks 信任';

/** Shaped like a real user's file: Codex's import of a Claude Code PreToolUse hook, which must survive as it is. */
const USERS = { hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `"C:/Python/python.exe" -I 'C:\\Users\\demo\\.codex\\hooks\\block.py'`, timeout: 10 }] }] } };
const USERS_TEXT = `${JSON.stringify(USERS, null, 2)}\n`;
const TRUST = '到 Codex 裡輸入 /hooks，把 Pixel Office 的 hook 設成信任（Codex 規定新的 hook 要先信任才會執行）';

let dir: string;
let dataDir: string;
let home: string;
let app: ElectronApplication | undefined;
let page: Page;

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-codex-'));
  dataDir = join(dir, 'data');
  cpSync(join(ROOT, 'fixtures', 'demo-data'), dataDir, { recursive: true });
  home = join(dataDir, 'home');
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const state = (): Promise<OfficeStateDump> => page.evaluate(() => window.__pixelOffice.state());
const creature = async (id: 'opus'): Promise<CreatureDump> => (await state()).creatures.find((c) => c.id === id)!;
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const codexFile = () => join(home, '.codex', 'hooks.json');
const shimFile = () => join(dataDir, 'pixel-office-codex-hook.cmd');
const cardLines = () => page.locator('#inspect-popup div').allTextContents();
/**
 * A click on the controller's desk: the player walks in front of it and its card opens. Clicked again while the player
 * stands still with no card: a click that lands before the scene takes input is lost.
 */
async function openControllerCard(): Promise<void> {
  const click = () => page.mouse.click((office.seats.opus.x + 0.5) * TILE_SIZE * ZOOM, (office.seats.opus.y + 0.5) * TILE_SIZE * ZOOM);
  await expect
    .poll(
      async () => {
        const now = await state();
        if (now.popup?.id === 'opus') return true;
        if (!now.player.moving && now.player.route === null) await click();
        return false;
      },
      { timeout: 20_000, intervals: [1_000] },
    )
    .toBe(true);
}

async function open(env: Record<string, string> = {}): Promise<void> {
  app = await electron.launch({ args: ['.'], cwd: ROOT, env: { ...(process.env as Record<string, string>), PIXEL_OFFICE_DATA_DIR: dataDir, ...env } });
  await app.evaluate(({ Notification }) => {
    Notification.prototype.show = () => undefined;
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => window.__pixelOffice !== undefined && window.__pixelOffice.state().snapshotSeq > 0);
}
async function key(name: string): Promise<void> {
  await page.keyboard.press(name);
  await page.waitForTimeout(60);
}

/** The hook as Codex runs it through the shim, in a source checkout: the demo home, and no CLAUDECODE. */
function hook(payload: object, claude = false): void {
  const env = { ...process.env, USERPROFILE: DEMO_HOME, HOME: DEMO_HOME, PIXEL_OFFICE_DATA_DIR: dataDir, CLAUDECODE: claude ? '1' : '' };
  const r = spawnSync(process.execPath, [HOOK, '--codex'], { input: JSON.stringify(payload), env, encoding: 'utf8', timeout: 15_000 });
  expect(r).toMatchObject({ status: 0, stdout: '', stderr: '' });
}

test("M16 the setup installs the Codex hook into the home's .codex next to the user's own entry, says to trust it with /hooks, and 全部拿掉 puts the file back", async () => {
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(codexFile(), USERS_TEXT);
  // Codex is the controller, so its card says where the hook stands.
  mkdirSync(join(dataDir, 'electron-user-data'), { recursive: true });
  writeFileSync(join(dataDir, 'electron-user-data', 'controller.json'), JSON.stringify({ controller: 'codex' }));
  const exe = join(dir, 'Programs', 'Pixel Office', 'Pixel Office.exe');
  await open({ PIXEL_OFFICE_FAKE_EXE: exe });
  const lines = () => page.locator('#setup-window > div').allTextContents();

  await test.step('it opens by itself: Codex is installed and has no office hook, so its row is checked', async () => {
    await expect.poll(async () => (await state()).setup?.step).toBe('items');
    expect((await state()).setup!.items.map((i) => [i.id, i.status, i.checked])).toEqual([
      ['hooks', 'not-installed', false],
      ['statusline', 'not-installed', false],
      ['agy', 'not-installed', false],
      ['codex', 'missing', true],
    ]);
    expect(await lines()).toContain('  [x] Codex hook：未設定 → 加入 9 個事件到 ~/.codex/hooks.json');
    expect(await lines()).not.toContain(TRUST);
    await shot('01-codex-row');
  });

  await test.step('Enter lists the Codex file only and writes nothing yet', async () => {
    await key('Enter');
    expect(await (await state()).setup).toMatchObject({ step: 'confirm', op: 'install', files: ['~/.codex/hooks.json（Codex hook）'] });
    expect(readFileSync(codexFile(), 'utf8')).toBe(USERS_TEXT);
    expect(existsSync(shimFile())).toBe(false);
  });

  await test.step("the second Enter writes the shim and the hooks, keeps the user's entry first, backs the file up, and shows the /hooks line", async () => {
    await key('Enter');
    await expect.poll(async () => (await state()).setup?.changed).toEqual(['codex']);
    expect(readFileSync(shimFile(), 'utf8')).toBe(`@"${exe}" --hook --codex\r\n`);
    const hooks = JSON.parse(readFileSync(codexFile(), 'utf8')).hooks;
    expect(Object.keys(hooks)).toEqual(['PreToolUse', ...CODEX_HOOK_EVENTS.filter((e) => e !== 'PreToolUse')]);
    expect(hooks.PreToolUse).toEqual([USERS.hooks.PreToolUse[0], { matcher: '.*', hooks: [{ type: 'command', command: shimFile(), timeout: 5, async: true }] }]);
    expect(hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: shimFile(), timeout: 5, async: true }] }]);
    expect(hooks.SessionEnd).toEqual([{ hooks: [{ type: 'command', command: shimFile(), timeout: 3 }] }]);
    const backups = readdirSync(join(home, '.codex')).filter((f) => f.includes('.pixel-office-backup-'));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(home, '.codex', backups[0]), 'utf8')).toBe(USERS_TEXT);
    const text = await lines();
    expect(text).toContain('已寫入：Codex hook');
    expect(text).toContain('重新開 Claude Code／agy／Codex 之後生效');
    expect(text).toContain(TRUST);
    await shot('02-codex-written');
  });

  await test.step("Codex's card: installed with no event yet says to trust it in /hooks; its first event takes the line away", async () => {
    await key('Escape');
    await expect.poll(async () => (await state()).setup).toBeNull();
    await openControllerCard();
    await expect.poll(cardLines, { timeout: 15_000 }).toContain(UNTRUSTED);
    expect(await cardLines()).not.toContain(NO_HOOK);
    await shot('03-card-trust');
    hook(codexPrompt());
    await expect.poll(async () => (await creature('opus')).state, { timeout: 10_000 }).toBe('working');
    await expect.poll(cardLines).not.toContain(UNTRUSTED);
    // Back to the setup through the menu.
    await key('m');
    await key('ArrowUp');
    await key('ArrowUp');
    await expect.poll(async () => (await state()).modelMenu?.homeItem).toBe('setup');
    await key('Enter');
    await expect.poll(async () => (await state()).setup?.step).toBe('items');
  });

  await test.step('全部拿掉 asks, then puts the user file back byte for byte and deletes the shim', async () => {
    for (let i = 0; i < 8 && (await state()).setup?.row !== 'remove'; i++) await key('ArrowDown');
    await key('Enter');
    expect((await state()).setup).toMatchObject({ step: 'confirm', op: 'remove', files: ['~/.codex/hooks.json（Codex hook）'] });
    await key('Enter');
    await expect.poll(async () => (await state()).setup?.items.at(-1)?.status).toBe('missing');
    expect(readFileSync(codexFile(), 'utf8')).toBe(USERS_TEXT);
    expect(existsSync(shimFile())).toBe(false);
    await shot('04-codex-removed');
  });
});

test("M16 Codex's own events, recorded with --codex, work at the controller's seat, and its Stop brings it to the player with 「AI 找我」", async () => {
  mkdirSync(join(dataDir, 'electron-user-data'), { recursive: true });
  writeFileSync(join(dataDir, 'electron-user-data', 'controller.json'), JSON.stringify({ controller: 'codex' }));
  await open();
  expect((await state()).controller).toBe('codex');
  const before = readFileSync(join(dataDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).length;

  await test.step("with no Codex hook installed, Codex's card says to install it from the one-click setup, on one line with no ellipsis", async () => {
    await openControllerCard();
    await expect.poll(cardLines, { timeout: 15_000 }).toContain(NO_HOOK);
    const line = page.locator('#inspect-popup div').filter({ hasText: NO_HOOK });
    expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  await test.step("the prompt and a patch put the controller seat, in Codex's look, to work", async () => {
    hook(codexPrompt());
    await expect.poll(() => creature('opus'), { timeout: 10_000 }).toMatchObject({ look: 'codex', state: 'working', task: '思考中' });
    hook(codexPreToolUse('apply_patch', codexPatch(), 'call-patch-1'));
    await expect.poll(() => creature('opus'), { timeout: 10_000 }).toMatchObject({ state: 'working', task: '修改檔案' });
    await shot('05-codex-working');
  });

  await test.step('a Codex run that Claude Code started (CLAUDECODE=1) records nothing', async () => {
    hook(codexStop(), true);
    await page.waitForTimeout(500);
    expect(readFileSync(join(dataDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean)).toHaveLength(before + 2);
    expect((await creature('opus')).state).toBe('working');
  });

  await test.step('its Stop: the seat waits for a reply, walks to the player and says 找你！, with a toast and the log row', async () => {
    hook(codexStop());
    await expect.poll(async () => (await creature('opus')).visit, { timeout: VISIT_TIMEOUT }).toBe('talking');
    expect(await creature('opus')).toMatchObject({ look: 'codex', state: 'waiting_user', bubble: '!', speech: '找你！' });
    expect((await state()).notifications).toMatchObject({ tier1: 1, toast: 1 });
    await shot('06-codex-stop-visit');
    const log = readFileSync(join(dataDir, 'find-me.jsonl'), 'utf8');
    expect(log).toContain('這輪做完了');
    expect(log).toContain('"look":"codex"');
  });

  await test.step('events.jsonl holds only the fixed fields, marked as Codex: no prompt, patch, message or transcript', () => {
    const written = readFileSync(join(dataDir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).slice(before).map(parsePixelEvent);
    expect(written.map((e) => [e.event, e.codex])).toEqual([
      ['UserPromptSubmit', { model: CODEX_MODEL }],
      ['PreToolUse', { model: CODEX_MODEL }],
      ['Stop', { model: CODEX_MODEL }],
    ]);
    const text = readFileSync(join(dataDir, 'events.jsonl'), 'utf8');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toMatch(/Begin Patch|fix the parser|transcript|rollout-/);
  });
});
