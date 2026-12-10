# Launcher

`--launch --project <folder>` opens Claude Code in a terminal in that folder, then the office window titled for the folder, and remembers the folder for next time. A missing folder fails at once and starts nothing. With no `--project`, it opens the last project straight away; only the very first start (no last project, or it is gone) asks with a folder dialog, whose cancel quits. A restart after an update (`--updated`) opens the office on the last project with no second Claude Code. A packaged app with no flags runs the same launch, so a double-click asks for a folder only once.

## Sub-features

- `launch-project` opens the terminal with the folder as its working dir and as the `wt -d` argument, then the office titled `Pixel Office: <folder name>`.
- `launch-remember` writes `launcher.json` with `lastProject` in the app's userData.
- `launch-hostile-name` keeps a folder name with `;` and spaces intact (wt splits on `;`, so it is passed as `\;`).
- `launch-missing` exits 2 with `--launch: not a folder: <path>` and starts no terminal.
- `launch-last` with no `--project` opens the last project from `launcher.json`, with no dialog.
- `launch-first` with no last project asks for the folder: a cancel exits 0 with nothing started, a pick launches there and is remembered.
- `launch-updated` (`--updated`, the installer restarting the app) opens the office on the last project and no terminal.
- `launch-one-window` (default mode): every start takes the single-instance lock before anything else, so with the office open a double-click only brings it to the front, with no dialog and no terminal. Switch projects with a click on the project name (`multi-project.md`).

## How to get to it (user POV)

- Run `npm run launch`, or `electron . --launch`, and pick a folder in the dialog.
- Run `electron . --launch --project <folder>`.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds. The driver's fake terminal records the plan instead of running it, and `PIXEL_OFFICE_CLAUDE_CMD` stands in for `claude`.

- **Launch a project.** Run `D app --name launch --mkdir "my project; new-tab calc" --do "state shot:launched" -- --launch --project "{tmp}/my project; new-tab calc"`. It prints `RESULT PASS`. `instance.json` shows one visible window titled `Pixel Office: my project; new-tab calc`.
- **Terminal plan.** Read `terminal.json`. `cwd` is the project folder. With Windows Terminal installed, `plan.file` ends in `wt.exe` and `plan.args` holds `-d` and the folder with `;` written as `\;`, then PowerShell by its full path (`<SystemRoot>\System32\WindowsPowerShell\v1.0\powershell.exe -NoLogo -NoExit -Command echo verify-run-no-claude`). Without wt, `plan.file` is `<SystemRoot>\System32\cmd.exe` with `/d /c start "Claude Code" <full path of powershell.exe> ...`. Never a bare `cmd.exe` or `powershell.exe`: Windows would look for those in the project folder first.
- **Remembered folder.** Read `launcher.json`. It is `{ "lastProject": "<the project folder>" }`.
- **Missing folder.** Run `D cli --name launch-missing --expect-code 2 -- --launch --project "{tmp}/missing"`. It shows exit code 2 and stderr `--launch: not a folder: ~\...\missing`, and the evidence dir has no `terminal.json` or `launcher.json`.
- **Proof.** Use `instance.json`, `terminal.json`, `launcher.json` and `NN-launched.png` from the launch run, and `cli.json` from the missing-folder run.

## Gotchas

- The driver refuses `--launch` without `--project`. In isolated mode the app never shows the folder dialog: it reads the folder from `<dataDir>/pick-folder.txt`, and no file is a cancel. `e2e/m1-u3.spec.ts` covers the last project, the first start (cancel and pick) and `--updated` that way.
- Never use `D cli` for a `--launch` that succeeds. The office stays open until the 60 s cap kills it. Use `D app`.
- The fake terminal proves the exact plan, not what Windows Terminal, PowerShell or the IME do with it. Opening a real terminal is out of bounds for verify runs.
- The seams (`PIXEL_OFFICE_TERMINAL`, `PIXEL_OFFICE_CLAUDE_CMD`, `PIXEL_OFFICE_NO_WT`) work only with `PIXEL_OFFICE_DATA_DIR` set. The driver strips every inherited `PIXEL_OFFICE_*` variable, so the plan always follows whether wt is really installed. The no-wt branch is covered only by `src/shared/launcher.test.ts` today.
