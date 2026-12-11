---
name: verify-pixel-office
description: Drive the real Pixel Office Electron app (the Phaser pixel window with its live quota colors, creature activity, desk monitors, inspect card, idle creatures, subagents at the door, a room per project behind tabs at the top, model switch menu, 「AI 找我」 visits and log, file cabinet, the picture tutorial (新手教學), the workflow board that writes the Claude Code rules file, the one-click setup window that writes the hooks and status line into an isolated home, the 模型帳號 window at the control panel that logs in through fake CLIs and Codex as a controller, and the auto-update banner and glowing box, the --launch launcher, and the --doctor and --dump-state CLI modes) in an isolated data dir and capture proof under test-results/verify/. Use to prove a change to the office works the way a user sees it, before calling it done, or when something about a running instance looks off.
---

# Verify Pixel Office

Pixel Office is an Electron 45 desktop app. Its main surface is one 960x672 window where a Phaser 4 scene draws an office. The human player walks with the arrow keys or to a left-clicked tile (a click on an object walks there and opens it, one on a creature walks up and faces it), and five creatures (opus, neon, hydrogen, grok, sonnet) sit at their desks. Each creature shows its model's quota and what Claude Code is doing, read live from the data dir, and walking up to a busy one opens an inspect card. When an AI needs the user or finishes a call, it walks over to the player and talks (「AI 找我」), with a banner, a toast and a sound for the calls that need the user, and a log window by the file icon lists every call. The file cabinet opens a read-only view of the `CLAUDE.md` files and skills, and the office's own manual (「使用說明」). The menu's 「使用說明」 opens a picture tutorial (新手教學), one picture and two lines a page, which a first start also opens once. Every window says what it is for under its title. The `M` key, or Escape with nothing open, opens a menu (切換模型, 串接模型, 模型 hook 設定, 使用說明) whose rows also take a left click, and a terminal on the floor opens its model switch step, which detects the models again, starts Claude Code or an agy model in a new terminal and moves Opus's quota source with it. A click outside an open window closes it and does nothing else. Since M4 each desk's monitor glows by what its creature does, idle creatures doze or walk to the pantry (in a verify run only with `--idle-ms`), each subagent walks in at a door to a guest seat and leaves the same way, and each project has its own room: tabs at the top list them, and a click on a tab or a number key switches rooms, while 「＋」 adds a project's room. A whiteboard on the wall above the spawn opens the workflow board (M8): which model takes each role of the multi-model workflow, with 「（推薦）」 on each default, saved as templates and written to a Claude Code rules file (in a verify run, inside the data dir). When a new version is out, a banner and a glowing box offer it, and a click or Enter downloads and installs it (in a verify run, from the isolated fake `fake-update.json`, never the network). Secondary surfaces are the launcher (`electron . --launch --project <dir>`, which opens Claude Code in a terminal and then the office) and two one-shot CLI modes, `--doctor` and `--dump-state [--out <file>]`.

Every command below runs from the repo root. The one command, `scripts/drive.ts`, does launch, doctor, drive, evidence and cleanup in a single run. Read `features/README.md` for what to drive, then the matching feature file for the recipe.

## Hard rules

- Drive only isolated instances. Every run sets `PIXEL_OFFICE_DATA_DIR` to a fresh temp copy of `fixtures/demo-data`. In isolated mode the app skips the single-instance lock and keeps Electron's userData inside the data dir, so it never touches the user's own window or profile.
- Never drive default mode (no `PIXEL_OFFICE_DATA_DIR`). It reads the real `~/.claude`. The one exception is a check that must see default mode, and then HOME, USERPROFILE and APPDATA all point at an empty temp folder, and APPDATA exists. `e2e/m1-u3.spec.ts` shows how.
- Never run the real `claude` and never open a real terminal. The driver always sets `PIXEL_OFFICE_TERMINAL` to a fake terminal script that records what `--launch` or the model switch would start, and sets `PIXEL_OFFICE_CLAUDE_CMD` to a harmless echo. Those seams work only in isolated mode (`src/shared/launcher.ts`).
- Never kill by process name. The driver closes the app it launched and, if that hangs, ends that PID's tree.
- Two isolated runs can go side by side. Each has its own data dir, profile and evidence dir.

## Launch

Build once, and again after any change under `src/`:

```
npm run build
```

It builds sprites, type-checks, bundles the renderer with vite to `dist/`, and compiles main and preload to `dist-electron/`. The driver refuses to run when `dist/` or `dist-electron/` is missing or older than `src/`.

Start and drive the window:

```
node .claude/skills/verify-pixel-office/scripts/drive.ts app --journey player-move
node .claude/skills/verify-pixel-office/scripts/drive.ts app --do "press:ArrowUp shot:moved state"
node .claude/skills/verify-pixel-office/scripts/drive.ts app --do 'emit:"quota --model neon --remaining 5" wait-state:creature:neon.quotaColor=yellow shot:yellow'
```

The driver copies the fixtures to `%TEMP%\pixel-office-verify-XXXXXX\data`, runs the doctor, then starts `electron .` through Playwright's `_electron` with that data dir.

- **Ready signal.** `window.__pixelOffice` exists and its `state().snapshotSeq` is above 0. The renderer publishes it only after the scene drew its first frame and listens for keys, so a screenshot right after is never blank, and the first data snapshot from the data dir has been applied. The driver prints `ready: pid <n>, window ["Pixel Office"]`.
- **Teardown.** It is automatic, after the journey, on failure, and on Ctrl+C. The driver closes the app, ends its PID tree if close hangs for 10 s, and deletes the scratch dir.

App args go after `--`, and `{tmp}` and `{evidence}` expand to this run's scratch and evidence dirs. A launcher run looks like this:

```
node .claude/skills/verify-pixel-office/scripts/drive.ts app --name launch --mkdir "my project; new-tab calc" --do "state shot:launched" -- --launch --project "{tmp}/my project; new-tab calc"
```

Setup options run before the app starts:

| Option | Effect |
|---|---|
| `--mkdir <name>` | Creates `{tmp}/<name>`, a project folder for `--launch --project`. |
| `--set <file>=<text>` | Overwrites a file in the data dir, for example to corrupt it, making its folders first. `home/...` is the isolated home the one-click setup reads and writes. `bin/<cli>.cmd=` puts a fake `claude`, `agy`, `codex` or `grok` on the office's PATH (never run), and `fake-logins.json={"codex":"in"}` is what the fake status command answers (12/9 第 4 點). |
| `--emit "<args>"` | Runs `node scripts/emit.ts <args>` against the data dir. It can repeat. The value splits like a shell, so quote a value with spaces inside it. |
| `--idle-ms <ms>` | Sets `PIXEL_OFFICE_IDLE_MS` for this run's app only, so idle creatures doze or walk to the pantry after `ms` with nothing to do. A whole number, at least 1. Without it a run never idles, and every window run checks that `idleThresholdMs` is what it asked for (null without the option). |
| `--idle-seed <n>` | Sets `PIXEL_OFFICE_IDLE_SEED`, which fixes the doze-or-pantry rolls. Needs `--idle-ms`. |
| `--missing-data-dir` | Points `PIXEL_OFFICE_DATA_DIR` at a folder that does not exist. |
| `--name <label>` | Sets the evidence dir suffix. The default is the journey name or the mode. |

## Doctor

Run it first whenever anything looks off. It is read-only, and the app run also does it before it launches.

```
node .claude/skills/verify-pixel-office/scripts/drive.ts cli --name doctor --expect-code 0 -- --doctor
```

Healthy means exit 0, a `Pixel Office 0.2.0 doctor` header, `mode: isolated`, five `[ok]` sources (statusline, agyUsage, events, state, cabinet) whose `path:` lines all sit inside the temp data dir, `[ok] cli-format` (nothing a CLI sent went unread in the last 7 days), and a last line of `all sources ok`. A `[warn]` source means a file is missing or unreadable. The app still starts, but the warned data is not what you think.

For the instance itself, the app run writes `instance.json`, holding the PID, the Electron version (`45.x`), the window titles, visibility, focus and content size (`[960, 672]`), and `userData`. The driver aborts unless `userData` is inside the temp data dir, which is the proof that this instance is ours and isolated.

## Drive

Two harnesses, one per surface.

- **The window (`app`).** Real keyboard input and mouse clicks through Playwright (`page.keyboard`, `page.mouse`), data written to the data dir while the window is open, and the text state from `window.__pixelOffice.state()`. The state is `{ player: { tile, facing, moving, frame, route }, creatures: [...], rooms, currentRoom, offstageSubagents, idleThresholdMs, popup, controller, modelMenu, snapshotSeq, notifications, banner, logView, cabinet, update, workflowBoard, workflow, setup, accounts, subagentList, deskLabels }`, with tiles in map coordinates (20x14, the map is `OFFICE_ROWS` in `src/shared/office.ts`). `player.route` is the click walk under way, `{ kind, to }`, or null. The creatures are the five fixed ones, then one per subagent drawn (M4 D6), and `offstageSubagents` counts the live subagents not drawn because every guest seat and waiting tile is taken (「+N」 at the doors then; a click on a door or Enter beside one opens the list, `subagentList`). `look` is the art a creature wears, the model it runs (`opus`, `sonnet`, `haiku`, `fable`, `neon`, `hydrogen`, `carbon`, `grok`, `codex`), while `id` stays its desk. `deskLabels` is the line under each desk: its workflow roles. `rooms` is the tabs at the top (12/10 第 11 點): `[{ id, name, current, pinned, sessions, busy, findMe, attention }]`, folder names only, and `currentRoom` the shown room's name; every other field is the current room's. Each creature is `{ instanceId, id, look, tile, seat, facing, state, quotaColor, remainingPct, countdownSec, bubble, task, project, subagent, visit, speech, monitorColor, idle }`, where `task` is plain text and never a command, `seat` is where it sits (a subagent's guest seat or waiting tile, null once it gets up to leave), `monitorColor` is the glow of the monitor on its desk (`off`, `blue`, `orange`, `cyan`, `purple`, `green` or `white`; null for a subagent with no desk), `idle` is what it does with nothing to do (`none`, `dozing`, `to_pantry`, `at_pantry` or `returning`), `idleThresholdMs` is null when it never idles (isolated mode without `PIXEL_OFFICE_IDLE_MS`), and `popup` is the open inspect card or null. `controller` is `claude`, `codex` or `agy:<model>`, and `modelMenu` is null until the menu first opens, then `{ open, step, homeItem, detect, selectedIndex, models, selectedModel, selectedEffort, selectedController, selectedClaude, rows, selectedRow, busy, error }` (`models`: one `{ key, efforts }` per row, `claude:opus`, `codex` or `agy:<id less its effort>`; `selectedEffort`, `selectedController` and `selectedClaude`: the cursor row's effort and what Enter starts there; `step`: `home`, `model` or `conversation`; `homeItem`: the home step's cursor item, `model`, `accounts`, `setup` or `help`; `detect`: the model step's detection, `running`, `done` or `failed`). `notifications` counts the 「AI 找我」 calls, `banner`, `logView`, `cabinet`, `workflowBoard`, `setup` and `accounts` are null while hidden, `workflow` is the workflow last written, `update` is the new version's phase with `bannerShown`, and `features/dump-state.md` lists their fields (`OfficeStateDump` in `src/shared/types.ts`). Actions for `--do`, separated by spaces. The text splits like a shell, so quotes group words, and an action can hold spaces:

  | Action | What it does |
  |---|---|
  | `press:<Key>` | Taps a key such as `ArrowUp` or `Control+ArrowDown`, samples the player every animation frame, and waits for the step to end. |
  | `hold:<Key>:<ms>` | Holds a key down for `ms`, then releases it and waits for the player to stand. |
  | `click:<x>,<y>` | Left-clicks the middle of map tile `{x,y}`, samples the player every animation frame, and waits for the click walk to end (10 s at most). |
  | `wait:<ms>` | Waits. |
  | `state[:label]` | Saves the full state JSON. |
  | `shot[:label]` | Saves a PNG of the window. |
  | `focus:other` / `focus:office` | Gives native focus to a second 200x200 window, or back to the office, and waits until the office sees the change. |
  | `emit:"<args>"` | Runs `node scripts/emit.ts <args>` against this run's data dir while the window stays open. The args split like a shell again, never through one, so `emit:"activity --model opus --state working --task 'npm test'"` passes `npm test` as one value. A non-zero exit fails the run with emit's stderr. |
  | `emit-hook:<name>` | Pipes a named raw Claude Code or agy hook payload to `emit.ts hook`, the same conversion and redaction the real hook does. The names are `HOOK_PAYLOADS` in `scripts/actions.ts`: `permission-bash`, `agy-neon`, `agy-neon-key`, `grok-search`, `subagent-start`, `subagent-launched`, `subagent-stop`, `opus-stop`, `grok-call`, `grok-done`, `idle-prompt`, and agy's own `agy-own-think`, `agy-own-run`, `agy-own-stop` (an agy the user started). |
  | `wait-state:<path>=<value>` | Polls the state every 100 ms until the value at `path` matches, for up to 10 s, or fails the run with the value it last saw. `path` is dot-separated names or indexes from the state root (`popup.instanceId`, `player.tile`, `creatures.1.state`), or `creature:<id>.` and a field (`creature:neon.quotaColor`). `<id>` is a model id for a fixed creature (`creature:sonnet` is always Melo, Sonnet itself) or `subagent:<agentId>` for a subagent's own creature (`creature:subagent:agent-verify-1.state`). A string matches its text as written, and anything else matches its JSON (`5`, `null`, `{"x":8,"y":6}`). No expression is ever evaluated. |

  In PowerShell 7 and Git Bash, put single quotes around a `--do` value that holds double quotes, as in the Launch example.

  Journeys are named, scripted checks (`--journey <name>`): `player-move`, `click-walk`, `quota-red`, `live-activity`, `inspect-card`, `model-switch`, `find-me`, `file-cabinet`, M4's `desk-monitor`, `idle`, `subagents` and `multi-project`, `auto-update`, M8's `workflow-board`, `setup` (12/9 第 1 點), `accounts` (12/9 第 4 點), and `tutorial` (12/10 第 7 點). Each has a feature file under `features/`. Seven need more on the command line, and stop with the command to use without it. `scripts/journey-args.ts` holds what each needs (the driver's usage text prints it), and `all.ts` runs them all with it:

  ```
  node .claude/skills/verify-pixel-office/scripts/all.ts                 (npm run verify:all: every journey, about 4 minutes)
  node .claude/skills/verify-pixel-office/scripts/all.ts setup find-me   (only these)
  ```

  It prints `PASS` or `FAIL` per journey with its evidence dir and the lines that say why, then a total, and exits 1 if any failed. `scripts/release.ts` runs it after `npm run dist`, so a journey gone stale stops a release (12/10 優化第 2 點). A new journey goes in `JOURNEYS` and in `JOURNEY_ARGS` (the type makes the two agree).

- **The one-shot CLI (`cli`).** It runs `electron . <args>` once, the way a terminal would, waits for it to exit (60 s cap), and records the exit code, stdout and stderr. `--expect-code N` makes the driver exit 1 on a mismatch. Prefer `--out {evidence}/<file>` for `--dump-state` and `--doctor`, because Electron's stdout in a real PowerShell console has not been measured.

To inject quota or activity in your own setup, run `node scripts/emit.ts` (see its usage line). It refuses to run without `PIXEL_OFFICE_DATA_DIR`.

## Evidence

Each run writes `test-results/verify/<UTC yyyymmddThhmmss.sssZ>-<driver pid>-<name>/`, so two runs never share a dir. `--name` and action labels may hold only letters, digits, `.`, `_` and `-`. `test-results/` is gitignored, so evidence stays local, and cleanup never deletes it. `npm run e2e` only clears `test-results/playwright/`.

| File | Holds |
|---|---|
| `run.json` | The command, the driver and app PIDs, the scratch dir, the setup steps, and the cleanup outcome (`appRunning`, `scratchRemoved`). |
| `doctor.txt` | The doctor report for this run's data dir (app runs). |
| `instance.json` | Proof that the instance is ours and isolated (app runs). |
| `steps.jsonl` | One line per action, with the player before and after, plus the walk samples (count, moving count, walk frames seen). An `emit:` or `emit-hook:` line adds `result` with emit's exit code, stdout and stderr. A `wait-state:` line adds `result` with whether it held, how long it waited, and the value it saw. |
| `NN-<label>.state.json` / `NN-<label>.png` | The state and screenshots, numbered in step order. |
| `result.json` | Each check with its pass or fail and detail, and the overall pass. The exit code matches it (0 pass, 1 fail, 2 usage). Every `emit:`, `emit-hook:` and `wait-state:` is a check of its own. |
| `NN-wait-state-failed.state.json` | The full state when a `wait-state:` timed out. The console also prints the value it saw and the last state of the creature, or of the whole office. |
| `failure.png` | The window at the moment a journey threw. |
| `cli.json` | Args, exit code, stdout and stderr (cli runs). |
| `terminal.json` | The last terminal the run would have started (file, args, cwd) and the cwd it ran in, from the fake terminal. |
| `terminal-launches.jsonl` | Every terminal the run would have started, one line each in order, in the same shape as `terminal.json`. |
| `launcher.json` | The launcher's saved last project, copied from the isolated userData. |
| `controller.json` | The model switch's saved controller, copied from the isolated userData. |

Proof standards:

- Exercise the real user path. Use keys through the keyboard, flags on the command line, and files in the data dir. Never write to the world state or call internal setters. `window.__pixelOffice` is read-only.
- Inject live data through `emit.ts`, the way the hook and the quota sources write it. A hook payload goes through `emit-hook:`, which runs the same conversion and redaction as the real hook. Wait for its effect with `wait-state:`, not a fixed `wait:`.
- Capture the action and the resulting state. `steps.jsonl` pairs every key with the player before and after. A final screenshot alone proves nothing.
- Verify side effects alongside what is visible: `launcher.json`, `terminal.json`, `terminal-launches.jsonl`, `controller.json`, and the doctor's view of data that emit wrote.
- The fake terminal is the only mock of what the app starts. It stands at the process boundary the real terminal would cross. `terminal.json` and `terminal-launches.jsonl` show the exact plan the real run would execute, which is what to assert.
- Two guards stand at the toast and speaker boundaries, in every app run. Main's `Notification.show` only counts, installed right after launch, before any window. The page records each sound it plays with the volume the app set, then plays it at volume 0, installed before any action. Isolated mode already shows no toast and plays at volume 0; the guards make sure a bug could not do otherwise, and `find-me` asserts what they saw (no real toast, every sound at volume 0).
- A launcher proof does not cover what the real terminal does with that plan (Windows Terminal, the PowerShell window, IME). Say so rather than claim it.
- A live-activity proof starts at the hook payload. It does not cover Claude Code running the hook from real settings, which is a manual check outside verify runs. Say so rather than claim it.

## Cleanup

The driver cleans up after itself on success, failure, and Ctrl+C. `run.json` then shows `"cleanup": { "appRunning": false, "scratchRemoved": true }`. If a driver was killed hard (closed terminal, timeout), finish its run:

```
node .claude/skills/verify-pixel-office/scripts/drive.ts cleanup
```

It reads every `run.json` without a cleanup record whose driver is gone. It ends that run's app PID only if the PID still belongs to `electron.exe`, deletes its scratch dir only if it is a `pixel-office-verify-*` dir under the temp folder, and keeps all evidence. To confirm nothing of yours is left, run `tasklist /FI "PID eq <appPid>"` with the PID from `run.json` (from Git Bash, prefix `MSYS_NO_PATHCONV=1` so `/FI` is not rewritten as a path). It should report no task.

## Helpers

`scripts/drive.ts` is TypeScript that Node 26 runs directly (type stripping), with no build step. `npm run build` type-checks it. Its invocations:

```
node .claude/skills/verify-pixel-office/scripts/drive.ts app (--journey <name> | --do "<action> ...") [setup] [-- <app args>]
node .claude/skills/verify-pixel-office/scripts/drive.ts cli [setup] [--expect-code N] -- <app args>
node .claude/skills/verify-pixel-office/scripts/drive.ts cleanup
```

Run it with no arguments for the usage text. `drive.ts` is only the command line and a run's start and end; `scripts/session.ts` holds the isolated app (scratch data dir, fakes, teardown) and the steps a journey takes in the window, and `scripts/journeys/` the journeys, a file per group of features (12/10 優化第 6 點). `scripts/actions.ts` holds the parts with no Playwright: the shell-like splitter, the action parser, the `wait-state:` condition, the tile helpers `nextTo` and `facingTo`, the named hook payloads, `idleEnv` (the `--idle-ms` and `--idle-seed` checks), and `onePixelRgb` (a screen pixel from a one-pixel screenshot). `scripts/actions.test.ts` tests them, and `npm test` runs it.

To add a journey, write an exported async function in the `scripts/journeys/` file of its features that takes its steps from `stepsFor(s)` (`press`, `click`, `shot`, `snapshot`, `wait`, `emit`, `emitHook`, `hook`, `waitState`, `walkTo`; `shot` takes an optional page clip for close-ups) and records results with `check`, then register it in `JOURNEYS` in `drive.ts` and in `JOURNEY_ARGS` in `scripts/journey-args.ts`. Then point its feature file at it. A new hook payload for `--do` goes in `HOOK_PAYLOADS`, built from the measured shapes in `fixtures/hook-payloads.ts`. A journey that needs a payload `--do` cannot name (a subagent's own tool call, a session's `cwd`, a backdated line) builds it with those same helpers and sends it with `hook(label, payload, ts?)`, which pipes it through `emit.ts hook` like `emit-hook:`. The M4 journeys share `glows` (a monitor colour in the dump and on screen), `zzzOver`, `startTrace`/`readTrace`/`pathOf` (a page-side trace every 50 ms, for steps too short to poll) and `quiet` (the toast and sound guards).

Keep the map honest as the app changes with `/pstack:maintain-verification-skill`.
