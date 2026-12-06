# File cabinet

The cabinet `CC` stands at the top right of the office. Next to it, Enter or Space opens a read-only window with three tabs: the `CLAUDE.md` files (global and project), the skills (global and project, with their descriptions), and the plugin skills (by plugin, name and description). Enter on a file reads it as plain text, with its title and a path that starts at `~`. A plugin skill shows only its name and description, never its body. Backspace or Esc goes back to the list with the same row selected, and Esc on the list closes the window. Nothing in the cabinet writes a file.

## Sub-features

- `cabinet-open`: on a tile next to a cabinet tile, Enter opens the `CLAUDE.md` tab. Away from it, Enter does nothing.
- `cabinet-tabs`: ←/→ switch tabs. The fixture lists `全域 · CLAUDE.md`, `專案 · CLAUDE.md` and `專案 · .claude/CLAUDE.md`; the skills `demo-review` and `demo-search` (全域) and `demo-deploy` (專案); and the plugin skill `demo-lint` from `demo-toolkit`.
- `cabinet-read`: Enter on a file shows its title, a `~` path and its text. ↑/↓/PageUp/PageDown scroll it, and `cabinet.scrollTop` follows.
- `cabinet-back`: Backspace (or Esc) from a file goes back to the list with the same row selected.
- `cabinet-plugin-name-only`: a plugin skill shows its name, its plugin, its description and the note `外掛技能只顯示名稱和說明`. Its body marker `SECRET_PLUGIN_BODY_MUST_NOT_APPEAR` never reaches the window, the page or the state, because main never sends it.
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
  2. It taps ArrowRight to `x:16` and ArrowUp to `{16,2}`, presses Enter and waits for `cabinet.itemCount=3`. It checks the three `CLAUDE.md` rows. See `NN-tab-claude-md.png`.
  3. ArrowRight, then `cabinet.tab=skills`: it checks the three skill rows with their scopes and descriptions. See `NN-tab-skills.png`.
  4. ArrowRight, then `cabinet.tab=plugins`: it checks the one row `▶ demo-toolkit · demo-lint · Fake plugin skill …`. See `NN-tab-plugins.png`.
  5. ArrowLeft and ArrowDown select `demo-search`. Enter opens it, and it waits for `cabinet.viewingId` to equal the selected id. It checks the title `demo-search`, a path matching `~\…\cabinet\skills\demo-search\SKILL.md`, and the body line `# Demo search`. See `NN-reading-skill.png`.
  6. Backspace, then `cabinet.viewingId=null`: it checks that `demo-search` is still the selected row and id.
  7. ArrowRight to the plugins tab and Enter on `demo-lint`. It checks that the window shows exactly the name, the plugin, the description, the note and the hint, and that the secret marker is in neither the window, the page text nor the state. See `NN-plugin-skill.png`.
  8. Backspace, then Esc, then `cabinet=null`. It checks that the window is hidden, that none of the recorded texts holds `X:\` or `X:/` or the secret, and that every key pressed while the window was open left the player on `{16,2}` with no walking frame.
  9. ArrowDown walks one tile, so the keys are back with the player.
- **By hand.** Seven taps right and nine taps up reach `{16,2}`: run `D app --name cabinet-by-hand --do "press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowRight press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:ArrowUp press:Enter wait-state:cabinet.itemCount=3 shot:cabinet state"`. The window opens on the `CLAUDE.md` tab, and the state file shows `cabinet`.
- **Proof.** Use `result.json` (each check with the lines it read), `steps.jsonl` (every key with the player before and after), and the five PNGs.

## Gotchas

- The fixture's files are what the journey asserts. A run that needs a bigger file, or a broken plugin index, writes it into its own data dir copy with `--set`, never into `fixtures/demo-data/`. `e2e/m3-cabinet.spec.ts` covers the 256 KB truncation note, scrolling, the empty tab and the unreadable index.
- `cabinet.selectedId` and `cabinet.viewingId` are opaque ids from main. Read them from the state, never build them.
- Esc in a file goes back to the list first; a second Esc closes the window. Wait on `cabinet.viewingId=null` between them.
- The card, the model switch menu and the log window cannot open while the cabinet is open. `e2e/m3-cabinet.spec.ts` covers that; this journey does not.
- What the real `~/.claude` lists (real skills, real plugins under `~/.claude/plugins/`) is a manual check in default mode with the user present. A verify run never reads the real `~/.claude`.
- Arrow keys need the office to have the OS focus. A walk that makes no progress fails with the window focus, and on a busy desktop that is environmental: rerun before concluding.
