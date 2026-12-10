# File cabinet

The cabinet `CC` stands at the top right of the office. Next to it, Enter or Space opens a read-only window with four tabs: the `CLAUDE.md` files (global and project), the skills (global and project, with their descriptions), the plugin skills (by plugin, name and description), and 「使用說明」, the office's own manual (12/9 第 5 點). Under its title the window says what it is for. Enter on a file reads it as plain text, with its title and a path that starts at `~`. A plugin skill shows only its name and description, never its body. Backspace or Esc goes back to the list with the same row selected, and Esc on the list closes the window. Nothing in the cabinet writes a file. The manual is fixed text in the renderer (`src/shared/manual.ts`): its chapters read at once, with no IPC, and the creatures' names in it come from the sprite manifest.

## Sub-features

- `cabinet-open`: on a tile next to a cabinet tile, Enter opens the `CLAUDE.md` tab. Away from it, Enter does nothing.
- `cabinet-about` (12/9 第 5 點): the second line, `.about`, reads `看 Claude Code 的設定檔、技能，和辦公室的使用說明（只能看，不能改）`.
- `cabinet-tabs`: ←/→ switch tabs, stopping at either end. The fixture lists `全域 · CLAUDE.md`, `專案 · CLAUDE.md` and `專案 · .claude/CLAUDE.md`; the skills `demo-review` and `demo-search` (全域) and `demo-deploy` (專案); and the plugin skill `demo-lint` from `demo-toolkit`.
- `cabinet-read`: Enter on a file shows its title, a `~` path and its text. ↑/↓/PageUp/PageDown scroll it, and `cabinet.scrollTop` follows.
- `cabinet-back`: Backspace (or Esc) from a file goes back to the list with the same row selected.
- `cabinet-plugin-name-only`: a plugin skill shows its name, its plugin, its description and the note `外掛技能只顯示名稱和說明`. Its body marker `SECRET_PLUGIN_BODY_MUST_NOT_APPEAR` never reaches the window, the page or the state, because main never sends it.
- `cabinet-manual` (12/9 第 5 點): the last tab lists seven chapters as `<title> · <summary>`: 怎麼走路, 辦公室裡的東西, 角色和顏色, AI 找我, 分工板, 第一次設定, 常見問題. Enter reads one with no path line and the file's scroll keys; Esc or Backspace goes back to the same row. `cabinet.selectedId` and `viewingId` are the chapter ids (`walking`, `objects`, `creatures`, `find-me`, `workflow-board`, `setup`, `faq`), not opaque ids. The tutorial's last page opens the cabinet straight on this tab: Enter there (see [tutorial](./tutorial.md)); the model switch menu's 「使用說明」 row opens the tutorial.
- `cabinet-no-full-path`: no text the window shows holds a path with a drive letter.
- `cabinet-keys-stay-inside`: while the cabinet is open the arrows, Enter, Backspace and Esc act on it only, and the player stands still. Once it closes the arrows walk again.

## How to get to it (user POV)

- Walk the player to a tile next to the cabinet, for example the tile below its left half, and press Enter.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds, with the player on spawn `{x:9,y:11}`. The cabinet sits on `{16,1}` and `{17,1}`, so `{16,2}` is next to it and not next to the file icon `{15,1}`.
- In isolated mode the cabinet reads `<dataDir>/cabinet/`, the fixture's `cabinet/` copied with the data dir. `cabinet/project` stands in for the project, and `cabinet/plugins/installed_plugins.json` installs `demo-toolkit` by a relative path.

- **Whole feature.** Run `D app --journey file-cabinet`. It prints a `PASS` line per check and `RESULT PASS` in about 10 s. The journey takes these steps:
  1. It starts recording every text `#file-cabinet` shows, with a `MutationObserver` that only reads.
  2. It taps ArrowRight to `x:16` and ArrowUp to `{16,2}`, presses Enter and waits for `cabinet.itemCount=3`. It checks the three `CLAUDE.md` rows, the about line, and the tabs line ending in `使用說明`. See `NN-tab-claude-md.png`.
  3. ArrowRight, then `cabinet.tab=skills`: it checks the three skill rows with their scopes and descriptions. See `NN-tab-skills.png`.
  4. ArrowRight, then `cabinet.tab=plugins`: it checks the one row `▶ demo-toolkit · demo-lint · Fake plugin skill …`. See `NN-tab-plugins.png`.
  5. ArrowLeft and ArrowDown select `demo-search`. Enter opens it, and it waits for `cabinet.viewingId` to equal the selected id. It checks the title `demo-search`, a path matching `~\…\cabinet\skills\demo-search\SKILL.md`, and the body line `# Demo search`. See `NN-reading-skill.png`.
  6. Backspace, then `cabinet.viewingId=null`: it checks that `demo-search` is still the selected row and id.
  7. ArrowRight to the plugins tab and Enter on `demo-lint`. It checks that the window shows exactly the name, the plugin, the description, the note and the hint, and that the secret marker is in neither the window, the page text nor the state. See `NN-plugin-skill.png`.
  8. Backspace, then ArrowRight, then `cabinet.tab=manual`: it checks the seven chapter rows, `▶ 怎麼走路 · 方向鍵和滑鼠` first. See `NN-tab-manual.png`. ArrowDown and Enter read 辦公室裡的東西 (`cabinet.viewingId=objects`): the title, the terminal, `按 M` and the scroll hint. See `NN-reading-manual.png`. The chapter is longer than the box, so PgDn reads on (at most five times) until the cabinet shows, under the same title and with the hint still last. See `NN-reading-manual-on.png`. Esc goes back with `objects` still selected.
  9. Esc, then `cabinet=null`. It checks that the window is hidden, that none of the recorded texts holds `X:\` or `X:/` or the secret, and that every key pressed while the window was open left the player on `{16,2}` with no walking frame.
  10. ArrowDown walks one tile, so the keys are back with the player.
- **By hand.** Seven taps right and nine taps up reach `{16,2}`: run `D app --name cabinet-by-hand --do "press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:Enter wait-state:cabinet.itemCount=3 shot:cabinet state"`. The window opens on the `CLAUDE.md` tab, and the state file shows `cabinet`.
- **Proof.** Use `result.json` (each check with the lines it read), `steps.jsonl` (every key with the player before and after), and the seven PNGs.

## Gotchas

- The fixture's files are what the journey asserts. A run that needs a bigger file, or a broken plugin index, writes it into its own data dir copy with `--set`, never into `fixtures/demo-data/`. `e2e/m3-cabinet.spec.ts` covers the 256 KB truncation note, scrolling, the empty tab and the unreadable index; `e2e/m11-help.spec.ts` covers the manual opened from the menu, a long chapter scrolling, and the about line of all four windows.
- `cabinet.selectedId` and `cabinet.viewingId` are opaque ids from main on the file tabs. Read them from the state, never build them. On the manual they are the chapter ids.
- Esc in a file goes back to the list first; a second Esc closes the window. Wait on `cabinet.viewingId=null` between them.
- The card, the model switch menu and the log window cannot open while the cabinet is open; a click outside it (the file icon, for example) only closes it (12/10 第 8 點). `e2e/m3-cabinet.spec.ts` covers that; this journey does not.
- What the real `~/.claude` lists (real skills, real plugins under `~/.claude/plugins/`) is a manual check in default mode with the user present. A verify run never reads the real `~/.claude`.
- Verify runs count the office as focused while no window of the app has the OS focus (優化第 3 點), so another program in front never eats a key. A walk that makes no progress fails with the window focus: `app: false` means another window of the app holds it, `app: true` that the office ignored the key. Either is a finding, not the desktop.
