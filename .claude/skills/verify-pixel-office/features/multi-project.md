# Several projects

Sessions from several projects share one office (M4 D7). A HUD on the top wall lists them, `專案：alpha · beta`, the project the office was opened for first. While two or more projects have a session, each busy creature carries a short tag of its project right of its head. Each card shows its own project. Grok reads the 額度 block of every watched project's `.ai/STATE.md`, so one project saying Grok is out turns Grok red. Only folder names show: never a path, a cwd, or any other text of a STATE.md. The file cabinet and the model menu stay on the bound project.

## Sub-features

- `projects-hud`: `#project-hud` reads `專案：<names>` in `state().projects` order: the bound project first, even with no session, then each active session's project. It never takes the focus.
- `projects-switch`: a click on `#project-hud` (pointer cursor, its border lights on hover, title `點這裡換專案資料夾`) asks for a folder, the bound one first, remembers it in `launcher.json`, and restarts the app with `--launch --project <folder>`: Claude Code opens there and the office is bound to it. A cancel, the same folder, a click while the menu, the log or the cabinet is open, or one while an update downloads or installs change nothing. In isolated mode the dialog reads `<dataDir>/pick-folder.txt` (no file: a cancel) and the restart appends its arguments to `<dataDir>/relaunches.jsonl` instead of quitting; `e2e/m7-project-switch.spec.ts` covers it.
- `projects-tags`: with two or more projects active, each busy creature with a project shows `#label-layer .project-label`, beside its head and below the top of the head. One project, or idle creatures: no tags.
- `projects-card`: each card shows `專案：<its project>`.
- `projects-grok`: Grok turns red when any watched project's STATE.md 額度 block says Grok is out; `projects[].grokExhausted` marks which one.
- `projects-end`: a `SessionEnd` drops its project from the HUD (a session also ends 30 minutes after its last event), and the tags go once one project is left.
- `projects-no-leak`: neither the dump nor the page text holds a path of the run or STATE.md free text.
- `projects-hud-clear`: the HUD covers none of the inspect card, the log window and the model menu, which are drawn over it.
- `projects-bound`: the model menu names the bound project, never another session's.

## How to get to it (user POV)

- Open the office for one project (`npm run launch` or `electron . --project <folder>`) and work in Claude Code in another project too. Both names show at the top, and busy creatures wear their project's tag.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds. The run binds `alpha`, a folder inside the data dir, with `-- --project "{tmp}/data/alpha"`. In isolated mode every event's `cwd` must lie inside the data dir, or the office reads no STATE.md from it.
- The journey writes `alpha/.ai/STATE.md` and `beta/.ai/STATE.md` in the data dir itself, each with a task and a phase in free text holding a marker, then a 額度 block. `beta`'s first block has a `neon` line only, so Grok is not out yet. Nothing goes in `fixtures/demo-data/`.

- **Whole feature.** Run `D app --journey multi-project -- --project "{tmp}/data/alpha"`. It prints a `PASS` line per check and `RESULT PASS` in about 45 s. Without the bound project it stops at once with the command to use. The journey takes these steps:
  1. The HUD reads `專案：alpha`, `projects` is `[{ name: "alpha", sessions: 0, grokExhausted: false }]`, Grok is not red, and no tag shows.
  2. Hook payloads with a `session_id` and a `cwd`: a subagent start from session `s-alpha` in `alpha`, and a subagent start and an Edit from `s-beta` in `beta`. The HUD reads `專案：alpha · beta`, and `projects` lists both with one session each. See `NN-hud-two-projects.png`.
  3. Once both subagents sit, three tags show: `alpha` beside the subagent on `{2,7}`, `beta` beside Opus on `{5,4}`, and `beta` beside the subagent on `{14,7}`, each placed from its screen position. See `NN-project-tags.png`.
  4. The player walks up to `y:6`, then left to `{2,6}`: the alpha subagent's card shows `專案：alpha`. The dump and the page text hold no form of the run's temp path (as is, with `/`, JSON-escaped, or its folder name), no marker, and no `任務` or `階段`. Then right to `{14,6}`: the beta subagent's card shows `專案：beta`, and the HUD's box does not overlap it. See `NN-card-beta.png`.
  5. `beta`'s STATE.md is rewritten with a `grok` line. Grok turns red, and `projects` marks only `beta` `grokExhausted`. See `NN-grok-red.png`.
  6. The player walks to `{15,2}` below the file icon and presses Enter: the log window opens clear of the HUD (see `NN-log-window.png`), and Esc closes it. `m` opens the model menu: it names `專案 alpha`, never `beta`, and is clear of the HUD (see `NN-model-menu.png`). Esc closes it. The leak check runs again.
  7. A `SessionEnd` from `s-beta`. The HUD reads `專案：alpha`, `projects` is `[{ name: "alpha", sessions: 1, grokExhausted: false }]`, every tag is gone, and the beta subagent still works with project `beta`. See `NN-one-project-no-tags.png`. The leak check runs a last time, and the guards saw no real toast.
- **Proof.** Use `result.json` (the HUD text, `projects`, the tags with their tiles, the boxes compared), `steps.jsonl` (each `hook:` step with its session and project), and the seven PNGs.

## Gotchas

- `--mkdir` makes folders under `{tmp}`, not inside the data dir, and writes no STATE.md, so the journey makes its own two projects. Bind `{tmp}/data/alpha` exactly.
- In isolated mode the bound project's own STATE.md is the data dir's `STATE.md` (the fixture's, whose Grok reset has passed). `alpha/.ai/STATE.md` is read only once an event comes from `alpha`.
- The dump says `seated` as the last step starts; a tag rides with the sprite until that step ends, so the journey polls until each tag sits beside its tile.
- The file cabinet staying on its bound project, the banner clear of the HUD, a session timing out after 30 minutes, the 16-project cap and the junction check on a `cwd` are covered by `e2e/m4-multi-project.spec.ts` and the unit tests, not by this journey.
- Arrow keys need the office to have the OS focus. A walk that makes no progress fails with the window focus, and on a busy desktop that is environmental: rerun before concluding.
