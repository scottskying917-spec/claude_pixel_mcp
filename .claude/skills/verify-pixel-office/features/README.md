# Pixel Office verification map

This directory is the maintained source for verifying what a Pixel Office user can see and do. Read this index before you drive the app, then use the matching feature file as the recipe. `D` below stands for `node .claude/skills/verify-pixel-office/scripts/drive.ts`, run from the repo root.

## Baseline preconditions

- `npm run build` has run since the last change under `src/`. The driver refuses a stale build.
- Every run gets a fresh temp copy of `fixtures/demo-data` as `PIXEL_OFFICE_DATA_DIR`, plus a fake terminal. The driver sets both. Never drive default mode or the user's own window.
- The demo data holds Opus at 40% of its 5h window and 55% of its 7d window used, Neon/Hydrogen at 8% left (weekly 60%), Grok exhausted in `STATE.md`, 5 events, and a cabinet: a global `CLAUDE.md` and two skills, a project with two `CLAUDE.md` files and one skill, and one plugin skill whose body must never show.
- The running office reads that data as old. Opus and Sonnet start gray, because the statusline's `updated_at` is 2026-12-04. Neon and Hydrogen start gray too, because the office dates agy data by the file's mtime, which the copy keeps from the checkout (a checkout under 5 minutes old shows them yellow at 8%). Grok starts normal with no percentage, because its `STATE.md` reset has passed. Every creature starts idle, because the replayed work timed out. M2 journeys write fresh data with `emit:` first.
- The office opens with the player on `{x:9,y:11}` facing down, and the creatures at opus `{5,4}`, neon `{8,4}`, hydrogen `{11,4}`, grok `{14,4}`, sonnet `{17,4}`, each with a desk one tile below. The model switch terminal stands on `{12,12}`, the file icon `f` on `{15,1}`, and the cabinet on `{16,1}` and `{17,1}`.
- Claude Code is the controller, and there is no `controller.json` yet. The fixture's `agy-models.txt` lists Gemini models and six `claude-*` models, and the menu shows only the `claude-*` ones. The fixture's agy Claude group has only 1970 resets, so under an agy controller Opus starts gray.
- The cast, by creature id: opus is Koru (an owl), neon is Prizu (a red snake), hydrogen is Piko (a droplet), grok is Zixi (a star), sonnet is Melo (a bunny; each subagent is drawn as another Melo, M4 D6), and the player is Shiro.

## Driving conventions

- Window features go through `D app`, and one-shot CLI modes through `D cli`.
- Keys go through the real keyboard. Never write to the world state.
- Data goes into the data dir while the window is open: `emit:` and `emit-hook:` run `scripts/emit.ts`, and `wait-state:` polls the state until the change lands. Prefer `wait-state:` to a fixed `wait:`.
- Treat every command as literal, including the quotes around folder names.

## Proof and skip reporting

- A window proof pairs each key with the player before and after (`steps.jsonl`), and adds screenshots and the state JSON.
- A CLI proof is the args, exit code, stdout and stderr (`cli.json`), or the `--out` file.
- A launcher proof includes the side effects `terminal.json` and `launcher.json`, not only the window.
- A model switch proof includes `terminal-launches.jsonl` (every terminal the run started, in order) and `controller.json`, plus screenshots for the `AGY` badge.
- A live-data proof pairs each `emit:` with its output and each `wait-state:` with the value it saw and how long it waited (`steps.jsonl`).
- An 「AI 找我」 proof includes what the toast and sound guards saw (in `result.json`): no real toast, and every sound at volume 0.
- Report the evidence dir and the feature ID with every result.
- Report an unreachable path with the attempted command and the unmet precondition. Do not report a skipped entry point as verified through another one.

## Features

- [Player movement](./player-movement.md): arrow-key walking, collision with walls, desks and creatures, the held-key walk cycle, and the focus guard. Journey `player-move`.
- [Launcher](./launcher.md): `--launch --project` opens the terminal in the project, then the office, and refuses a missing folder.
- [Doctor and data sources](./doctor-data-sources.md): `--doctor` in isolated mode, a missing data dir, a corrupt file, and data injected with `emit.ts`.
- [Dump state](./dump-state.md): `--dump-state` prints the office from a hidden window and exits.
- [Quota colors](./quota-red.md): yellow under 10%, red with a running countdown at 0%, Neon and Hydrogen together, gray when stale, 1970 as no data, and Opus reading only its statusline. Journey `quota-red`.
- [Live activity](./live-activity.md): the six states and their cues, the permission `!` bubble, `agy -p` and `grok -p` detection, subagents with their real model, and the work timeout. Journey `live-activity`.
- [Inspect card](./inspect-card.md): walking up to a busy creature opens a card that says in plain Chinese what it is doing (never a command), an idle one opens none, and walking away closes it. Journey `inspect-card`.
- [Model switch](./model-switch.md): the terminal or `M` opens the menu, a row switches to agy Opus 5.5 High through the fake terminal, Opus's quota source and `AGY` badge follow, and Claude Code switches back. Journey `model-switch`.
- [AI 找我](./find-me.md): an Opus Stop walks Opus over to say 「找你！」 with the banner, a counted toast and a muted sound; a finished grok call walks Grok over to say 「做完了！」 without them; both go back to their seats; the log window by `f` lists both calls newest first, in plain words. Journey `find-me`.
- [File cabinet](./file-cabinet.md): Enter beside the cabinet opens the `CLAUDE.md`, skills and plugin skills tabs; a skill reads with its `~` path; Backspace keeps the row; a plugin skill shows only its name and description; no full path shows and the player stands still. Journey `file-cabinet`.

