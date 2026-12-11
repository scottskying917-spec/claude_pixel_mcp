/** Journey: the model switch menu, its steps, and the terminal it opens. */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DEMO_AGY, DEMO_CLAUDE, DEMO_ROWS, seedDemoConversations } from '../../../../../fixtures/conversation-fixtures.ts';
import { MANUAL_CHAPTER_IDS } from '../../../../../src/shared/manual.ts';
import { HANDOFF_PROMPT } from '../../../../../src/shared/model-switch.ts';
import { OFFICE_ROWS, parseOffice } from '../../../../../src/shared/office.ts';
import { TUTORIAL_PAGE_IDS } from '../../../../../src/shared/tutorial.ts';
import type { ControllerId, OfficeStateDump } from '../../../../../src/shared/types.ts';
import { completeJsonLines } from '../actions.ts';
import { SKILL, type Session, check, controllerFile, creatureOf, inside, perform, readState, sameTile, show, stepsFor } from '../session.ts';
import { MENU_ABOUT } from './find-me.ts';
import { GEMINI } from './walk-and-look.ts';

const AGY_OPUS: ControllerId = 'agy:claude-opus-5-5-high';
/** agy's conversation step on the demo conversations (12/8 v2): the newest first, a new one, then the project's two others. */
const AGY_ROWS = [`resume:${DEMO_AGY.recent}`, 'new', `resume:${DEMO_AGY.handoff}`, `resume:${DEMO_AGY.subfolder}`];
/** Claude Code's: the conversation in use first, a new one, the project's older one, Claude Code's own picker. */
const CLAUDE_ROWS = [`resume:${DEMO_CLAUDE.current}`, 'new', `resume:${DEMO_CLAUDE.older}`, 'resume-picker'];
const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** The rows the fixture's agy-models.txt gives (12/9 第 2 點): Claude Code four ways, then every agy model, one row each with its efforts. */
const FIXTURE_MODELS = [
  ...['opus', 'sonnet', 'haiku', 'fable'].map((m) => ({ key: `claude:${m}`, efforts: ALL_EFFORTS })),
  { key: 'agy:claude-opus-5-5', efforts: ['low', 'medium', 'high'] },
  { key: 'agy:claude-sonnet-5-5', efforts: ['low', 'medium', 'high'] },
  { key: 'agy:gemini-4-neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { key: 'agy:gemini-4-carbon', efforts: ['low', 'medium', 'high'] },
  { key: 'agy:gemini-4-hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
  ...['gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-argon'].map((id) => ({ key: `agy:${id}`, efforts: [null] })),
];
/** agy Opus's row. */
const AGY_OPUS_ROW = FIXTURE_MODELS.findIndex((m) => m.key === 'agy:claude-opus-5-5');
/** Opus, its quota bar and countdown, and the AGY badge left of the bar. */
const OPUS_CLOSEUP = { x: 150, y: 90, width: 240, height: 210 };

/** One line of terminal-launches.jsonl: the plan the switch handed the fake terminal, and the cwd it ran in. */
export interface Launch { plan: { file: string; args: string[]; cwd: string }; cwd: string }

/** The model switch with real keys: the terminal opens the menu, agy Opus 5.5 High through the fake terminal, M, and back to Claude Code. */
export async function modelSwitch(s: Session): Promise<void> {
  const { press, emit, waitState, shot, tile, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  // Enter on a row starts a terminal: go on only if this very app would start the fake one, in a bound project.
  const app = await s.app.evaluate(() => ({ dataDir: process.env.PIXEL_OFFICE_DATA_DIR, terminal: process.env.PIXEL_OFFICE_TERMINAL, argv: process.argv }));
  if (app.dataDir === undefined || app.terminal === undefined || !inside(s.scratch.tmp, app.terminal)) throw new Error(`the app has no fake terminal: ${show(app)}`);
  const at = app.argv.indexOf('--project');
  if (at < 0) throw new Error(`model-switch needs a bound project: ${SKILL} app --journey model-switch --mkdir "switch project; demo" -- --project "{tmp}/switch project; demo"`);
  const project = resolve(app.argv[at + 1]);
  const agyCommand = `$env:PIXEL_OFFICE_AGY_ROLE='controller'; try { agy --model claude-opus-5-5-high -i '${HANDOFF_PROMPT}' } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`;
  /** The command a launch runs, as PowerShell gets it: wt reads `\;` as a plain `;`. */
  const commandOf = (launch: Launch) => launch.plan.args.at(-1)?.replaceAll('\\;', ';');
  // 12/8 v2: demo conversations for this run's project; the conversation in use started outside it.
  const startDir = join(s.scratch.tmp, 'launched here; 起點');
  seedDemoConversations({ dataDir: app.dataDir, projectDir: project, startDir, otherDir: join(s.scratch.tmp, 'other project') });

  const launches = (): Launch[] => (existsSync(s.scratch.terminalLaunches) ? (completeJsonLines(readFileSync(s.scratch.terminalLaunches, 'utf8')) as Launch[]) : []);
  /** The fake terminal runs on its own schedule: waits up to 5 s for launch number `n`. */
  const launched = async (n: number) => {
    for (let i = 0; launches().length < n && i < 50; i++) await s.page.waitForTimeout(100);
    return launches();
  };
  /** A project's own choice is kept by its folder: resolved, and in lower case on Windows (優化第 4 點). */
  const folderKey = (dir: string) => resolve(dir).toLowerCase();
  const saved = () => (existsSync(controllerFile(s.scratch)) ? (JSON.parse(readFileSync(controllerFile(s.scratch), 'utf8')) as unknown) : null);
  const menuText = () => s.page.evaluate(() => document.getElementById('model-switch-menu')!.textContent ?? '');
  /** The line under the cursor. */
  const selectedLine = () => s.page.evaluate(() => document.querySelector('#model-switch-menu .selected')?.textContent ?? '');
  const gemini = (state: OfficeStateDump) => GEMINI.map((id) => creatureOf(state, id));

  // Fresh readings: Opus from its statusline, Neon and Hydrogen from agy, so any stray change shows.
  await emit('quota', '--model', 'opus', '--used', '10');
  await emit('quota', '--model', 'neon', '--remaining', '40');
  await waitState('creature:opus.remainingPct=45');
  await waitState('creature:hydrogen.remainingPct=40');
  const start = await readState(s);
  const geminiBefore = gemini(start);
  check(s, 'Claude Code is the controller and Opus reads its statusline: normal at 45%', start.controller === 'claude' && creatureOf(start, 'opus').quotaColor === 'normal' && launches().length === 0 && saved() === null, { controller: start.controller, opus: creatureOf(start, 'opus') });

  const beside = { x: office.terminal.x, y: office.terminal.y - 1 };
  await walkTo('ArrowRight', 'x', beside.x);
  check(s, 'three steps right from the spawn stand the player beside the terminal', sameTile(await tile(), beside), await tile());
  await press('Enter');
  await waitState('modelMenu.open=true');
  // The terminal opens the model step itself, which shows main's last list and detects again (12/10 第 9 點).
  await waitState('modelMenu.detect=done');
  await waitState('modelMenu.selectedController=claude');
  const opened = await readState(s);
  const text = await menuText();
  check(
    s,
    'Enter beside the terminal opens the model step itself and detects again: one row per model, Claude Code four ways first, every agy model after, the cursor on Claude Code Opus at Medium',
    show(opened.modelMenu) ===
      show({ open: true, step: 'model', homeItem: null, detect: 'done', selectedIndex: 0, models: FIXTURE_MODELS, selectedModel: 'claude:opus', selectedEffort: 'medium', selectedController: 'claude', selectedClaude: { model: 'opus', effort: 'medium' }, rows: [], selectedRow: null, busy: false, error: null }),
    opened.modelMenu,
  );
  const openedLine = await selectedLine();
  check(s, 'the menu names the project folder, not its path, says the list was detected again, marks Claude Code Opus as current with ◀ Medium ▶, and lists Hydrogen and an Orchestrator with one more row below', text.includes(`專案 ${basename(project)} · 已更新`) && /^▶ Claude Code · Opus +◀ Medium ▶（目前）$/.test(openedLine) && text.includes('agy · Gemini 4 Hydrogen') && text.includes('agy · Orchestrator (Carbon)') && text.includes('▼ 下面還有 1 個') && !text.includes(s.scratch.tmp), { line: openedLine, text });
  const fits = await s.page.locator('#model-switch-menu').evaluate((box) => ({ rows: box.querySelectorAll('.option, .selected').length, bottom: box.getBoundingClientRect().bottom, height: window.innerHeight, spill: box.scrollWidth > box.clientWidth }));
  check(s, 'eleven of its twelve rows show at once, inside the window, with nothing spilling sideways', fits.rows === 11 && fits.bottom <= fits.height && !fits.spill, fits);
  const menuLines = await s.page.locator('#model-switch-menu > div').allTextContents();
  check(s, 'under its title the menu says what it is for, the row below the eleven shown is counted, and Esc closes it, opened at the terminal (12/9 第 5 點, 第 2 點, 12/10 第 9 點)', menuLines[1] === MENU_ABOUT && menuLines.at(-2) === '▼ 下面還有 1 個' && menuLines.at(-1) === '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 關閉', menuLines);
  await shot('menu-open');

  await perform(s, { kind: 'focus', target: 'other' });
  await press('ArrowDown');
  await press('Enter');
  const guarded = await readState(s);
  check(s, 'with another window focused, ArrowDown and Enter leave the open menu alone and start no terminal', show(guarded.modelMenu) === show(opened.modelMenu) && launches().length === 0, guarded.modelMenu);
  await perform(s, { kind: 'focus', target: 'office' });

  for (let i = 0; i < AGY_OPUS_ROW; i++) await press('ArrowDown');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  const picked = await readState(s);
  check(s, 'in the menu ArrowDown moves only the cursor: four rows down is agy Opus 5.5, starting at High, and the player stays put', picked.modelMenu?.selectedIndex === AGY_OPUS_ROW && picked.modelMenu.selectedEffort === 'high' && sameTile(picked.player.tile, beside) && !picked.player.moving, { menu: picked.modelMenu, player: picked.player });
  // 12/9 D3: ←→ changes the effort, stops at the end, and never walks.
  await press('ArrowLeft');
  await waitState('modelMenu.selectedController=agy:claude-opus-5-5-medium');
  const medium = await readState(s);
  const mediumLine = await selectedLine();
  await shot('menu-agy-opus-medium');
  await press('ArrowRight');
  await press('ArrowRight');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  const high = await readState(s);
  const highLine = await selectedLine();
  check(
    s,
    '←→ moves agy Opus between its efforts, each its own model id, stops at High, its last, and the player stays put',
    medium.modelMenu?.selectedEffort === 'medium' && /^▶ agy · Claude Opus 5\.5 +◀ Medium ▶$/.test(mediumLine) && high.modelMenu?.selectedEffort === 'high' && /^▶ agy · Claude Opus 5\.5 +◀ High$/.test(highLine) && sameTile(high.player.tile, beside) && !high.player.moving,
    { medium: medium.modelMenu, mediumLine, high: high.modelMenu, highLine },
  );
  await shot('menu-agy-opus');

  // 12/8: Enter picks the model; a second step picks the conversation.
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  const step2 = await readState(s);
  const step2Text = await menuText();
  check(
    s,
    "Enter on agy Opus starts no terminal yet: it lists this project's conversations newest first by what the user last said, 開新對話 second, no /plan run or other project, the cursor on the newest",
    step2.modelMenu?.step === 'conversation' &&
      show(step2.modelMenu.rows) === show(AGY_ROWS) &&
      launches().length === 0 &&
      step2Text.includes(`▶ ${DEMO_ROWS[DEMO_AGY.recent]}（`) &&
      step2Text.includes(' · 進行中）') &&
      step2Text.includes('開新對話（讀 STATE.md）') &&
      step2Text.includes('接手未完成的工作（') &&
      !/\/plan|別的專案|untitled|Resume/.test(step2Text),
    { menu: step2.modelMenu, text: step2Text },
  );
  await shot('menu-agy-conversations');
  await press('Escape');
  await waitState('modelMenu.step=model');
  const stepBack = await readState(s);
  check(s, 'Esc goes back to the models with the cursor still on agy Opus 5.5 High', stepBack.modelMenu?.open === true && stepBack.modelMenu.selectedController === AGY_OPUS && launches().length === 0, stepBack.modelMenu);
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  await press('ArrowDown');
  await waitState('modelMenu.selectedRow=new');

  await press('Enter');
  await waitState('modelMenu.open=false');
  await waitState(`controller=${AGY_OPUS}`);
  const first = await launched(1);
  check(s, 'Enter on 開新對話 starts one terminal in the project, running agy Opus 5.5 High with the hand-off prompt', first.length === 1 && first[0].cwd === project && first[0].plan.cwd === project && commandOf(first[0]) === agyCommand, first);
  // Each room keeps its own controller under `projects`, by folder name (12/10 第 11 點); the top level stays the fallback.
  check(s, 'the switch saves agy Opus 5.5 High in controller.json, under the project', show(saved()) === show({ controller: 'claude', projects: { [folderKey(project)]: { controller: AGY_OPUS } } }), saved());

  await waitState('creature:opus.quotaColor=gray');
  const gray = creatureOf(await readState(s), 'opus');
  check(s, "under agy Opus reads agy's Claude group, which the fixture leaves at 1970 resets: gray, with no percentage", gray.remainingPct === null && gray.countdownSec === null, gray);
  await shot('agy-gray');

  await emit('quota', '--model', 'agy-claude', '--remaining', '5');
  await waitState('creature:opus.quotaColor=yellow');
  const yellow = await readState(s);
  check(s, "agy's Claude group at 5% turns Opus yellow, and Neon and Hydrogen keep their reading", creatureOf(yellow, 'opus').remainingPct === 5 && show(gemini(yellow)) === show(geminiBefore), { opus: creatureOf(yellow, 'opus'), before: geminiBefore, after: gemini(yellow) });
  await shot('agy-yellow');
  await shot('agy-badge-closeup', OPUS_CLOSEUP);

  await walkTo('ArrowLeft', 'x', office.spawn.x);
  await press('m');
  await waitState('modelMenu.step=home');
  const home = await readState(s);
  const homeLines = await s.page.locator('#model-switch-menu > div').allTextContents();
  check(
    s,
    'M opens the home step away from the terminal (12/10 第 9 點): 切換模型, 串接模型, 模型 hook 設定 and 使用說明, the cursor on 切換模型, no list asked for yet',
    home.modelMenu?.homeItem === 'model' && home.modelMenu.models.length === 0 && show(homeLines) === show(['選單', '選一項，Enter 進入', '▶ 切換模型', '  串接模型（登入 Claude、Gemini、ChatGPT、Grok）', '  模型 hook 設定', '  使用說明', '↑↓ 選擇 · Enter 進入 · Esc 關閉']),
    { menu: home.modelMenu, lines: homeLines },
  );
  await shot('menu-home');
  // Escape closes it, and Escape with nothing open opens its home step again (12/11 第 4 點).
  await press('Escape');
  const shut = await readState(s);
  await press('Escape');
  const again = await readState(s);
  check(s, 'Escape closes the menu, and Escape with nothing open opens its home step again (12/11 第 4 點)', shut.modelMenu?.open === false && again.modelMenu?.open === true && again.modelMenu.step === 'home' && again.modelMenu.homeItem === 'model', { shut: shut.modelMenu?.open, again: again.modelMenu });
  // A left click on 切換模型 enters it, as Enter does (12/11 第 3 點).
  const modelRow = (await s.page.locator('#model-switch-menu > div', { hasText: '切換模型' }).first().boundingBox())!;
  await s.page.mouse.click(modelRow.x + modelRow.width / 2, modelRow.y + modelRow.height / 2);
  await waitState('modelMenu.detect=done');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  const reopened = await readState(s);
  const reopenedLine = await selectedLine();
  const reopenedHint = (await s.page.locator('#model-switch-menu > div').allTextContents()).at(-1);
  check(s, 'a left click on 切換模型 opens the model step as Enter does (12/11 第 3 點), detects again, with the cursor on agy Opus 5.5 High, now current, and Esc goes back home', reopened.modelMenu?.selectedIndex === AGY_OPUS_ROW && !sameTile(reopened.player.tile, beside) && /^▶ agy · Claude Opus 5\.5 +◀ High +（目前）$/.test(reopenedLine) && reopenedHint === '↑↓ 選擇 · ←→ 強度 · Enter 下一步 · Esc 返回', { menu: reopened.modelMenu, player: reopened.player, line: reopenedLine, hint: reopenedHint });
  for (let i = 0; i < AGY_OPUS_ROW; i++) await press('ArrowUp');
  await waitState('modelMenu.selectedController=claude');
  await press('ArrowRight');
  await waitState('modelMenu.selectedEffort=high');
  await shot('menu-claude-opus-high');
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${CLAUDE_ROWS[0]}`);
  const claudeRows = await readState(s);
  const claudeText = await menuText();
  check(
    s,
    "Claude Code Opus at High: its step lists the conversation in use first (it started outside the project), a new one, the project's older one and Claude's own list, the cursor on the one in use",
    show(claudeRows.modelMenu?.rows) === show(CLAUDE_ROWS) && claudeText.includes('Claude Code · Opus · High · 選擇對話') && claudeText.includes(`▶ ${DEMO_ROWS[DEMO_CLAUDE.current]}（`) && claudeText.includes(DEMO_ROWS[DEMO_CLAUDE.older]) && claudeText.includes('從 Claude 的對話清單挑…'),
    { menu: claudeRows.modelMenu, text: claudeText },
  );
  await shot('menu-claude-conversations');
  await press('Enter');
  await waitState('modelMenu.open=false');
  await waitState('controller=claude');
  await waitState('creature:opus.quotaColor=normal');
  const back = creatureOf(await readState(s), 'opus');
  check(s, 'back on Claude Code Opus reads its statusline again: normal at 45%', back.remainingPct === 45 && back.countdownSec === null, back);
  await shot('claude-again');
  await shot('badge-gone-closeup', OPUS_CLOSEUP);

  const both = await launched(2);
  check(
    s,
    'terminal-launches.jsonl holds exactly two launches: agy Opus in the project, then Claude Code as Opus at High resuming the conversation in use by id (the stand-in command) in the folder it started in',
    both.length === 2 &&
      both[0].cwd === project &&
      both[0].plan.cwd === project &&
      commandOf(both[0]) === agyCommand &&
      both[1].cwd === startDir &&
      both[1].plan.cwd === startDir &&
      both[1].plan.args.at(-1) === `${s.scratch.env.PIXEL_OFFICE_CLAUDE_CMD} --model opus --effort high --resume ${DEMO_CLAUDE.current}`,
    both,
  );
  check(s, 'controller.json says claude for the project, with Opus at High', show(saved()) === show({ controller: 'claude', projects: { [folderKey(project)]: { controller: 'claude', claude: { model: 'opus', effort: 'high' } } } }), saved());

  // M5: Opus running out under Claude Code offers agy's Opus; a click on the banner opens the menu on it.
  await emit('quota', '--model', 'opus', '--used', '100');
  await waitState('banner.offersSwitch=true');
  const out = await readState(s);
  const hint = await s.page.evaluate(() => document.querySelector('#find-me-banner .hint')?.textContent ?? null);
  check(s, "Opus running out under Claude Code: the banner offers agy Opus, with a hint line", out.banner?.model === 'opus' && out.banner.summary === '額度用完了，可以改用 agy Opus' && hint === '點這裡（或按 M）打開切換選單', { banner: out.banner, hint });
  await s.page.locator('#find-me-banner').click();
  await waitState('modelMenu.open=true');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  check(s, 'a click on that banner opens the menu with agy Opus 5.5 High picked, and starts no terminal', (await launched(2)).length === 2, launches());
  await shot('quota-out-menu');
  await press('Escape');
  await waitState('modelMenu.open=false');
  check(s, 'Esc closes it with the controller still Claude Code and no third launch', (await readState(s)).controller === 'claude' && launches().length === 2, launches());

  // 12/8: resume an older agy conversation of this project by its id.
  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  for (let i = 0; i < 2; i++) await press('ArrowDown');
  await waitState(`modelMenu.selectedRow=resume:${DEMO_AGY.handoff}`);
  await shot('menu-agy-older');
  await press('Enter');
  await waitState('modelMenu.open=false');
  await waitState(`controller=${AGY_OPUS}`);
  const third = await launched(3);
  check(s, 'picking an older conversation starts a third terminal in the project running agy with --conversation and its id, and no prompt', third.length === 3 && third[2].cwd === project && commandOf(third[2]) === `$env:PIXEL_OFFICE_AGY_ROLE='controller'; try { agy --model claude-opus-5-5-high --conversation ${DEMO_AGY.handoff} } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`, third[2]);
  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  await press('m');
  await waitState('modelMenu.open=false');
  check(s, 'M closes the menu from the conversation step and starts nothing', launches().length === 3, launches());

  // 12/10 第 8 點: a click outside the menu closes it from the conversation step, and does nothing else.
  await press('m');
  await waitState('modelMenu.step=home');
  await press('Enter');
  await waitState(`modelMenu.selectedController=${AGY_OPUS}`);
  await press('Enter');
  await waitState(`modelMenu.selectedRow=${AGY_ROWS[0]}`);
  const standing = await tile();
  const outside = await perform(s, { kind: 'click', tile: { x: 6, y: 3 } });
  check(s, 'a click on the floor outside the menu closes it from the conversation step, and neither walks nor starts anything', outside.after.modelMenu?.open === false && sameTile(outside.after.player.tile, standing) && outside.after.player.route === null && outside.record.walking.movingSamples === 0 && launches().length === 3, { menu: outside.after.modelMenu, player: outside.after.player, launches: launches().length });
  await shot('menu-closed-by-click');

  // 12/9 第 5 點, 12/10 第 9 點: 「使用說明」 on the home step opens the tutorial (12/10 第 7 點), whose last page opens
  // the file cabinet on its manual.
  await press('m');
  await waitState('modelMenu.step=home');
  await press('ArrowUp');
  await waitState('modelMenu.homeItem=help');
  const onHelp = await readState(s);
  const helpLines = await s.page.locator('#model-switch-menu > div').allTextContents();
  check(s, 'ArrowUp on the home step wraps to 「使用說明」, and no model is listed', onHelp.modelMenu?.step === 'home' && onHelp.modelMenu.selectedController === null && show(helpLines.slice(-2)) === show(['▶ 使用說明', '↑↓ 選擇 · Enter 進入 · Esc 關閉']), { menu: onHelp.modelMenu, lines: helpLines.slice(-2) });
  await shot('menu-help-row');
  await press('Enter');
  await waitState('modelMenu.open=false');
  await waitState('tutorial.page=1');
  check(s, 'Enter on 「使用說明」 closes the menu and opens the tutorial on its first page', (await readState(s)).tutorial?.id === 'welcome', (await readState(s)).tutorial);
  for (let i = 1; i < TUTORIAL_PAGE_IDS.length; i++) await press('ArrowRight');
  await waitState(`tutorial.page=${TUTORIAL_PAGE_IDS.length}`);
  await press('Enter');
  await waitState('cabinet.tab=manual');
  const manual = await readState(s);
  check(s, "Enter on the tutorial's last page closes it and opens the file cabinet on the manual, with no launch and the controller unchanged", manual.tutorial === null && manual.cabinet?.viewingId === null && manual.cabinet.selectedId === 'walking' && manual.cabinet.itemCount === MANUAL_CHAPTER_IDS.length && launches().length === 3 && manual.controller === AGY_OPUS, { tutorial: manual.tutorial, cabinet: manual.cabinet, controller: manual.controller, launches: launches().length });
  await shot('help-manual');
  await press('Escape');
  await waitState('cabinet=null');
}
