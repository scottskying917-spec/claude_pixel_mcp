/// <reference path="../../../../../src/renderer/global.d.ts" />
/** Journeys: 「AI 找我」 visits and their log, and the file cabinet. */
import { FAKE_KEY } from '../../../../../fixtures/hook-payloads.ts';
import { MANUAL_CHAPTER_IDS } from '../../../../../src/shared/manual.ts';
import { OFFICE_ROWS, parseOffice } from '../../../../../src/shared/office.ts';
import type { CreatureDump } from '../../../../../src/shared/types.ts';
import { GROK_DESCRIPTION, facingTo, nextTo } from '../actions.ts';
import { type Session, type StepRecord, VISIT_MS, check, creatureOf, readState, sameTile, show, sideEffects, stepsFor, until } from '../session.ts';

/** 「AI 找我」: an Opus Stop (Tier 1) and a finished grok call (Tier 2) walk over and talk, then the log window lists both. */
export async function findMe(s: Session): Promise<void> {
  const { press, emitHook, waitState, shot, snapshot, tile, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  const player = office.spawn;
  const screen = () =>
    s.page.evaluate(() => {
      const text = (id: string) => ({ hidden: document.getElementById(id)!.hidden, text: document.getElementById(id)!.textContent ?? '' });
      const speech = [...document.querySelectorAll('#speech-layer .speech:not([hidden])')].map((el) => el.textContent ?? '');
      const log = document.getElementById('find-me-log')!;
      return { banner: text('find-me-banner'), speech, log: { ...text('find-me-log'), rows: [...log.querySelectorAll('div.row, div.selected')].map((el) => el.textContent ?? '') } };
    });

  const start = await readState(s);
  const isolated = await s.page.evaluate(() => window.pixelApi.isolated);
  check(s, 'the app runs isolated, and nothing reached the player yet', isolated && show(start.notifications) === show({ tier1: 0, tier2: 0, toast: 0, sound: 0, lastSound: null }) && start.banner === null, { isolated, notifications: start.notifications, banner: start.banner });

  await emitHook('opus-stop');
  await waitState('creature:opus.visit=going');
  // Four tiles out of about ten: far enough from the seat that the screenshot shows it on its way.
  const away = (c: CreatureDump) => Math.abs(c.tile.x - office.seats.opus.x) + Math.abs(c.tile.y - office.seats.opus.y);
  const leaving = await until(s, async () => creatureOf(await readState(s), 'opus'), (c) => away(c) >= 4);
  check(s, 'an Opus Stop with no background tasks sends Opus off its seat toward the player, waiting for the reply and silent on the way', away(leaving) >= 4 && leaving.visit === 'going' && leaving.speech === null && leaving.state === 'waiting_user' && leaving.bubble === '!' && leaving.task === '等你回覆', leaving);
  await shot('opus-walking');

  await waitState('creature:opus.visit=talking', VISIT_MS);
  const [talking, onScreen, counted] = [await readState(s), await screen(), await sideEffects(s)];
  const opus = creatureOf(talking, 'opus');
  check(s, 'Opus stands next to the player, faces them and says 找你！, on screen too', nextTo(opus.tile, player) && opus.facing === facingTo(opus.tile, player) && opus.speech === '找你！' && show(onScreen.speech) === show(['找你！']), { opus, speech: onScreen.speech });
  check(s, 'the banner shows Koru：這輪做完了', show(talking.banner) === show({ model: 'opus', summary: '這輪做完了', offersSwitch: false, offersWorkflow: false, offersRoom: null }) && !onScreen.banner.hidden && onScreen.banner.text === 'Koru：這輪做完了', { banner: talking.banner, dom: onScreen.banner });
  check(s, 'the call counts once as Tier 1 with a toast and a sound', show(talking.notifications) === show({ tier1: 1, tier2: 0, toast: 1, sound: 1, lastSound: 'default' }), talking.notifications);
  check(s, 'isolated: no real toast, and the one sound played at volume 0', counted.realToasts === 0 && counted.plays.length === 1 && counted.plays[0].volume === 0 && counted.plays[0].src.endsWith('/sfx/find-me.wav'), counted);
  await shot('opus-talking');

  await waitState('creature:opus.visit=seated', VISIT_MS);
  const [home, homeScreen] = [await readState(s), await screen()];
  const opusHome = creatureOf(home, 'opus');
  check(s, 'after the talk Opus is back on its seat facing down with the ! waiting cue, the speech bubble and the banner gone', sameTile(opusHome.tile, office.seats.opus) && opusHome.facing === 'down' && opusHome.speech === null && opusHome.state === 'waiting_user' && opusHome.bubble === '!' && opusHome.task === '等你回覆' && home.banner === null && homeScreen.banner.hidden && homeScreen.speech.length === 0, { opus: opusHome, banner: home.banner, dom: homeScreen });

  await emitHook('grok-call');
  await waitState('creature:grok.state=working');
  const opusNext = creatureOf(await readState(s), 'opus');
  check(s, "the session's next tool call clears Opus's waiting ! cue", opusNext.state === 'delegating' && opusNext.bubble === null, opusNext);
  await emitHook('grok-done');
  await waitState('creature:grok.visit=talking', VISIT_MS);
  const [grokTalk, grokScreen, grokEffects] = [await readState(s), await screen(), await sideEffects(s)];
  const grok = creatureOf(grokTalk, 'grok');
  check(s, 'a finished grok call walks Grok over to say 做完了！', nextTo(grok.tile, player) && grok.facing === facingTo(grok.tile, player) && grok.speech === '做完了！' && show(grokScreen.speech) === show(['做完了！']), { grok, speech: grokScreen.speech });
  check(s, 'Tier 2 grows; toast, sound and banner stay as they were', show(grokTalk.notifications) === show({ tier1: 1, tier2: 1, toast: 1, sound: 1, lastSound: 'default' }) && grokTalk.banner === null && grokScreen.banner.hidden && grokEffects.plays.length === 1 && grokEffects.realToasts === 0, { notifications: grokTalk.notifications, banner: grokTalk.banner, effects: grokEffects });
  await shot('grok-talking');
  await waitState('creature:grok.visit=seated', VISIT_MS);

  // The log window: Enter on the tile below the file icon.
  const beside = { x: office.file.x, y: office.file.y + 1 };
  await walkTo('ArrowRight', 'x', beside.x);
  await walkTo('ArrowUp', 'y', beside.y);
  await press('Enter');
  await waitState('logView.count=2');
  const [logState, logScreen] = [await readState(s), await screen()];
  const row = (marker: string, name: string, summary: string) => new RegExp(`^${marker} \\d\\d:\\d\\d ${name} · demo-office · ${summary}$`);
  check(
    s,
    'Enter beside the file icon opens the log: both calls, newest first, with name, project and plain summary',
    sameTile(await tile(), beside) && show(logState.logView) === show({ count: 2, selectedIndex: 0, error: null }) && !logScreen.log.hidden && logScreen.log.rows.length === 2 && row('▶', 'Zixi', GROK_DESCRIPTION).test(logScreen.log.rows[0]) && row(' ', 'Koru', '這輪做完了').test(logScreen.log.rows[1]),
    { logView: logState.logView, rows: logScreen.log.rows },
  );
  check(s, 'the log window and the state hold no grok -p and no key', !logScreen.log.text.includes('grok -p') && !logScreen.log.text.includes(FAKE_KEY) && !show(logState).includes(FAKE_KEY) && !show(logState).includes('grok -p'), logScreen.log.text);
  await shot('log-window');
  await press('Escape');
  await waitState('logView=null');
  const closed = await screen();
  const end = (await snapshot('after')).after;
  check(s, 'Esc closes the log; the counters never moved again', closed.log.hidden && sameTile(end.player.tile, beside) && show(end.notifications) === show({ tier1: 1, tier2: 1, toast: 1, sound: 1, lastSound: 'default' }), { hidden: closed.log.hidden, player: end.player, notifications: end.notifications });
}

const SECRET = 'SECRET_PLUGIN_BODY_MUST_NOT_APPEAR';

/** What the cabinet says it is for, under its title (12/9 第 5 點). */
const CABINET_ABOUT = '看 Claude Code 的設定檔、技能，和辦公室的使用說明（只能看，不能改）';
/** What the model switch menu says it is for, under its title. */
export const MENU_ABOUT = '選一個模型，開新的終端機接手目前的工作';

/** The read-only file cabinet: three tabs of files, a skill read with its ~ path, back with the row kept, a plugin skill by name only, and the manual. */
export async function fileCabinet(s: Session): Promise<void> {
  const { press, waitState, shot, tile, walkTo } = stepsFor(s);
  const office = parseOffice(OFFICE_ROWS);
  /** Below the left cabinet tile: next to the cabinet, and not next to the file icon. */
  const beside = { x: office.cabinet[0].x, y: office.cabinet[0].y + 1 };
  const box = () =>
    s.page.evaluate(() => {
      const el = document.getElementById('file-cabinet')!;
      const all = (sel: string) => [...el.querySelectorAll(sel)].map((d) => d.textContent ?? '');
      return { hidden: el.hidden, lines: all(':scope > div'), rows: all('div.row, div.selected'), text: el.textContent ?? '', body: document.body.innerText };
    });
  /** Every key pressed while the cabinet is open, so the player can be checked to have stood still through all of them. */
  const keys: StepRecord[] = [];
  const key = async (k: string) => {
    const r = await press(k);
    keys.push(r.record);
    return r;
  };

  // Every text the window shows from now on, to check that no full path or plugin body ever reached it.
  await s.page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __verifyCabinet: string[] }).__verifyCabinet = seen;
    const el = document.getElementById('file-cabinet')!;
    new MutationObserver(() => seen.push(el.textContent ?? '')).observe(el, { childList: true, subtree: true, characterData: true });
  });

  await walkTo('ArrowRight', 'x', beside.x);
  await walkTo('ArrowUp', 'y', beside.y);
  check(s, 'the player stands below the cabinet', sameTile(await tile(), beside), await tile());
  await key('Enter');
  await waitState('cabinet.itemCount=3');
  const first = await box();
  check(s, 'Enter opens the CLAUDE.md tab: the global file and the two project files', !first.hidden && (await readState(s)).cabinet?.tab === 'claude_md' && show(first.rows) === show(['▶ 全域 · CLAUDE.md', '  專案 · CLAUDE.md', '  專案 · .claude/CLAUDE.md']), first.lines);
  check(s, 'under its title the cabinet says what it is for, and its tabs end with 使用說明', first.lines[1] === CABINET_ABOUT && first.lines[2] === '【CLAUDE.md】  技能  外掛技能  使用說明', first.lines.slice(0, 3));
  await shot('tab-claude-md');

  await key('ArrowRight');
  await waitState('cabinet.tab=skills');
  const skills = await box();
  const skillRows = [
    '▶ 全域 · demo-review · Fake skill for the demo cabinet. Reviews a pretend diff.',
    '  全域 · demo-search · Fake skill for the demo cabinet. Searches a pretend index.',
    '  專案 · demo-deploy · Fake project skill for the demo cabinet. Deploys a pretend build.',
  ];
  check(s, '→ shows the skills demo-review, demo-search and demo-deploy with their scopes', show(skills.rows) === show(skillRows), skills.rows);
  await shot('tab-skills');

  await key('ArrowRight');
  await waitState('cabinet.tab=plugins');
  const plugins = await box();
  check(s, '→ again shows the plugin skill demo-lint from demo-toolkit', show(plugins.rows) === show(['▶ demo-toolkit · demo-lint · Fake plugin skill for the demo cabinet. Lints a pretend file.']), plugins.rows);
  await shot('tab-plugins');

  await key('ArrowLeft');
  await waitState('cabinet.tab=skills');
  await key('ArrowDown');
  await waitState('cabinet.selectedIndex=1');
  const listed = (await readState(s)).cabinet!;
  await key('Enter');
  await waitState(`cabinet.viewingId=${listed.selectedId}`);
  const reading = await until(s, box, (b) => b.lines[0] === 'demo-search' && b.lines.includes('# Demo search'));
  check(
    s,
    'Enter on demo-search reads it: its title, a ~ path, and its body as plain text; no drive letter anywhere on the page',
    reading.lines[0] === 'demo-search' && /^~[\\/].*[\\/]cabinet[\\/]skills[\\/]demo-search[\\/]SKILL\.md$/.test(reading.lines[1]) && reading.lines.includes('# Demo search') && !/[A-Za-z]:[\\/]/.test(reading.body),
    reading.lines.slice(0, 8),
  );
  await shot('reading-skill');

  await key('Backspace');
  await waitState('cabinet.viewingId=null');
  const back = await readState(s);
  const backBox = await box();
  check(s, 'Backspace goes back to the list with demo-search still selected', back.cabinet?.tab === 'skills' && back.cabinet.selectedIndex === 1 && back.cabinet.selectedId === listed.selectedId && backBox.rows[1] === `▶${skillRows[1].slice(1)}`, { cabinet: back.cabinet, rows: backBox.rows });

  await key('ArrowRight');
  await waitState('cabinet.tab=plugins');
  const plugin = (await readState(s)).cabinet!;
  await key('Enter');
  await waitState(`cabinet.viewingId=${plugin.selectedId}`);
  const view = await until(s, box, (b) => b.lines[0] === 'demo-lint');
  const pluginState = await readState(s);
  check(
    s,
    'the plugin skill shows only its name, plugin and description, and its body is nowhere: not in the window, the page or the state',
    show(view.lines) === show(['demo-lint', 'demo-toolkit', 'Fake plugin skill for the demo cabinet. Lints a pretend file.', '外掛技能只顯示名稱和說明', '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單']) && !view.text.includes(SECRET) && !view.body.includes(SECRET) && !show(pluginState).includes(SECRET),
    view.lines,
  );
  await shot('plugin-skill');

  await key('Backspace');
  await waitState('cabinet.viewingId=null');
  // 12/9 第 5 點: the manual, the last tab, is fixed text: Enter reads a chapter at once.
  await key('ArrowRight');
  await waitState('cabinet.tab=manual');
  const chapters = await box();
  check(s, '→ once more shows the manual: every chapter by its title and summary, 怎麼走路 first', (await readState(s)).cabinet?.itemCount === MANUAL_CHAPTER_IDS.length && chapters.rows.length === MANUAL_CHAPTER_IDS.length && chapters.rows[0] === '▶ 怎麼走路 · 方向鍵和滑鼠' && chapters.rows.at(-1)!.startsWith('  常見問題 · '), chapters.rows);
  await shot('tab-manual');
  await key('ArrowDown');
  await waitState('cabinet.selectedId=objects');
  await key('Enter');
  await waitState('cabinet.viewingId=objects');
  const chapter = await box();
  check(s, 'Enter on 辦公室裡的東西 reads it: its title, the first objects and their keys, and the scroll hint', chapter.lines[0] === '辦公室裡的東西' && chapter.text.includes('終端機') && chapter.text.includes('按 M') && chapter.lines.at(-1) === '↑↓ 捲動 · PgUp PgDn 翻頁 · Esc 或 Backspace 回清單', chapter.lines);
  await shot('reading-manual');
  // The chapter is longer than the box (since 0.6.1 「模型 hook 設定」 pushed the cabinet off the first page): PgDn reads on.
  let page = chapter;
  for (let i = 0; i < 5 && !page.text.includes('檔案櫃'); i++) {
    await key('PageDown');
    page = await box();
  }
  check(s, 'PgDn reads on to the file cabinet under the same title, the hint still last', page.text.includes('檔案櫃') && page.lines[0] === chapter.lines[0] && page.lines[1] !== chapter.lines[1] && page.lines.at(-1) === chapter.lines.at(-1), page.lines);
  await shot('reading-manual-on');
  await key('Escape');
  await waitState('cabinet.viewingId=null');
  const backToChapters = await readState(s);
  check(s, 'Esc goes back to the chapters with 辦公室裡的東西 still selected', backToChapters.cabinet?.tab === 'manual' && backToChapters.cabinet.selectedId === 'objects', backToChapters.cabinet);
  await key('Escape');
  await waitState('cabinet=null');
  const shut = await box();
  const seen = await s.page.evaluate(() => (window as unknown as { __verifyCabinet: string[] }).__verifyCabinet);
  check(s, 'Esc closes the cabinet', shut.hidden === true, shut.hidden);
  check(s, 'no text the cabinet ever showed holds a drive-letter path or the plugin body', seen.length > 5 && seen.every((t) => !/[A-Za-z]:[\\/]/.test(t) && !t.includes(SECRET)), { texts: seen.length, offending: seen.filter((t) => /[A-Za-z]:[\\/]/.test(t) || t.includes(SECRET)) });
  check(s, 'no key pressed while the cabinet was open moved the player', keys.every((r) => sameTile(r.before.tile, beside) && sameTile(r.after.tile, beside) && r.walking.movingSamples === 0), keys.map((r) => ({ action: r.action, before: r.before.tile, after: r.after.tile, moving: r.walking.movingSamples })));

  const walked = await press('ArrowDown');
  check(s, 'once closed, the arrows walk again', sameTile(walked.after.player.tile, { x: beside.x, y: beside.y + 1 }), walked.record);
}
