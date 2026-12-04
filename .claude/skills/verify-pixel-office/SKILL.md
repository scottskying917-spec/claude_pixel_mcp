---
name: verify-pixel-office
description: Drive the real Pixel Office Electron app (the Phaser pixel window, the --launch launcher, and the --doctor and --dump-state CLI modes) in an isolated data dir and capture proof under test-results/verify/. Use to prove a change to the office works the way a user sees it, before calling it done, or when something about a running instance looks off.
---

# Verify Pixel Office

Pixel Office is an Electron 45 desktop app. Its main surface is one 960x672 window where a Phaser 4 scene draws an office. The human player walks with the arrow keys, and five creatures (opus, neon, hydrogen, grok, sonnet) sit at their desks. Secondary surfaces are the launcher (`electron . --launch --project <dir>`, which opens Claude Code in a terminal and then the office) and two one-shot CLI modes, `--doctor` and `--dump-state [--out <file>]`.

Every command below runs from the repo root. The one helper, `scripts/drive.ts`, does launch, doctor, drive, evidence and cleanup in a single run. Read `features/README.md` for what to drive, then the matching feature file for the recipe.

## Hard rules

- Drive only isolated instances. Every run sets `PIXEL_OFFICE_DATA_DIR` to a fresh temp copy of `fixtures/demo-data`. In isolated mode the app skips the single-instance lock and keeps Electron's userData inside the data dir, so it never touches the user's own window or profile.
- Never drive default mode (no `PIXEL_OFFICE_DATA_DIR`). It reads the real `~/.claude`. The one exception is a check that must see default mode, and then HOME, USERPROFILE and APPDATA all point at an empty temp folder, and APPDATA exists. `e2e/m1-u3.spec.ts` shows how.
- Never run the real `claude` and never open a real terminal. The driver always sets `PIXEL_OFFICE_TERMINAL` to a fake terminal script that records what `--launch` would start, and sets `PIXEL_OFFICE_CLAUDE_CMD` to a harmless echo. Those seams work only in isolated mode (`src/shared/launcher.ts`).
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
```

The driver copies the fixtures to `%TEMP%\pixel-office-verify-XXXXXX\data`, runs the doctor, then starts `electron .` through Playwright's `_electron` with that data dir.

- **Ready signal.** `window.__pixelOffice` exists. The renderer publishes it only after the scene drew its first frame and listens for keys, so a screenshot right after is never blank. The driver prints `ready: pid <n>, window ["Pixel Office"]`.
- **Teardown.** It is automatic, after the journey, on failure, and on Ctrl+C. The driver closes the app, ends its PID tree if close hangs for 10 s, and deletes the scratch dir.

App args go after `--`, and `{tmp}` and `{evidence}` expand to this run's scratch and evidence dirs. A launcher run looks like this:

```
node .claude/skills/verify-pixel-office/scripts/drive.ts app --name launch --mkdir "my project; new-tab calc" --do "state shot:launched" -- --launch --project "{tmp}/my project; new-tab calc"
```

Setup options run before the app starts:

| Option | Effect |
|---|---|
| `--mkdir <name>` | Creates `{tmp}/<name>`, a project folder for `--launch --project`. |
| `--set <file>=<text>` | Overwrites a file in the data dir, for example to corrupt it. |
| `--emit "<args>"` | Runs `node scripts/emit.ts <args>` against the data dir. It can repeat. Values cannot contain spaces. |
| `--missing-data-dir` | Points `PIXEL_OFFICE_DATA_DIR` at a folder that does not exist. |
| `--name <label>` | Sets the evidence dir suffix. The default is the journey name or the mode. |

## Doctor

Run it first whenever anything looks off. It is read-only, and the app run also does it before it launches.

```
node .claude/skills/verify-pixel-office/scripts/drive.ts cli --name doctor --expect-code 0 -- --doctor
```

Healthy means exit 0, a `Pixel Office 0.1.0 doctor` header, `mode: isolated`, five `[ok]` sources (statusline, agyUsage, events, state, cabinet) whose `path:` lines all sit inside the temp data dir, and a last line of `all sources ok`. A `[warn]` source means a file is missing or unreadable. The app still starts, but the warned data is not what you think.

For the instance itself, the app run writes `instance.json`, holding the PID, the Electron version (`45.x`), the window titles, visibility, focus and content size (`[960, 672]`), and `userData`. The driver aborts unless `userData` is inside the temp data dir, which is the proof that this instance is ours and isolated.

## Drive

Two harnesses, one per surface.

- **The window (`app`).** Real keyboard input through Playwright (`page.keyboard`), and the text state from `window.__pixelOffice.state()`. The state is `{ player: { tile, facing, moving, frame }, creatures: [{ id, tile, facing, state }] }`, with tiles in map coordinates (20x14, the map is `OFFICE_ROWS` in `src/shared/office.ts`). Actions for `--do`, separated by spaces:

  | Action | What it does |
  |---|---|
  | `press:<Key>` | Taps a key such as `ArrowUp` or `Control+ArrowDown`, samples the player every animation frame, and waits for the step to end. |
  | `hold:<Key>:<ms>` | Holds a key down for `ms`, then releases it and waits for the player to stand. |
  | `wait:<ms>` | Waits. |
  | `state[:label]` | Saves the full state JSON. |
  | `shot[:label]` | Saves a PNG of the window. |
  | `focus:other` / `focus:office` | Gives native focus to a second 200x200 window, or back to the office, and waits until the office sees the change. |

  Journeys are named, scripted checks (`--journey <name>`). Today there is `player-move`.

- **The one-shot CLI (`cli`).** It runs `electron . <args>` once, the way a terminal would, waits for it to exit (60 s cap), and records the exit code, stdout and stderr. `--expect-code N` makes the driver exit 1 on a mismatch. Prefer `--out {evidence}/<file>` for `--dump-state` and `--doctor`, because Electron's stdout in a real PowerShell console has not been measured.

To inject quota or activity in your own setup, run `node scripts/emit.ts` (see its usage line). It refuses to run without `PIXEL_OFFICE_DATA_DIR`.

## Evidence

Each run writes `test-results/verify/<UTC yyyymmddThhmmss.sssZ>-<driver pid>-<name>/`, so two runs never share a dir. `--name` and action labels may hold only letters, digits, `.`, `_` and `-`. `test-results/` is gitignored, so evidence stays local, and cleanup never deletes it. `npm run e2e` only clears `test-results/playwright/`.

| File | Holds |
|---|---|
| `run.json` | The command, the driver and app PIDs, the scratch dir, the setup steps, and the cleanup outcome (`appRunning`, `scratchRemoved`). |
| `doctor.txt` | The doctor report for this run's data dir (app runs). |
| `instance.json` | Proof that the instance is ours and isolated (app runs). |
| `steps.jsonl` | One line per action, with the player before and after, plus the walk samples (count, moving count, walk frames seen). |
| `NN-<label>.state.json` / `NN-<label>.png` | The state and screenshots, numbered in step order. |
| `result.json` | Each check with its pass or fail and detail, and the overall pass. The exit code matches it (0 pass, 1 fail, 2 usage). |
| `failure.png` | The window at the moment a journey threw. |
| `cli.json` | Args, exit code, stdout and stderr (cli runs). |
| `terminal.json` | What `--launch` would have started (file, args, cwd) and the cwd it ran in, from the fake terminal. |
| `launcher.json` | The launcher's saved last project, copied from the isolated userData. |

Proof standards:

- Exercise the real user path. Use keys through the keyboard, flags on the command line, and files in the data dir. Never write to the world state or call internal setters. `window.__pixelOffice` is read-only.
- Capture the action and the resulting state. `steps.jsonl` pairs every key with the player before and after. A final screenshot alone proves nothing.
- Verify side effects alongside what is visible: `launcher.json`, `terminal.json`, and the doctor's view of data that emit wrote.
- The fake terminal is the only mock. It stands at the process boundary the real terminal would cross. `terminal.json` shows the exact plan the real run would execute, which is what to assert.
- A launcher proof does not cover what the real terminal does with that plan (Windows Terminal, the PowerShell window, IME). Say so rather than claim it.

## Cleanup

The driver cleans up after itself on success, failure, and Ctrl+C. `run.json` then shows `"cleanup": { "appRunning": false, "scratchRemoved": true }`. If a driver was killed hard (closed terminal, timeout), finish its run:

```
node .claude/skills/verify-pixel-office/scripts/drive.ts cleanup
```

It reads every `run.json` without a cleanup record whose driver is gone. It ends that run's app PID only if the PID still belongs to `electron.exe`, deletes its scratch dir only if it is a `pixel-office-verify-*` dir under the temp folder, and keeps all evidence. To confirm nothing of yours is left, run `tasklist /FI "PID eq <appPid>"` with the PID from `run.json` (from Git Bash, prefix `MSYS_NO_PATHCONV=1` so `/FI` is not rewritten as a path). It should report no task.

## Helpers

`scripts/drive.ts` is TypeScript that Node 26 runs directly (type stripping), with no build step. `npm run build` type-checks it. Its invocations:

```
node .claude/skills/verify-pixel-office/scripts/drive.ts app (--journey player-move | --do "<action> ...") [setup] [-- <app args>]
node .claude/skills/verify-pixel-office/scripts/drive.ts cli [setup] [--expect-code N] -- <app args>
node .claude/skills/verify-pixel-office/scripts/drive.ts cleanup
```

Run it with no arguments for the usage text. To add a journey, write an async function next to `playerMove` that uses `perform` and `check`, and register it in `JOURNEYS`. Then point its feature file at it.

Keep the map honest as the app changes with `/pstack:maintain-verification-skill`.
