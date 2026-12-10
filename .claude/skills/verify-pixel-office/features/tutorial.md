# Tutorial (12/10 第 7 點)

The 新手教學 window teaches the office like a game's first steps: one picture a page and at most two short lines under it, nine pages (歡迎, 走路, 看誰在做事, AI 找你, 專案分頁, 換主控, 額度, 分工板, 控制台). ←→ turn the page and stop at both ends, Enter goes on, Esc closes, and on the last page Enter opens the full manual in the file cabinet's 「使用說明」 tab. The menu's 「使用說明」 opens it, and a first start opens it by itself once.

The pages are `src/shared/tutorial.ts`. The window is `src/renderer/tutorial-window.ts`: its keys and pages, `tutorialView` for what it shows, and `openAtStart` for what a start opens by itself. Main keeps whether it was seen in `settings.json` (`src/shared/office-settings.ts`): `<data dir>/settings.json` in isolated mode, userData otherwise. The pictures are `assets/tutorial/NN-<page>.png`, 480×300, taken by `npm run tutorial-shots` (`scripts/tutorial-shots.ts`) from the isolated office on demo data. Run it again when the office changes; a picture that no longer matches the office is not a test failure.

## Sub-features

- `tutorial-open`: on the M menu's home step, ↑ from 「切換模型」 wraps to 「使用說明」, and Enter closes the menu and opens the tutorial on page 1 (`tutorial.page=1`, `tutorial.id=welcome`).
- `tutorial-pages`: each page shows `新手教學 · <title>`, its picture (`./tutorial/NN-<page>.png`, `alt` set to what it shows, loaded at 480×300), one or two lines, and `N / 9　←→ 換頁 · Enter 下一頁 · Esc 關閉`; the last says `← 上一頁 · Enter 打開完整使用說明 · Esc 關閉`. Every text is set with `textContent`.
- `tutorial-keys`: ← on page 1 and → on page 9 stay put; a held arrow turns one page. While it is open no key reaches the player.
- `tutorial-manual`: Enter on page 9 closes it and opens the cabinet on its manual (`cabinet.tab=manual`, `selectedId` `walking`).
- `tutorial-close`: Esc closes it from any page; a left click outside its box closes it and does nothing else (12/10 第 8 點); a click inside does nothing.
- `tutorial-first-start`: with no `settings.json` saying `"tutorialSeen": true`, a start opens it by itself and writes that at once, so the next start does not. When the setup window opens by itself too, the tutorial waits until that one closes. `--dump-state` never opens it and writes nothing.

## How to get to it (user POV)

- Press M, press ↑ once to 「使用說明」, and press Enter.
- Or start the office for the first time.

## Driving it with drive.ts

Preconditions:

- The demo data's `settings.json` says the tutorial was seen, so it never opens over another journey. This one takes that away with `--set 'settings.json={}'`.
- `npm run build` has copied `assets/tutorial/` into `dist/tutorial/`.

- **Whole feature.** Run `D app --journey tutorial --set 'settings.json={}'`. It prints a `PASS` line per check and `RESULT PASS` in about 15 s:
  1. The tutorial opens by itself on page 1, and `<data dir>/settings.json` turns to `"tutorialSeen": true`. ← stays on page 1.
  2. → through every page: each page's picture loads at 480×300 with its `alt`, and the title, the lines and `N / 9` match `TUTORIAL_PAGES`. See `NN-page-01-welcome.png` to `NN-page-09-console.png`.
  3. → on page 9 stays there, and the player never moved.
  4. Enter opens the cabinet on its manual; Esc closes it.
  5. M, ↑, Enter opens the tutorial again; a click on the floor at `{2,12}`, outside its box, closes it and walks nowhere. See `NN-closed-by-click.png`.
- **Proof.** `result.json`, `steps.jsonl` and the screenshots. Look at every page's screenshot: the picture sits inside the window with its two lines under it.

## Covered elsewhere

- `e2e/m18-tutorial.spec.ts`: the menu opens it, every page's picture loads, both ends stop, Esc closes, a click inside does nothing and one outside closes it, the first start opens it once and the next does not, and it waits for the setup window. Screenshots under `test-results/m18-tutorial/`.
- `e2e/m11-help.spec.ts`: 「使用說明」 to the tutorial's last page and on to the cabinet's manual.
- The `model-switch` journey's 「使用說明」 step goes the same way.
- Unit tests: `src/renderer/tutorial-window.test.ts`, `src/shared/tutorial.test.ts` (every picture there at 480×300, about 1 MB in all), `src/shared/office-settings.test.ts`.

## Gotchas

- `npm run tutorial-shots` builds, then drives its own isolated office (fake terminal, fake CLIs on `PIXEL_OFFICE_PATH`, projects `alpha` and `beta` in the data dir). It refuses a picture while the page or the state shows a path of its run, the home folder, the account name, or another room. It writes all nine and deletes any other PNG in `assets/tutorial/`.
- Do not run it during a full `npx playwright test`: both want the keyboard focus.
