/** Journeys: the auto-update banner and box, the workflow board, 模型帳號, 模型 hook 設定, and the tutorial. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CODEX_HOOK_EVENTS, CODEX_SHIM_NAME, HOOK_EVENTS, codexHookGroup, codexShimText, packagedAgyHookSnippet } from '../../../../../src/shared/hook-snippet.ts';
import { HANDOFF_PROMPT } from '../../../../../src/shared/model-switch.ts';
import { OFFICE_ROWS, parseOffice } from '../../../../../src/shared/office.ts';
import { findGitBash, parseStatuslineCommand } from '../../../../../src/shared/statusline.ts';
import { TUTORIAL_IMAGE, TUTORIAL_PAGES, tutorialImage } from '../../../../../src/shared/tutorial.ts';
import type { ModelId } from '../../../../../src/shared/types.ts';
import { completeJsonLines, nextTo } from '../actions.ts';
import { JOURNEY_ARGS, shellLine } from '../journey-args.ts';
import { ROW, SKILL, type Session, VISIT_MS, check, creatureOf, fold, inside, perform, readState, sameTile, show, stepsFor, until } from '../session.ts';
import type { Launch } from './model-switch.ts';
import { quiet } from './office-life.ts';

/**
 * A new version from the isolated fake: the banner and the glowing box with its label, the box in the way, a click on
 * the banner whose download fails and says so, ✕ closing the banner, then Enter by the box: the progress, and the
 * record of the silent install that would restart the app. No network, and no installer runs.
 */
export async function autoUpdate(s: Session): Promise<void> {
  const { press, waitState, shot, tile, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const box = office.updateBox;
  const offered = (() => {
    try {
      return JSON.parse(readFileSync(join(s.scratch.dataDir, 'fake-update.json'), 'utf8')) as { version?: unknown; failDownloads?: unknown };
    } catch {
      return null;
    }
  })();
  if (typeof offered?.version !== 'string' || typeof offered.failDownloads !== 'number' || offered.failDownloads < 1) {
    throw new Error(`auto-update needs a fake update whose first download fails: ${SKILL} app --journey auto-update ${shellLine(JOURNEY_ARGS['auto-update'])}`);
  }
  const version = offered.version;
  const record = join(s.scratch.dataDir, 'update-install.json');
  const ui = () =>
    s.page.evaluate(() => {
      const banner = document.getElementById('update-banner')!;
      return { bannerHidden: banner.hidden, text: banner.querySelector('.text')!.textContent ?? '', pointer: getComputedStyle(banner).pointerEvents, labelHidden: document.getElementById('update-box-label')!.hidden };
    });
  /** The close-up: the box and its glow with a tile of floor around, and its label on the wall below. */
  const boxClip = { x: (box.x - 1) * ROW, y: (box.y - 1) * ROW, width: 3 * ROW, height: 3 * ROW };

  await waitState('update.phase=available');
  const offer = await ui();
  check(s, `the banner offers ${version} at the bottom right and takes a click; the box stands with its 「新版本」 label`, !offer.bannerHidden && offer.text === `有新版本 ${version}，點這裡更新` && offer.pointer === 'auto' && !offer.labelHidden, offer);
  await shot('offer');
  await shot('box-closeup', boxClip);

  await walkTo('ArrowLeft', 'x', box.x);
  const blocked = await press('ArrowDown');
  check(s, 'the box is in the way: a step down onto it only turns the player', sameTile(blocked.after.player.tile, { x: box.x, y: box.y - 1 }) && blocked.after.player.facing === 'down', blocked.after.player);

  await s.page.locator('#update-banner').click();
  await waitState('update.phase=downloading');
  await shot('downloading');
  await waitState('update.phase=failed');
  const failed = await ui();
  check(s, 'the first download fails: the banner says so in plain words and offers a retry, and nothing is installed', failed.text === '更新失敗：下載沒有完成，點這裡再試一次' && failed.pointer === 'auto' && !existsSync(record), { ...failed, installed: existsSync(record) });
  await shot('failed');

  await s.page.locator('#update-banner .close').click();
  await waitState('update.bannerShown=false');
  const closed = await ui();
  check(s, '✕ closes the banner, and the box stays', closed.bannerHidden && !closed.labelHidden && (await readState(s)).update.phase === 'failed', closed);

  check(s, 'the player stands right above the box, facing it', sameTile(await tile(), { x: box.x, y: box.y - 1 }), await tile());
  await press('Enter');
  await waitState('update.phase=downloading');
  await waitState('update.phase=installing');
  const installing = await ui();
  check(s, 'Enter by the box retries: the banner shows the install, and no longer takes a click', !installing.bannerHidden && installing.text === '正在安裝，辦公室會自動重新開啟' && installing.pointer === 'none', installing);
  const written = await until(s, async () => (existsSync(record) ? (JSON.parse(readFileSync(record, 'utf8')) as unknown) : null), (v) => v !== null);
  check(s, 'the install that would run: this version, silent, and the app restarted after', show(written) === show({ version, silent: true, runAfter: true }), written);
  await shot('installing');
  await quiet(s);
}

/**
 * The workflow board (M8): it stands on the wall, Enter below it opens it, a Gemini week run out grays Neon with its
 * return time, 只用 Claude goes in through the template row with an expiry at the Gemini reset, Enter writes the rules
 * file inside the data dir (never `~/.claude`), S saves a mix as 自訂 1, and a Gemini week that comes back brings Neon
 * over with the news. Quota goes in through `emit.ts quota --window week`, as agy's poll would write it.
 */
/** The desk labels (12/9 第 3 點) under the standard workflow, and under 只用 Claude. */
const STANDARD_LABELS = { opus: '主控：Google', neon: '分析、審查、高風險、讀檔', hydrogen: '', grok: 'X', sonnet: '' };
const CLAUDE_ONLY_LABELS = { opus: '主控：分析、Google', neon: '', hydrogen: '', grok: 'X', sonnet: '審查(Sonnet)、高風險(Fable)、讀檔(Haiku)' };

/**
 * The labels in the dump read `want`. With no window open, the screen reads the same, and each shown one sits on the
 * floor row under its desk, inside its three-tile column, at most two lines: clear of the desk, its monitor, the quota
 * bar and the next label. With a window open, none shows: they would show through it.
 */
async function checkDeskLabels(s: Session, why: string, want: Record<ModelId, string>): Promise<void> {
  const office = parseOffice(OFFICE_ROWS);
  const read = () =>
    s.page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('#desk-labels .desk-label')].map((el) => {
        const r = el.getBoundingClientRect();
        return { desk: el.dataset.desk as ModelId, text: el.hidden ? '' : (el.textContent ?? ''), box: { x: r.x, y: r.y, width: r.width, height: r.height } };
      }),
    );
  const state = await readState(s);
  const windowOpen = [state.modelMenu, state.logView, state.subagentList, state.cabinet, state.workflowBoard, state.setup].some((w) => w !== null);
  const dump = state.deskLabels;
  if (windowOpen) {
    const hidden = await until(s, read, (ls) => ls.every((l) => l.text === ''), 3_000);
    check(s, `${why} (in the dump; on screen none shows over the open window)`, show(dump) === show(want) && hidden.every((l) => l.text === ''), { dump, hidden });
    return;
  }
  const shown = await until(s, read, (ls) => ls.every((l) => l.text === want[l.desk]), 3_000);
  const placed = shown.filter((l) => l.text !== '').every(({ desk, box }) => {
    const seat = office.seats[desk];
    return box.y >= (seat.y + 2) * ROW && box.y + box.height <= (seat.y + 3) * ROW && box.x >= (seat.x - 1) * ROW && box.x + box.width <= (seat.x + 2) * ROW && box.height < 2 * 11 * 1.3 + 4;
  });
  check(s, why, show(dump) === show(want) && shown.every((l) => l.text === want[l.desk]) && placed, { dump, shown });
}

export async function workflowBoard(s: Session): Promise<void> {
  const { press, waitState, shot, emit, walkTo, tile } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const [left] = office.board;
  const below = { x: left.x, y: left.y + 1 };
  const rules = join(s.scratch.dataDir, 'claude-rules', 'pixel-office-workflow.md');
  const workflowJson = () => JSON.parse(readFileSync(join(s.scratch.dataDir, 'workflow.json'), 'utf8')) as { active: { templateId: string; expiry: { kind: string } } | null; custom: { id: string; name: string }[]; lowQuotas: Record<string, unknown> };
  const lines = () => s.page.locator('#workflow-board div').allTextContents();
  const selected = () => s.page.locator('#workflow-board div.selected').evaluate((el) => ({ className: el.className, text: el.textContent ?? '' }));
  const boardClip = { x: (left.x - 1) * ROW, y: 0, width: 4 * ROW, height: 3 * ROW };

  // Gemini's week is out for three days: what agy's poll would write.
  const nextWeek = new Date(Date.now() + 3 * 24 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  await emit('quota', '--model', 'neon', '--remaining', '0', '--window', 'week', '--resets-at', nextWeek);
  await waitState('creature:neon.quotaColor=red');

  await checkDeskLabels(s, 'with nothing written, each desk is labelled with its roles in the standard workflow: Google on the controller, every other Gemini role on Prizu', STANDARD_LABELS);
  await walkTo('ArrowUp', 'y', below.y);
  const blocked = await press('ArrowUp');
  check(s, 'the board stands on the wall above the spawn: the player stops below it, facing it', sameTile(blocked.after.player.tile, below) && blocked.after.player.facing === 'up', blocked.after.player);
  await shot('board-closeup', boardClip);

  await press('Enter');
  await waitState('workflowBoard.row=analysis');
  const opened = await lines();
  check(s, 'Enter below it opens the board on the standard workflow, every default marked 「（推薦）」, nothing written yet', opened[0] === '分工板 · 目前：還沒寫入過（照 CLAUDE.md 的分工） · 草稿未寫入' && opened.filter((l) => l.includes('（推薦）')).length >= 7 && !existsSync(rules), { opened, rulesWritten: existsSync(rules) });
  const paused = await selected();
  check(s, 'Gemini out for the week: Neon High is grayed with its return time and a warning, and stays selectable', paused.className.includes('paused') && /Gemini 每週 0%（額度用完，\d\d\/\d\d \d\d:\d\d 恢復）$/.test(paused.text) && opened.some((l) => l.startsWith('這個選項的額度用完了')), paused);
  check(s, 'the player stays put while the board is open', sameTile(await tile(), below), await tile());
  await shot('board-open');

  for (const _ of ['analysis', 'review', 'risky_review', 'google', 'x', 'bulk_read']) await press('ArrowDown');
  await waitState('workflowBoard.row=template');
  await press('ArrowRight');
  await waitState('workflowBoard.template=claude-only');
  await press('Enter');
  await waitState('workflowBoard.row=expiry');
  await waitState('workflowBoard.draftTemplate=claude-only');
  await press('ArrowRight');
  await waitState('workflowBoard.expiry=gemini');
  await shot('template-in-draft');
  check(s, 'a template only fills the draft: still nothing written', !existsSync(rules), { rulesWritten: existsSync(rules) });

  await press('Enter');
  await waitState('workflowBoard.dirty=false');
  await waitState('workflow.templateName=只用 Claude');
  const text = existsSync(rules) ? readFileSync(rules, 'utf8') : '';
  check(
    s,
    'Enter writes the rules file inside the data dir: 只用 Claude until the Gemini reset, each role with how to call it, and the pstack seats',
    inside(s.scratch.dataDir, rules) &&
      text.includes('- 模板：只用 Claude') &&
      /期限：到 \d{4}-\d\d-\d\d \d\d:\d\d [+-]\d\d:\d\d（Gemini 每週額度重置）/.test(text) &&
      text.includes('| 階段 3 程式碼審查（一般） | Sonnet 子代理 high |') &&
      text.includes('| 階段 3 程式碼審查（高風險） | Fable 子代理 medium |') &&
      text.includes('| pstack arena 評審席的 inherit-parent 席 | 空著 |') &&
      !text.includes('\r'),
    text,
  );
  const saved = workflowJson();
  check(s, 'workflow.json in the data dir holds the written workflow and its expiry', saved.active?.templateId === 'claude-only' && saved.active.expiry.kind === 'until-reset', saved.active);
  await checkDeskLabels(s, 'the desk labels follow the write: the controller takes analysis and Google, Melo the subagent roles with their models, Prizu none', CLAUDE_ONLY_LABELS);
  const notice = (await lines()).find((l) => l.startsWith('已寫入。'));
  check(s, 'the board says a new session follows it, and how to make this one reread it', notice?.includes('新的 session 才會照新分工；目前的 session 請它重讀') === true, notice);
  await shot('written');

  await press('ArrowUp');
  await press('ArrowUp');
  await waitState('workflowBoard.row=bulk_read');
  await press('ArrowRight');
  await press('s');
  await waitState('workflowBoard.template=custom-1');
  const custom = workflowJson().custom.map((t) => [t.id, t.name]);
  check(s, 'S saves a mix of options as the template 自訂 1', show(custom) === show([['custom-1', '自訂 1']]), custom);
  await shot('template-saved');

  // The last row turns the rules file off: new sessions follow CLAUDE.md again.
  await press('ArrowDown');
  await press('ArrowDown');
  await waitState('workflowBoard.row=off');
  await press('Enter');
  await waitState('workflowBoard.notice=已停用：規則檔刪掉了，新的 session 會照 CLAUDE.md 的分工');
  const offTitle = (await lines())[0];
  check(s, 'Enter on 停用 deletes the rules file, records nothing written, and the title says CLAUDE.md is in effect', !existsSync(rules) && workflowJson().active === null && offTitle === '分工板 · 目前：還沒寫入過（照 CLAUDE.md 的分工） · 草稿未寫入', { rulesWritten: existsSync(rules), active: workflowJson().active, offTitle });
  await checkDeskLabels(s, 'turned off, the desk labels go back to the standard workflow: Google on the controller, every other Gemini role on Prizu', STANDARD_LABELS);
  await shot('disabled');
  await press('Escape');
  await waitState('workflowBoard=null');
  await checkDeskLabels(s, 'the board closed, the standard labels show under their desks again', STANDARD_LABELS);
  await shot('labels-after-board');

  // The Gemini week comes back: its reset time passes.
  const soon = Date.now() + 2_000;
  await emit('quota', '--model', 'neon', '--remaining', '4', '--window', 'week', '--resets-at', new Date(soon).toISOString());
  await until(s, async () => (workflowJson().lowQuotas.gemini as { resetsAtMs?: number } | undefined)?.resetsAtMs ?? 0, (at) => Math.abs(at - soon) < 1000);
  await s.page.waitForTimeout(Math.max(0, soon - Date.now()) + 300);
  await emit('quota', '--model', 'neon', '--remaining', '100', '--window', 'week', '--resets-at', nextWeek);
  await waitState('banner.summary=Gemini 每週額度恢復了');
  await waitState('creature:neon.visit=talking', VISIT_MS);
  check(s, 'the reset is announced once, by Neon, as a Tier 1 call', (await readState(s)).notifications.tier1 === 1, (await readState(s)).notifications);
  await shot('quota-reset');
  await quiet(s);
}

/**
/**
 * 12/9 第 4 點: the control panel opens 模型帳號; Codex logs in through a confirmed terminal and the window follows the
 * fake's answer; 新增模型 in the menu opens it too; Codex then takes over from the menu at High, wearing its look.
 */
export async function accountsJourney(s: Session): Promise<void> {
  const { click, press, waitState, shot } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const app = await s.app.evaluate(() => ({ path: process.env.PIXEL_OFFICE_PATH, status: process.env.PIXEL_OFFICE_STATUS_CMD, argv: process.argv }));
  if (app.path === undefined || !inside(s.scratch.tmp, app.path) || app.status === undefined || !inside(s.scratch.tmp, app.status)) throw new Error(`the app has no fake CLIs: ${show(app)}`);
  if (!existsSync(join(s.scratch.dataDir, 'bin', 'codex.cmd'))) throw new Error(`accounts needs its fakes: ${SKILL} app --journey accounts ${shellLine(JOURNEY_ARGS.accounts)}`);
  const at = app.argv.indexOf('--project');
  if (at < 0) throw new Error(`accounts needs a bound project: ${SKILL} app --journey accounts ${shellLine(JOURNEY_ARGS.accounts)}`);
  const project = resolve(app.argv[at + 1]);
  const launches = (): Launch[] => (existsSync(s.scratch.terminalLaunches) ? (completeJsonLines(readFileSync(s.scratch.terminalLaunches, 'utf8')) as Launch[]) : []);
  const launched = async (n: number) => {
    for (let i = 0; launches().length < n && i < 50; i++) await s.page.waitForTimeout(100);
    return launches();
  };
  const windowText = () => s.page.evaluate(() => document.getElementById('accounts-window')!.textContent ?? '');
  const labelsShown = () => s.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#desk-labels .desk-label')].some((l) => l.offsetParent !== null));

  const start = await readState(s);
  check(s, 'Claude Code logged in: the first start keeps it as the controller and opens no terminal', start.controller === 'claude' && launches().length === 0, start.controller);
  const opened = await click(office.console);
  await waitState('accounts.step=list');
  const listed = await readState(s);
  check(
    s,
    'a click on the control panel walks beside it and opens 模型帳號: Claude Code logged in, agy and Grok not installed, Codex installed and logged out',
    nextTo(opened.after.player.tile, office.console) && show(listed.accounts?.accounts) === show([
      { id: 'claude', installed: true, login: 'logged_in' },
      { id: 'agy', installed: false, login: 'unknown' },
      { id: 'codex', installed: true, login: 'logged_out' },
      { id: 'grok', installed: false, login: 'unknown' },
    ]),
    { player: opened.after.player, accounts: listed.accounts },
  );
  check(s, 'the desk labels hide while the window is open', !(await labelsShown()), null);
  await shot('accounts-window');

  await press('ArrowDown');
  await press('ArrowDown');
  await press('Enter');
  await waitState('accounts.step=confirm');
  const asking = await windowText();
  check(s, 'Enter on ChatGPT asks before anything opens, naming the official command', asking.includes('要開新的終端機執行 codex login 嗎？') && launches().length === 0, asking);
  await shot('accounts-confirm');
  await press('Enter');
  const login = (await launched(1))[0];
  // The CLI by its full path, the .cmd shim npm installs (never the .ps1); isolated mode's home folder is the data dir.
  const codexCli = `& '${join(app.path, 'codex.cmd')}'`;
  check(s, 'the second Enter opens one new terminal running codex login by its full path, in the data dir', login !== undefined && login.plan.args.at(-1) === `${codexCli} login` && fold(login.cwd) === fold(s.scratch.dataDir), login);
  check(s, 'that terminal starts cmd and PowerShell by their full paths, never a bare name', login !== undefined && [login.plan.file, ...login.plan.args].every((arg) => !/^(cmd|powershell)(\.exe)?$/i.test(arg)), login?.plan);

  writeFileSync(join(s.scratch.dataDir, 'fake-logins.json'), '{"claude":"in","codex":"in"}');
  await waitState('accounts.accounts.2.login=logged_in', 20_000);
  const after = await readState(s);
  check(s, 'the next check (every 5 s while open) shows Codex logged in and says where to use it', after.accounts?.notice === 'ChatGPT（Codex） 已登入，可以在 M 選單選它當主控', after.accounts);
  await shot('accounts-codex-logged-in');
  await press('Escape');
  await waitState('accounts=null');
  check(s, 'Esc closes it and the desk labels come back', await labelsShown(), null);

  await press('m');
  await waitState('modelMenu.step=home');
  await press('ArrowDown');
  await waitState('modelMenu.homeItem=accounts');
  await shot('menu-accounts-row');
  await press('Enter');
  await waitState('accounts.step=list');
  check(s, '新增模型 closes the menu and opens 模型帳號', (await readState(s)).modelMenu?.open === false, (await readState(s)).modelMenu);
  await press('Escape');
  await waitState('accounts=null');

  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState('modelMenu.selectedController=claude');
  const rows = (await readState(s)).modelMenu!.models.map((m) => m.key);
  check(s, 'the menu lists ChatGPT · Codex right after Claude Code\'s four, now that it is installed', rows[4] === 'codex', rows.slice(0, 6));
  for (let i = 0; i < 4; i++) await press('ArrowDown');
  await waitState('modelMenu.selectedModel=codex');
  await press('ArrowRight');
  await waitState('modelMenu.selectedEffort=high');
  await shot('menu-codex-high');
  await press('Enter');
  await waitState('modelMenu.selectedRow=new');
  await press('Enter');
  await waitState('controller=codex');
  const codex = (await launched(2))[1];
  const switched = await readState(s);
  check(
    s,
    'Codex takes over in a new terminal in the project at High, with the hand-off prompt, and the controller desk wears Codex\'s cat with the GPT badge',
    codex !== undefined && codex.plan.args.at(-1)?.replaceAll('\\;', ';') === `${codexCli} -c model_reasoning_effort=high '${HANDOFF_PROMPT}'` && fold(codex.cwd) === fold(project) && creatureOf(switched, 'opus').look === 'codex',
    { launch: codex, opus: creatureOf(switched, 'opus') },
  );
  await shot('codex-controller');
}

/**
 * The one-click setup (12/9 第 1 點): it opens by itself, a first Enter only lists the files, the second writes the
 * office's hooks, wraps the user's status line, adds agy's block and Codex's hooks with the shim, with backups; M opens
 * it again, and 全部拿掉 puts the settings back byte for byte. Everything lands in the isolated home, `<data dir>/home`.
 */
export async function setupJourney(s: Session): Promise<void> {
  const { press, waitState, shot, tile } = stepsFor(s);
  const home = join(s.scratch.dataDir, 'home');
  const settingsFile = join(home, '.claude', 'settings.json');
  const agyFile = join(home, '.gemini', 'config', 'hooks.json');
  const codexFile = join(home, '.codex', 'hooks.json');
  const shimFile = join(s.scratch.dataDir, CODEX_SHIM_NAME);
  if (!existsSync(settingsFile) || !existsSync(agyFile) || !existsSync(codexFile)) throw new Error(`setup needs an isolated home: ${SKILL} app --journey setup ${shellLine(JOURNEY_ARGS.setup)}`);
  const exe = s.scratch.env.PIXEL_OFFICE_FAKE_EXE;
  const original = readFileSync(settingsFile, 'utf8');
  const codexOriginal = readFileSync(codexFile, 'utf8');
  const lines = () => s.page.locator('#setup-window > div').allTextContents();
  const setupOf = async () => (await readState(s)).setup;
  const backups = (dir: string) => readdirSync(dir).filter((f) => f.includes('.pixel-office-backup-'));

  const opened = await waitState('setup.step=items');
  const items = opened.after.setup!.items;
  check(s, 'a first start opens the setup by itself, every item to do checked', show(items.map((i) => [i.id, i.status, i.checked])) === show([['hooks', 'missing', true], ['statusline', 'other', true], ['agy', 'missing', true], ['codex', 'missing', true]]), items);
  const text = await lines();
  check(s, 'it says what it is for and what each item does, in plain words', text[1] === '讓辦公室看得到 Claude Code、agy 和 Codex 在做什麼。寫入前會先備份，只加辦公室自己的設定。' && text[3] === '  [x] Claude Code 狀態列：你的狀態列沒有記錄額度 → 包起來：照樣顯示原本的內容，並記錄額度', text);
  const before = await tile();
  await press('ArrowDown');
  check(s, 'the player stands still while it is open', sameTile(await tile(), before), await tile());
  await press('ArrowUp');
  await shot('opens-by-itself');

  await press('Enter');
  await waitState('setup.step=confirm');
  check(s, 'the first Enter lists the files and writes nothing', show((await setupOf())!.files) === show(['~/.claude/settings.json（Claude Code hook、Claude Code 狀態列）', '~/.gemini/config/hooks.json（agy hook）', '~/.codex/hooks.json（Codex hook）']) && readFileSync(settingsFile, 'utf8') === original && readFileSync(agyFile, 'utf8') === '{}' && readFileSync(codexFile, 'utf8') === codexOriginal && !existsSync(shimFile), await setupOf());
  const shell = findGitBash(process.env, existsSync) === null ? 'PowerShell' : 'Git Bash';
  const confirmLines = await lines();
  check(s, 'the confirm step names the shell Claude Code will run the status line in', confirmLines.at(-2) === `狀態列會用 ${shell} 執行（Claude Code 會用的 shell）`, confirmLines.slice(-2));
  await shot('confirm');

  await press('Enter');
  await waitState('setup.items.2.status=installed');
  await waitState('setup.items.3.status=installed');
  const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
  const officeHook = { hooks: [{ type: 'command', command: exe, args: ['--hook'], async: true, timeout: 5 }] };
  check(s, 'the second Enter writes the office hook on all nine events, keeping the user own keys', show(Object.keys(settings)) === show(['model', 'statusLine', 'hooks']) && HOOK_EVENTS.every((e) => show(settings.hooks[e]) === show([officeHook])), settings);
  const line = parseStatuslineCommand(settings.statusLine.command);
  check(s, "the user's status line is wrapped, not replaced", line?.wrapped === 'echo mine' && line.exe === exe.replaceAll('\\', '/'), { command: settings.statusLine.command, parsed: line });
  check(s, "agy's hooks.json gets the pixel-office block", show(JSON.parse(readFileSync(agyFile, 'utf8'))) === show(packagedAgyHookSnippet(exe)), readFileSync(agyFile, 'utf8'));
  const codexHooks = JSON.parse(readFileSync(codexFile, 'utf8')).hooks;
  check(s, 'Codex gets the shim, which runs this exe with --hook --codex', existsSync(shimFile) && readFileSync(shimFile, 'utf8') === codexShimText(exe), existsSync(shimFile) ? readFileSync(shimFile, 'utf8') : null);
  check(
    s,
    "Codex's hooks.json runs the shim on all nine events, the user's PreToolUse hook kept first",
    CODEX_HOOK_EVENTS.every((e) => show(codexHooks[e]?.at(-1)) === show(codexHookGroup(e, shimFile))) && show(codexHooks.PreToolUse[0]) === show(JSON.parse(codexOriginal).hooks.PreToolUse[0]),
    codexHooks,
  );
  const claudeBackups = backups(join(home, '.claude'));
  check(s, 'each file was backed up first, as it was', claudeBackups.length === 1 && readFileSync(join(home, '.claude', claudeBackups[0]), 'utf8') === original && backups(join(home, '.gemini', 'config')).length === 1 && backups(join(home, '.codex')).length === 1, claudeBackups);
  check(s, 'the window says what it wrote and where the backups are', (await lines()).includes('已寫入：Claude Code hook、Claude Code 狀態列、agy hook、Codex hook') && (await lines()).includes(`備份：~/.claude/${claudeBackups[0]}`), await lines());
  check(s, 'it says to trust the hook in Codex with /hooks', (await lines()).includes('到 Codex 裡輸入 /hooks，把 Pixel Office 的 hook 設成信任（Codex 規定新的 hook 要先信任才會執行）'), await lines());
  await shot('written');

  await press('Escape');
  await waitState('setup=null');
  check(s, 'closing remembers the state, so it will not open by itself again', readFileSync(join(s.scratch.dataDir, 'setup.json'), 'utf8').includes('hooks:installed,statusline:wrapped,agy:installed,codex:installed'), readFileSync(join(s.scratch.dataDir, 'setup.json'), 'utf8'));

  await press('m');
  await waitState('modelMenu.step=home');
  await press('ArrowUp');
  await press('ArrowUp');
  await waitState('modelMenu.homeItem=setup');
  await shot('menu-row');
  await press('Enter');
  await waitState('setup.step=items');
  check(s, 'M then 模型 hook 設定 opens it again, the menu closed', (await readState(s)).modelMenu?.open === false, (await readState(s)).modelMenu);
  for (let i = 0; i < 8 && (await setupOf())?.row !== 'remove'; i++) await press('ArrowDown');
  await press('Enter');
  await waitState('setup.op=remove');
  await shot('remove-confirm');
  await press('Enter');
  await waitState('setup.items.0.status=missing');
  await waitState('setup.items.3.status=missing');
  check(s, '全部拿掉 puts the settings back byte for byte, and empties agy of the office block', readFileSync(settingsFile, 'utf8') === original && readFileSync(agyFile, 'utf8').trim() === '{}', { settings: readFileSync(settingsFile, 'utf8'), agy: readFileSync(agyFile, 'utf8') });
  check(s, "全部拿掉 gives Codex's hooks.json back byte for byte and deletes the shim", readFileSync(codexFile, 'utf8') === codexOriginal && !existsSync(shimFile), readFileSync(codexFile, 'utf8'));
  await shot('removed');
  await press('Escape');
}

/**
 * The tutorial (12/10 第 7 點) on a first start: it opens by itself once and remembers it in the data dir; ←→ turn
 * every page with its picture loaded, stopping at both ends, and the player never walks; Enter on the last page opens
 * the cabinet's manual; the menu's 「使用說明」 opens it again, and a click outside closes it without a walk.
 */
export async function tutorialJourney(s: Session): Promise<void> {
  const { press, shot, waitState, tile } = stepsFor(s);
  const settings = join(s.scratch.dataDir, 'settings.json');
  const seen = () => (existsSync(settings) ? readFileSync(settings, 'utf8') : '');
  const picture = () =>
    s.page.locator('#tutorial img').evaluate((img: HTMLImageElement) => ({ src: img.getAttribute('src'), alt: img.alt, width: img.naturalWidth, height: img.naturalHeight }));
  const lines = () => s.page.locator('#tutorial > div').allTextContents();

  // The demo data has seen it already: only a first start opens it by itself.
  const opened = await until(s, async () => (await readState(s)).tutorial, (t) => t !== null);
  if (opened === null) throw new Error(`the tutorial did not open by itself, so this is no first start: ${SKILL} app --journey tutorial ${shellLine(JOURNEY_ARGS.tutorial)}`);
  await waitState('tutorial.page=1');
  await until(s, async () => seen(), (text) => text.includes('"tutorialSeen": true'));
  check(s, 'a first start opens the tutorial by itself on its first page, and settings.json in the data dir says it was seen', JSON.parse(seen()).tutorialSeen === true, seen());
  const start = await tile();
  await press('ArrowLeft');
  check(s, '← on the first page stays there', (await readState(s)).tutorial?.page === 1, (await readState(s)).tutorial);

  for (const [i, page] of TUTORIAL_PAGES.entries()) {
    if (i > 0) await press('ArrowRight');
    await waitState(`tutorial.page=${i + 1}`);
    const loaded = await until(s, picture, (p) => p.width > 0);
    const text = await lines();
    check(
      s,
      `page ${i + 1} (${page.id}): its own picture loaded at ${TUTORIAL_IMAGE.width}×${TUTORIAL_IMAGE.height} with its words, the title, at most two lines and where it is`,
      show(loaded) === show({ src: `./${tutorialImage(page.id)}`, alt: page.alt, width: TUTORIAL_IMAGE.width, height: TUTORIAL_IMAGE.height }) && text[0] === `新手教學 · ${page.title}` && show(text.slice(1, -1)) === show(page.lines) && text.at(-1)!.startsWith(`${i + 1} / ${TUTORIAL_PAGES.length}`),
      { picture: loaded, text },
    );
    await shot(`page-${String(i + 1).padStart(2, '0')}-${page.id}`);
  }
  await press('ArrowRight');
  const last = await readState(s);
  check(s, '→ on the last page stays there, and no arrow walked the player', last.tutorial?.page === TUTORIAL_PAGES.length && sameTile(last.player.tile, start), { tutorial: last.tutorial, player: last.player });

  await press('Enter');
  await waitState('cabinet.tab=manual');
  check(s, "Enter on the last page closes the tutorial and opens the cabinet's manual", (await readState(s)).tutorial === null && (await readState(s)).cabinet?.selectedId === 'walking', (await readState(s)).cabinet);
  await press('Escape');
  await waitState('cabinet=null');

  await press('m');
  await waitState('modelMenu.step=home');
  await press('ArrowUp');
  await waitState('modelMenu.homeItem=help');
  await press('Enter');
  await waitState('tutorial.page=1');
  const standing = await tile();
  const outside = await perform(s, { kind: 'click', tile: { x: 2, y: 12 } });
  check(s, "a click outside the tutorial closes it, and the player does not walk there", outside.after.tutorial === null && sameTile(outside.after.player.tile, standing) && outside.after.player.route === null && outside.record.walking.movingSamples === 0, { tutorial: outside.after.tutorial, player: outside.after.player });
  await shot('closed-by-click');
}
