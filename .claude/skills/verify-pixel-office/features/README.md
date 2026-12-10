# Pixel Office verification map

This directory is the maintained source for verifying what a Pixel Office user can see and do. Read this index before you drive the app, then use the matching feature file as the recipe. `D` below stands for `node .claude/skills/verify-pixel-office/scripts/drive.ts`, run from the repo root.

## Baseline preconditions

- `npm run build` has run since the last change under `src/`. The driver refuses a stale build.
- Every run gets a fresh temp copy of `fixtures/demo-data` as `PIXEL_OFFICE_DATA_DIR`, plus a fake terminal, and `PIXEL_OFFICE_FAKE_EXE` names `{tmp}/Programs/Pixel Office/Pixel Office.exe` as the installed exe for the one-click setup (never run). The driver sets all three. The fixtures hold no `home` folder, so the setup reads Claude Code and agy as not installed and never opens by itself; the `setup` journey makes one with `--set`. Never drive default mode or the user's own window.
- The demo data holds Opus at 40% of its 5h window and 55% of its 7d window used, Neon/Hydrogen at 8% left (weekly 60%), Grok exhausted in `STATE.md`, 5 events, and a cabinet: a global `CLAUDE.md` and two skills, a project with two `CLAUDE.md` files and one skill, and one plugin skill whose body must never show.
- The running office reads that data as old. Opus and Sonnet start gray, because the statusline's `updated_at` is 2026-12-04. Neon and Hydrogen start gray too, because the office dates agy data by the file's mtime, which the copy keeps from the checkout (a checkout under 5 minutes old shows them yellow at 8%). Grok starts normal with no percentage, because its `STATE.md` reset has passed. Every creature starts idle, because the replayed work timed out. M2 journeys write fresh data with `emit:` first.
- The office opens with the player on `{x:9,y:11}` facing down, and the creatures at opus `{5,4}`, neon `{8,4}`, hydrogen `{11,4}`, grok `{14,4}`, sonnet `{17,4}`, each with a desk one tile below. The model switch terminal stands on `{12,12}`, the file icon `f` on `{15,1}`, the cabinet on `{16,1}` and `{17,1}`, and the workflow board `W` (M8) on `{9,1}` and `{10,1}`.
- M4 added the subagents' spots and the idle walkers' room (`parseOffice` in `src/shared/office.ts`): guest seats `{2,7}`, `{14,7}` and `{17,7}`, each with a desk one tile below; waiting tiles `{3,8}`, `{4,8}`, `{12,8}`, `{13,8}` and `{18,8}`; the doors `{9,13}` and `{10,13}` in the bottom wall; and the pantry, `{1,2}` to `{4,3}`, below its counter.
- Every desk monitor starts `off`, and no creature idles: a run idles only with `--idle-ms` (the `idle` journey). The HUD at the top is hidden until a session names a project, unless the app is bound to one with `--project`.
- Claude Code is the controller, and there is no `controller.json` yet. The fixture's `agy-models.txt` lists every agy model, and the menu shows one row per model (12/9): Claude Code's four aliases, then all twenty agy models in eight rows, each row's effort picked with ←→. The fixture's agy Claude group has only 1970 resets, so under an agy Opus or Sonnet controller Opus starts gray; under agy Neon or Carbon it reads the Gemini group, like Neon.
- The cast, by look (12/9 第 3 點; `creatures[].look`): one vendor is one animal in its own palette. Claude's owls are Koru (opus, orange), Melo (sonnet, mint), Lumi (haiku, lime) and Vela (fable, royal blue); Gemini's snakes are Prizu (neon, red), Piko (hydrogen, ice blue) and Cinda (carbon, near-black with ember); grok is Zixi (a violet star); the player is Shiro. The five desks stay by model id; the controller's desk and each subagent wear the model they run.

## Driving conventions

- Window features go through `D app`, and one-shot CLI modes through `D cli`.
- Keys go through the real keyboard, and clicks through the real mouse (`click:<x>,<y>`). Never write to the world state.
- Data goes into the data dir while the window is open: `emit:` and `emit-hook:` run `scripts/emit.ts`, and `wait-state:` polls the state until the change lands. Prefer `wait-state:` to a fixed `wait:`.
- Treat every command as literal, including the quotes around folder names.

## Proof and skip reporting

- A window proof pairs each key with the player before and after (`steps.jsonl`), and adds screenshots and the state JSON.
- A CLI proof is the args, exit code, stdout and stderr (`cli.json`), or the `--out` file.
- A launcher proof includes the side effects `terminal.json` and `launcher.json`, not only the window.
- A model switch proof includes `terminal-launches.jsonl` (every terminal the run started, in order) and `controller.json`, plus screenshots for the `AGY` badge.
- A live-data proof pairs each `emit:` with its output and each `wait-state:` with the value it saw and how long it waited (`steps.jsonl`).
- An 「AI 找我」 proof includes what the toast and sound guards saw (in `result.json`): no real toast, and every sound at volume 0.
- A monitor or `zzz` proof reads screen pixels at known points and records each one in `result.json`, beside the dump field it backs.
- A walk proof for a step too short to poll for (a door, a visitor's first tile) comes from a page-side trace sampled every 50 ms, recorded as `visit@x,y:facing`.
- Report the evidence dir and the feature ID with every result.
- Report an unreachable path with the attempted command and the unmet precondition. Do not report a skipped entry point as verified through another one.

## Features

- [Player movement](./player-movement.md): arrow-key walking, collision with walls, desks and creatures, the held-key walk cycle, and the focus guard. Journey `player-move`. Left-click walking (12/9 第 6 點): a click walks the player to the floor, an object (then opens it) or a creature (then faces it and its card shows), an arrow takes over, and an open window ignores clicks. Journey `click-walk`.
- [Launcher](./launcher.md): `--launch --project` opens the terminal in the project, then the office, and refuses a missing folder; with no `--project` it opens the last project, asks only the first time, and `--updated` opens the office alone.
- [Doctor and data sources](./doctor-data-sources.md): `--doctor` in isolated mode, a missing data dir, a corrupt file, and data injected with `emit.ts`.
- [Dump state](./dump-state.md): `--dump-state` prints the office from a hidden window and exits.
- [Quota colors](./quota-red.md): yellow under 10%, red with a running countdown at 0%, Neon and Hydrogen together, gray when stale, 1970 as no data, and Opus reading only its statusline. Journey `quota-red`.
- [Live activity](./live-activity.md): the six states and their cues, the permission `!` bubble, `agy -p` and `grok -p` detection, subagents with their real model, and the work timeout. Journey `live-activity`.
- [Inspect card](./inspect-card.md): walking up to a busy creature opens a card that says in plain Chinese what it is doing (never a command), an idle one opens a 「閒置中」 card only while the player faces it, and walking away closes it. Journey `inspect-card`.
- [Packaging](./packaging.md): `npm run dist` builds the Pixel Office installer (no portable exe) with `app-update.yml` after the privacy scan; the packaged app launches on a double-click, runs the hook as `--hook`, and writes `hook-snippet.json`; `scripts/release.ts` publishes to GitHub Releases. Covered by `npm run e2e:packaged`, not by a journey.
- [Workflow board](./workflow-board.md): the whiteboard above the spawn opens the 分工板; each role's options with 「（推薦）」 and their weekly quota, a paused one grayed; templates and an expiry; Enter writes the Claude Code rules file (inside the data dir in a verify run); a weekly reset brings Neon or Opus over, and an expiry offers the way back. Journey `workflow-board`.
- [Auto-update](./auto-update.md): a new version shows a banner and a glowing box; a click on either, or Enter by the box, downloads with progress and installs silently into the same folder; a failed download says why and retries; ✕ closes the banner. Isolated runs use `fake-update.json`. Journey `auto-update`.
- [Model switch](./model-switch.md): the terminal or `M` opens the menu, a row switches to agy Opus 5.5 High through the fake terminal, ←→ picks a row's effort, Claude Code starts with `--model` and `--effort`, Opus's quota source and `AGY` badge follow, and Claude Code switches back; Opus running out under Claude Code offers agy Opus through a clickable banner (M5); its 「使用說明」 row opens the cabinet's manual. Journey `model-switch`.
- [AI 找我](./find-me.md): an Opus Stop walks Opus over to say 「找你！」 with the banner, a counted toast and a muted sound; a finished grok call walks Grok over to say 「做完了！」 without them; both go back to their seats; the log window by `f` lists both calls newest first, in plain words. Journey `find-me`.
- [Desk monitor](./desk-monitor.md): each desk's monitor glows blue, orange, cyan, purple, green or white by its creature's tool and state, off when idle, read from the dump and off the screen; a subagent lights its guest desk; a busy creature's card shows 專案 and 更早. Journey `desk-monitor`.
- [Idle creatures](./idle.md): with `--idle-ms` idle creatures doze with a `zzz` or stand in the pantry; only a seated one blocks the player; new work wakes or walks them back; an 「AI 找我」 call walks one from the pantry to the player and back to its seat. Without the option nobody idles. Journey `idle`.
- [Subagents](./subagents.md): each subagent walks in at a door to a guest seat, then a waiting tile, in its model's look; one that finishes reports 「做完了！」 and leaves by a door; the waiting one moves up; one that times out leaves without visiting; Melo stays at desk 5; past eight, 「+N」 at the doors opens the subagent list. Journey `subagents`.
- [Several projects](./multi-project.md): the HUD lists the projects, the bound one first, and a click on it switches the project; busy creatures wear project tags while two are active; each card shows its project; Grok reads every STATE.md; no path or STATE.md text leaks; the HUD covers no window. Journey `multi-project`.
- [One-click setup](./setup.md) (12/9 第 1 點): a first start with Claude Code and agy in the isolated home opens 「一鍵設定」 by itself; Space checks, Enter lists the files, a second Enter writes the office's hooks, wraps the user's status line and adds agy's block, each file backed up; closing it keeps it shut until the state changes; M opens it again; 全部拿掉 puts the settings back byte for byte; `--unsetup` does the same from the command line. Journey `setup`.
- [File cabinet](./file-cabinet.md): Enter beside the cabinet opens the `CLAUDE.md`, skills and plugin skills tabs; a skill reads with its `~` path; Backspace keeps the row; a plugin skill shows only its name and description; the 「使用說明」 tab reads the office's manual; no full path shows and the player stands still. Journey `file-cabinet`.

