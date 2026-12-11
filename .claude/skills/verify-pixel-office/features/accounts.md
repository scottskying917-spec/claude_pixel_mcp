# Accounts (12/9 第 4 點)

The 模型帳號 window logs the user in to the models the office can use: Claude (Claude Code), Gemini (agy), ChatGPT (Codex) and Grok. Each row says whether the CLI is on PATH and whether it is logged in. Enter asks first, then opens a new terminal running the official command (`claude auth login`, `agy`, `codex login`, `grok login`; the logouts; `npm install -g @openai/codex` for a missing Codex). The office never types or reads a credential, and of Claude Code's status it reads `loggedIn` only. Once Codex is installed it is a controller in the model switch menu and a read-only runner on the workflow board.

The pure parts are `src/shared/accounts.ts` (the four accounts, their commands, how a status answer reads, the PATH lookup) and `src/shared/codex-usage.ts` (Codex's quota from its rollout files). Main's side is `src/main/services/accounts-service.ts` (status checks, one at a time, 15 s each) and `src/main/services/codex-usage-reader.ts`. The window is `src/renderer/accounts-window.ts`.

## Sub-features

- `accounts-open`: Enter or Space beside the control panel `P` at `{16,12}` opens the window, and so does a click that walks there, and 「串接模型」 on the M menu's home step (its second item, 12/10 第 9 點). The desk labels and 「+N」 hide while it is open, as for every window.
- `accounts-list`: one row per account in `claude`, `agy`, `codex`, `grok` order: `沒有安裝` (Codex: `沒有安裝 → Enter 安裝`), `未登入 → Enter 登入`, `讀不到登入狀態 → Enter 開終端機登入`, or `已登入 · 可用在：…`. With none of Claude, agy and Codex logged in it says to log one in first.
- `accounts-confirm`: Enter on a row shows the command it would run and waits. A second Enter opens the terminal in the home folder, never a project's (in isolated mode, the fake terminal records it; its cwd is the data dir), Esc goes back. The command calls the CLI by the full path PATH gives, `& '<folder>\codex.cmd' login`: an npm CLI's `.cmd` shim, never the `.ps1` a Restricted execution policy refuses. cmd and PowerShell go by their System32 paths. agy logged in has nothing to open (agy has no logout); a missing Claude, agy or Grok shows how to install it.
- `accounts-recheck`: while the window is open main checks every account again 5 s after each answer, one status command at a time. A login that appears says 「<name> 已登入，可以在 M 選單選它當主控」 (Grok: the X research seat). Closing the window stops the checks.
- `accounts-default-controller` (L4): with no `controller.json` yet, the first start checks Claude Code, then agy, then Codex, and shows the first logged in as the controller (agy on Neon High when listed). It opens no terminal and saves nothing; `--dump-state` skips it.
- `codex-controller` (L5): installed Codex gives the menu 「ChatGPT · Codex（預設模型）」 after Claude Code's four, efforts Low to XHigh (`-c model_reasoning_effort=`), no `-m`. Its second step is 「開新對話（讀 STATE.md）」 or 「從 Codex 的對話清單挑…」 (`codex resume`). Logged out (as last checked), the row says 「（未登入）」 and Enter says to log in first; entering the model step shows that last check at once with 「偵測模型中…」 while main checks Codex again behind it, and the row follows the answer in place (第 2 輪第 3 點; 12/10 第 9 點 runs the same check on every entry). The controller desk wears Tobi with the `GPT` badge, and its quota is Codex's.
- `codex-quota` (L7): the newest `token_count` event in `~/.codex/sessions/**/rollout-*.jsonl` (isolated: `<data dir>/codex-sessions/`), polled every minute. Unknown (gray) when none reads or the newest is over a day old.
- `codex-runner` (L6): see `workflow-board.md`.
- `accounts-isolated`: the office looks for the CLIs only on `PIXEL_OFFICE_PATH` and asks their login only through `PIXEL_OFFICE_STATUS_CMD`, both honoured only with `PIXEL_OFFICE_DATA_DIR`. Without them nothing is installed and every login is unknown. An accounts terminal or a Codex switch without `PIXEL_OFFICE_TERMINAL` is refused.

## How to get to it (user POV)

- Walk to the control panel right of the terminal, bottom right, and press Enter, or click it.
- Or press M, move down to 「串接模型」, and press Enter.

## Driving it with drive.ts

- **Whole feature.** Run `D app --journey accounts --set bin/claude.cmd= --set bin/codex.cmd= --set 'fake-logins.json={"claude":"in"}' --mkdir "accounts project" -- --project "{tmp}/accounts project"`. It prints a `PASS` line per check and `RESULT PASS`:
  1. Claude Code logged in keeps it the controller at start, with no terminal.
  2. A click on the control panel walks beside it and opens the window: Claude logged in, agy and Grok not installed, Codex installed and logged out. The desk labels are hidden (`NN-accounts-window.png`).
  3. Two ArrowDowns and Enter ask before running `codex login` (`NN-accounts-confirm.png`); the second Enter opens one terminal, in the data dir, running `& '<data dir>\bin\codex.cmd' login`, with no bare `cmd` or `powershell` anywhere in the plan.
  4. The journey writes `{"claude":"in","codex":"in"}` to `fake-logins.json`; within a recheck the Codex row turns logged in with the notice (`NN-accounts-codex-logged-in.png`). Esc closes it and the labels come back.
  5. M opens the home step; one ArrowDown reaches 「串接模型」 (`homeItem=accounts`, `NN-menu-accounts-row.png`), and Enter opens the window with the menu closed. The model step, opened later with M and Enter, lists `codex` fifth.
  6. M, four ArrowDowns to Codex, ArrowRight to High (`NN-menu-codex-high.png`), Enter, Enter on 「開新對話」: the second launch runs `& '<data dir>\bin\codex.cmd' -c model_reasoning_effort=high '<hand-off prompt>'` in the project, the controller is `codex`, and Opus's desk wears `codex` (`NN-codex-controller.png`).
- **Proof.** `steps.jsonl`, the screenshots, `result.json`, `terminal-launches.jsonl` and `controller.json`.

## Covered elsewhere

- `e2e/m14-accounts.spec.ts`: the status commands never overlap, the checks stop once the window closes, L4 picking agy Neon High with no file written, Codex's quota from a rollout fixture (30% left), and the board's Codex option grayed 「（Codex 沒有安裝）」 and written into the rules file with Melo's 「Codex：分析」 label.
- Unit tests: `src/shared/accounts.test.ts`, `src/main/services/accounts-service.test.ts`, `src/shared/codex-usage.test.ts`, `src/main/services/codex-usage-reader.test.ts`, `src/renderer/accounts-window.test.ts`.

## Gotchas

- Never point `PIXEL_OFFICE_PATH` at a real folder: the fakes are empty `.cmd` files the office only looks for.
- The real CLIs' status output is read from what their docs and the community say (Codex's rollout format is not documented). Check them by hand on a real machine (see the report for 12/9 第 4 點).
