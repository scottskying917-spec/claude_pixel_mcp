# Model switch

A small terminal stands on the floor at `{x:12,y:12}`. Next to it, Enter or Space opens the model switch menu, and `M` opens it anywhere. The menu lists Claude Code, then the Opus, Sonnet, Neon and Carbon models that `agy models` reports, at Medium and High only (12/8). Picking a row opens that CLI in a new terminal in the bound project, saves the choice as the controller, and moves Opus's quota to the matching source. While an agy model is the controller, Opus wears a small `AGY` badge left of its quota bar.

## Sub-features

- `terminal-open`: on any of the four tiles next to the terminal, Enter or Space opens the menu. It names the project folder (never its path) and lists `Claude Code (claude)` first, then Opus, Sonnet, Neon and Carbon at Medium and High (eight rows in that order; no Low, XHigh, Hydrogen or orchestrator, since 12/8), with the cursor on the current controller.
- `hotkey-open`: `M` opens the menu from any tile. With an agy model current, the cursor starts on that row, marked `（目前）`.
- `menu-focus-guard`: an open menu takes the arrow keys, so they move only the cursor and the player stays put. While another window has the focus, no key acts on the menu.
- `switch-to-agy`: Enter on `agy · Claude Opus 5.5 (High)` closes the menu, starts one terminal in the project running `agy --model claude-opus-5-5-high -i '<hand-off prompt>'`, and sets `state().controller` to `agy:claude-opus-5-5-high`.
- `opus-quota-switch`: under agy, Opus reads agy's Claude group instead of its statusline (the Gemini group when Neon or Carbon is the controller). Neon and Hydrogen keep their own reading.
- `opus-agy-badge`: under agy, Opus shows `AGY` left of its quota bar. No state field holds the badge, so screenshots prove it.
- `switch-back-claude`: choosing `Claude Code (claude)` starts a Claude Code terminal in the project, puts Opus back on its statusline, and removes the badge.
- `persist-controller`: each switch writes `controller.json` in the app's userData, after its terminal started.
- `quota-out-offer` (M5): when Opus's quota runs out while Claude Code is the controller, Opus comes over saying 「額度用完了，可以改用 agy Opus」. Its banner adds the hint 「點這裡（或按 M）打開切換選單」 and, unlike every other banner, takes a click. A click on it, a click on its toast, or `M` opens the menu with the cursor on `agy · Claude Opus 5.5 (High)` (or agy's first Opus row when there is no High one). Nothing switches until Enter. Main decides the preselection in `listModelOptions()` (`preferAgyOpus`) from the same snapshot as `controller`. Under an agy controller the summary is plain 「額度用完了」; its banner and toast still open the menu (to switch back to Claude Code, for example), with the cursor on the current controller. With another window open (log, cabinet), a banner or toast click changes nothing.
- `list-only-smoke`: done by hand on 2026-12-06 at 01:55. The user opened the menu in default mode. It listed Claude Code and the six real `claude-*` models, with no warning. Do not repeat it in a verify run.

## How to get to it (user POV)

- Start the office for a project (`npm run launch`, or `electron . --project <folder>`). Walk the player three tiles right from the spawn to stand above the terminal, then press Enter.
- Or press `M` anywhere in the office.
- Move the cursor with the up and down arrows, press Enter to switch, or press Esc to close the menu.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds, with the player on spawn `{x:9,y:11}`. The terminal sits on `{12,12}`, so three taps right reach `{12,11}` beside it.
- The switch needs a bound project. Create the folder with `--mkdir` and bind it with `-- --project`. Without a project the isolated app refuses the switch with `no project is bound`, and the journey stops before it presses any key.
- The fixture's `agy-models.txt` gives nine rows: `claude`, then `agy:claude-opus-5-5-medium`, `-high`, `agy:claude-sonnet-5-5-medium`, `-high`, `agy:gemini-4-neon-medium`, `-high`, and `agy:gemini-4-carbon-medium`, `-high`. `agy:claude-opus-5-5-high` is two rows below Claude Code.

- **Whole feature.** Run `D app --journey model-switch --mkdir "switch project; demo" -- --project "{tmp}/switch project; demo"`. It prints a `PASS` line per check and `RESULT PASS`. The journey takes these steps:
  1. It confirms that the app runs with `PIXEL_OFFICE_DATA_DIR` and the driver's fake terminal as `PIXEL_OFFICE_TERMINAL`, and reads the project from the app's `--project`.
  2. It writes fresh quota with `emit:` (`opus --used 10` and `neon --remaining 40`). Opus reads 45%, and Neon and Hydrogen read 40%.
  3. It taps ArrowRight to `{12,11}` and presses Enter. It waits for `modelMenu.selectedController=claude`, then checks `state().modelMenu` and the menu text. See `NN-menu-open.png`.
  4. It focuses a second window, presses ArrowDown and Enter, and checks that the menu did not change and no terminal started. Then it focuses the office again.
  5. It presses ArrowDown twice, waits for `modelMenu.selectedController=agy:claude-opus-5-5-high`, and checks that the player did not move. See `NN-menu-agy-opus.png`.
  6. It presses Enter and waits for `modelMenu.open=false` and `controller=agy:claude-opus-5-5-high`. It checks the first launch line and `controller.json`.
  7. It waits for Opus to read gray. See `NN-agy-gray.png`. Then `emit:"quota --model agy-claude --remaining 5"` turns Opus yellow at 5%, and Neon and Hydrogen equal their earlier reading. See `NN-agy-yellow.png` and the close-up `NN-agy-badge-closeup.png`.
  8. It walks back to the spawn, presses `m`, and waits for the cursor on `agy:claude-opus-5-5-high`. It presses ArrowUp twice and Enter, then waits for `controller=claude`.
  9. It checks that Opus reads normal at 45% again. See `NN-claude-again.png` and `NN-badge-gone-closeup.png`.
  10. It checks that `terminal-launches.jsonl` holds exactly two launches, agy Opus and then Claude Code, each with `cwd` set to the project. It checks that `controller.json` is `{ "controller": "claude" }`.
  11. (M5) `emit:"quota --model opus --used 100"` runs Opus out under Claude Code. It waits for `banner.offersSwitch=true` and checks the summary and the hint line. It clicks `#find-me-banner` and waits for `modelMenu.selectedController=agy:claude-opus-5-5-high`, with still two launches. See `NN-quota-out-menu.png`. Esc closes the menu, and the controller is still `claude` with no third launch.
- **By hand.** Run `D app --name switch-by-hand --mkdir "switch project; demo" --do "press:m wait-state:modelMenu.selectedController=claude press:ArrowDown press:ArrowDown wait-state:modelMenu.selectedController=agy:claude-opus-5-5-high press:Enter wait-state:controller=agy:claude-opus-5-5-high wait-state:creature:opus.quotaColor=gray shot:agy" -- --project "{tmp}/switch project; demo"`. It prints `RESULT PASS`, and the evidence dir holds one launch in `terminal-launches.jsonl` and `controller.json` with the agy id.
- **Close-ups.** The journey's close-ups clip the page at `{x:150,y:90}`, 240 by 210 pixels. The clip frames Opus, its quota bar, the countdown when there is one, and the `AGY` badge.
- **Proof.** Use `result.json` (each check with the state it read), `steps.jsonl` (every key with the player before and after, every `emit:` and `wait-state:`), `terminal-launches.jsonl`, `controller.json`, and the eight PNGs. `terminal.json` holds only the last launch, Claude Code.

## Gotchas

- Never press Enter in the menu of a real, non-isolated window. It opens a real terminal. For an agy row, that terminal runs `agy -i` with the hand-off prompt at once and spends quota. Verify runs reach the switch only through the driver's fake terminal.
- The fixture's agy Claude group has only 1970 resets, which the office reads as no data. Under agy, Opus therefore starts gray with no percentage. Drive its color with `emit:"quota --model agy-claude --remaining <N>"`.
- The fixture's agy file is old by its mtime, so Neon and Hydrogen start gray. The first emit to any agy model, `agy-claude` included, rewrites the file and makes them fresh. Emit `neon` first when a check needs Neon and Hydrogen to stay unchanged, as the journey does.
- Opening the menu asks main for the list again. Wait for `modelMenu.selectedController` before you press an arrow, or the key lands on a menu that has no rows yet.
- Wait on `modelMenu.open`, `modelMenu.selectedController`, `modelMenu.busy` and `controller`. There is no badge field to wait on, because the badge follows from `controller`.
- `--launch` always opens Claude Code, even when `controller.json` holds an agy model. The user decided this on 2026-12-07: switching to agy goes through the menu only.
- The toast click for Opus running out (main sends `office:open-model-menu` after `bringToFront`) is covered by `e2e/m5-quota-switch.spec.ts` and the `onToastClick` unit test; a verify run never shows a real toast. Clicking a real toast is a manual check in default mode.
- A restart that keeps the agy controller is covered by `e2e/m2.5-model-switch.spec.ts`, not by this journey. So are the no-wt console plan, refused ids, the busy menu, and the missing agy list.
- While agy is the controller, the office shows nothing of what agy does. agy sessions have no Claude Code hooks (plan D7).
- The fake terminal proves the exact plan, not what Windows Terminal, PowerShell or agy do with it. Whether agy receives the Chinese hand-off prompt intact is a manual check outside verify runs.
- Arrow keys need the office to have the OS focus. A walk that makes no progress fails with the window focus, and on a busy desktop that is environmental: rerun before concluding.
