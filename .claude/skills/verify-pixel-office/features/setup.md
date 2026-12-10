# One-click setup (12/9 第 1 點)

The 「一鍵設定」 window connects the office to Claude Code and agy in one go. It has three items:
- **Claude Code hook**: the office's `Pixel Office.exe --hook` entry on the 9 events in `~/.claude/settings.json`.
- **Claude Code 狀態列**: the office's status line, which records Opus's quota in `statusline-state.json`, or the user's own status line wrapped so it records the quota too.
- **agy hook**: the `"pixel-office"` block in `~/.gemini/config/hooks.json`.

It writes only after two Enters, backs every file up first, and touches only the office's own entries. The pure logic is `src/shared/setup.ts`, the writes are `src/main/services/setup-service.ts`, the status line program is `src/hook/statusline-run.ts`, and the window is `src/renderer/setup-window.ts`.

## Sub-features

- `setup-prompt`: when an installed office starts and a hook is missing or points at an old install folder, there is no status line, or the office's own status line is stale, the window opens by itself above the office. The user's own status line alone never opens it. It does not open when `~/.claude` or `~/.gemini` does not exist: those items are `not-installed`. Closing it (Esc, 以後再說, or after a write) records the items' state in `setup.json` as `dismissed`, and it opens by itself again only when that state changes. `other` and `other-has-quota` count as one state there. `--dump-state` never opens it.
- `setup-items`: each row is `[x]`/`[ ]`/`[-]`, the name, `：`, and what it would do or `已設定`. Items with something to do start checked, with two exceptions, offered unchecked. One is a status line that records the quota (`other-has-quota`: `statusline-state.json` was written in the last 24 h, now or once, by a writer other than the office: the office's own status line marks its file `"writer": "pixel-office"`, which never counts, and the read right after a write never remembers; `setup.json` remembers `quotaSeen`). The other is an agy block the user turned off (`disabled`, `"enabled": false`), where a write only moves its commands and keeps it off. An `unsupported` item says its own reason: which characters of the install path its file cannot carry. ↑↓ moves, Space toggles, and the player stands still.
- `setup-confirm`: Enter on an item or on 寫入勾選的項目 lists each file and the items it changes, `~`-folded. When the status line is among them, it adds 「狀態列會用 Git Bash／PowerShell 執行（Claude Code 會用的 shell）」. Nothing is written yet. A second Enter writes, and Esc goes back.
- `setup-write`: before writing, main reads each file again. If it changed since the plan, main plans again, and gives up after two tries. It copies the file to `<file>.pixel-office-backup-YYYYMMDD-HHmmss` (with `-2`, `-3` and so on if taken), then writes it atomically. The content is kept, but the file is written as standard JSON: indent, CRLF, BOM and key order follow the original, hand-made spacing does not, and a remove drops an event left with an empty list. A symlinked file stays a link, and its target gets the text. A file with another hard link is not written, and the error says so. A second write changes nothing. The window lists what it wrote, each backup, any error, and 「重新開 Claude Code／agy 之後生效」.
- `setup-statusline`: with no status line (or an empty command), it installs the office's own, which prints `<model> | 5h N% | 7d N%` in ASCII. With one, it wraps it: `… --shell <bash|powershell> --wrap <base64 of the original>`. The wrapped command's output and exit code pass through, and past 4.5 s the whole process tree it started is ended (`taskkill /T`), but only while its shell still runs: a shell that exited and left a program holding stdout ends the run with the output so far, and nothing is killed. The command runs `Pixel Office.exe` as node (`ELECTRON_RUN_AS_NODE=1`) on `resources/app.asar/dist-electron/hook/pixel-statusline.js`. It uses Git Bash's form when Claude Code would find Git Bash, else PowerShell's. The settings' own `env.CLAUDE_CODE_GIT_BASH_PATH` counts first.
- `setup-moved`: an entry with another folder's `Pixel Office.exe` is `stale`, as is a status line written for the other shell and an agy block missing an event. The row says 「和現在的安裝不一致 → 改成現在的寫法」. The window opens again, and a write moves it in place.
- `setup-remove`: 全部拿掉 asks the same way, then removes only the office's entries, from any install folder or shell, even when this install's path could not be written now. It unwraps the status line back to the original command. A hooks.json the setup created is left as `{}`, not deleted.
- `setup-unsetup`: `Pixel Office.exe --unsetup [--out <file>]` removes them without a window. The uninstaller runs it after asking, with `--out` in its plugins folder, and shows a message when the exit code is not 0. It prints `Pixel Office unsetup`, `removed: …` or `removed: nothing`, one `backup:` line per backup and one `error:` line per error, and exits 1 on any error. A settings file it cannot read (a folder, locked, no access) is one `error: 讀不到 <file>（<code>），沒有改它` line, and the window shows that item as unreadable (`讀取失敗 <code>`). It exits within 3 s even when stdout never flushes, and within 10 s whatever goes wrong. Run from a source checkout in default mode, it refuses with exit 2.
- `setup-unavailable`: a source checkout run in default mode offers no setup, because it would point the real settings at a dev folder. The window says so and writes nothing.
- `setup-isolated`: in isolated mode the home is `<dataDir>/home`, the dismissal is `<dataDir>/setup.json`, and `PIXEL_OFFICE_FAKE_EXE` names the exe the entries point at. The real `~/.claude` and `~/.gemini` are never read or written.

## How to get to it (user POV)

- The first start of an installed office opens it.
- Later, press M (or use the terminal on the floor), move the cursor to 「一鍵設定」 below the models, and press Enter.

## Driving it with drive.ts

- **Whole feature.** Run `D app --journey setup --set 'home/.claude/settings.json={"model":"opus","statusLine":{"type":"command","command":"echo mine"}}' --set 'home/.gemini/config/hooks.json={}'`. It prints a `PASS` line per check and `RESULT PASS`:
  1. The window opens by itself with all three items `missing`/`other` and checked. ArrowDown does not move the player (`NN-opens-by-itself.png`).
  2. Enter lists `~/.claude/settings.json（Claude Code hook、Claude Code 狀態列）` and `~/.gemini/config/hooks.json（agy hook）`, and neither file has changed yet (`NN-confirm.png`).
  3. The confirm step names the shell the status line runs in. Enter writes. The 9 events hold the fake exe's hook, `model` is kept first, the status line wraps `echo mine`, agy's file holds the `pixel-office` block, and one backup per file holds the original (`NN-written.png`).
  4. Esc closes it, and `setup.json` records `hooks:installed,statusline:wrapped,agy:installed`.
  5. M, then two ArrowUps, reach 一鍵設定 (`NN-menu-row.png`). Enter opens the window and closes the menu.
  6. 全部拿掉, then Enter twice, puts `settings.json` back byte for byte and leaves agy's file `{}` (`NN-remove-confirm.png`, `NN-removed.png`).
- **`--unsetup`.** Run `D cli --name unsetup --expect-code 0 --set 'home/.claude/settings.json={}' -- --unsetup --out "{evidence}/unsetup.txt"`. It prints `removed: nothing`, because nothing of the office's is there.
- **Proof.** `steps.jsonl`, the screenshots, `result.json`, and for `--unsetup`, `cli.json` and `unsetup.txt`.

## Covered elsewhere

- `e2e/m12-setup.spec.ts` covers the moved install folder, a relaunch that stays shut, the status line script feeding Opus's quota, a wrapped PowerShell command's exit code, and `--unsetup` twice, and on a settings.json that is a folder (exit 1, nothing changed).
- `npm run e2e:packaged` covers these on the real installed exe:
  - The written status line through Git Bash and PowerShell: timing, no blank first row, and the bare-PATH run.
  - `--unsetup --out`, and `--unsetup` with no console (with and without `--out`) exiting within seconds, and with an unreadable settings.json exiting 1.
  - The NSIS include: `--out`, and the message on a failed exit code.
- The uninstaller's question is never run for real. Check it by hand (see the report for 12/9 第 1 點).

## Gotchas

- The fixtures have no `home` folder, so every other journey sees `not-installed` and the window never opens by itself.
- `--set` makes the folders it needs, so `home/.claude/settings.json` works on a fresh data dir.
- Claude Code reads the status line only after a restart, and so does agy for `hooks.json`. A verify run never starts either.
- When Claude Code cancels a status line run, it ends the office's script only. Whatever a wrapped status line started is left to finish by itself (a known limit).
