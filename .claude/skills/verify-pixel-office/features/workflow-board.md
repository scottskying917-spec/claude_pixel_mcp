# Workflow board (M8)

A whiteboard on the wall at `{9,1}` and `{10,1}`, straight above the spawn, opens the 分工板: which model takes each role of the multi-model workflow (階段 1 分析, 一般審查, 高風險審查, Google 研究, X 研究, 大量讀檔、log). Each role offers a fixed list of options, the default marked 「（推薦）」, each with its group's weekly quota beside it. Changes stay a draft until Enter writes them. Main then writes `pixel-office-workflow.md` to Claude Code's rules folder (`~/.claude/rules/`), which every new Claude Code session loads, and saves the choice in `workflow.json` in userData. The three built-in templates are 標準分工（推薦）, 只用 Claude and 省額度. S saves the draft as 「自訂 N」, up to nine. A write can last until the Gemini or the agy Claude weekly reset. The office then sends Opus over with 「暫行分工到期，點這裡改回標準分工」, and a click opens the board with the standard workflow ready to write. The last row, 停用, deletes the rules file so new sessions follow CLAUDE.md again. Codex（唯讀）(12/9 第 4 點) is the last option of 階段 1 分析, 一般審查, 高風險審查 and 大量讀檔: written as `codex exec -s read-only`, its roles show on Melo's desk on a line of their own (「Codex：分析」), and while Codex is not on the office's PATH or its last check said logged out the option is grayed with 「（Codex 沒有安裝）」 or 「（Codex 沒有登入）」 and a warning, still writable (`e2e/m14-accounts.spec.ts`). When the reset time of a group's weekly quota that was out or under 10% passes, Neon (Gemini) or Opus (Claude Code, agy Claude) comes over with a Tier 1 call.

## Sub-features

- `board-object`: the two `W` tiles are solid. Enter or Space beside either half, standing still, opens the board, and so does a left click on it, which first walks the player beside it (12/9 第 6 點). No letter opens it. It is in the scene's one-window rule with the menu, the log and the cabinet.
- `board-draft`: ↑↓ move between the six roles, the 模板 row, the 期限 row and the 停用 row, and ←→ change the value (nothing on 停用). An option whose agy model `agy models` does not list is skipped. Esc closes and drops the draft. `workflowBoard` in the dump is `{ loading, row, draft, expiry, template, draftTemplate, dirty, busy, error, notice }`.
- `board-quota`: beside each option is `Gemini 每週 N%`, `Claude Code 每週 N%`, `agy Claude 每週 N%` or `Grok 未量測`, with `--` for a stale or missing reading. An option is grayed (`div.paused`) with 「（額度用完，MM/DD HH:mm 恢復）」 while its group is out, or while the bound `STATE.md` 額度 block names its model with `resets_at` ahead. It stays selectable, with a warning line.
- `board-write`: Enter on a role row or the 期限 row writes. Main refuses an option a role does not offer, an agy model agy does not list, and an expiry whose reset time cannot be read. It writes the rules file atomically, reads it back, then writes `workflow.json`; when the read-back or `workflow.json` fails, the rules file is put back as it was (or removed when there was none), so it never says what `workflow.json` does not. The board then says 「已寫入。新的 session 才會照新分工；目前的 session 請它重讀 <path>」. `workflow` in the dump is `{ active, templateName }`.
- `board-off`: Enter on the 停用 row records nothing written in `workflow.json`, then deletes the rules file. The board says 「已停用：規則檔刪掉了，新的 session 會照 CLAUDE.md 的分工」. A rules file with nothing recorded (a lost `workflow.json`) is named in the title (「沒有紀錄（規則檔還在）」) and a warning, and a recorded one that is gone gets a warning too. A `workflow.json` that does not parse is kept as `workflow.json.bak` before anything overwrites it.
- `board-templates`: on the 模板 row ←→ picks a template, and Enter puts it in the draft and moves to the 期限 row. S saves the draft as 「自訂 N」 and refuses a copy of an existing template. A saved template's name always comes from its id, never from text in `workflow.json`, and the rules file names only a built-in template (a saved one is 「自訂分工」). Delete removes a custom template and refuses a built-in one.
- `board-expiry`: the 期限 row offers 一直用, 到 Gemini 每週額度重置 and 到 agy Claude 每週額度重置, the last two with the time read from agy's weekly `reset_time`. At that time a `workflow_expired` call comes once (Tier 1, Opus). Its banner (`banner.offersWorkflow` true) and its toast open the board on the 期限 row with the standard workflow in the draft. One Enter writes it.
- `board-reset-notice`: a group's weekly window that is out or under 10%, and has not reset yet, is remembered with its reset time in `workflow.json` (`lowQuotas`). Once that time passes a `quota_reset` call (Tier 1) comes once, whatever the readings say: the time comes from the provider, and Claude Code's statusline only moves while Claude Code runs. A reading whose window already reset is never remembered. A reset while the office was closed is still announced at the next start.
- `board-desk-labels`: under each fixed desk a line names the roles it covers (`deskLabels` in the dump; `dump-state.md`), from the workflow written, else the standard one. A write, 停用 and an expiry that reverts all change it at once.
- `board-isolated`: in isolated mode the rules file goes to `<dataDir>/claude-rules/pixel-office-workflow.md` and `workflow.json` to `<dataDir>`. The real `~/.claude` is never read or written, and no real toast shows.

## How to get to it (user POV)

- Walk straight up from the spawn to the whiteboard and press Enter, or click it.

## Driving it with drive.ts

- **Whole feature.** Run `D app --journey workflow-board`. It needs no setup. It prints a `PASS` line per check and `RESULT PASS`:
  1. `emit:quota --model neon --remaining 0 --window week` puts Gemini's week out for three days. Neon turns red.
  2. With nothing written, the desk labels read the standard workflow, `主控：Google` on the controller's desk (Google research is its own WebSearch) and every other Gemini role on Prizu, and each sits under its desk inside its three-tile column, two lines at most. The player walks up to `{9,2}`. ArrowUp only turns it to face the board (`NN-board-closeup.png`).
  3. Enter opens the board on the standard workflow with 「（推薦）」 on every default, and no rules file yet. 階段 1 分析's Neon High is grayed with its return time and the warning (`NN-board-open.png`).
  4. Six ArrowDowns reach the 模板 row. ArrowRight picks 只用 Claude, and Enter puts it in the draft. ArrowRight on the 期限 row picks the Gemini reset (`NN-template-in-draft.png`). Still nothing is written.
  5. Enter writes `<dataDir>/claude-rules/pixel-office-workflow.md`: 只用 Claude, the expiry with its zone, the Sonnet and Fable reviewers, and the empty arena seat. `workflow.json` holds it, and the board says how a session picks it up (`NN-written.png`). The desk labels follow in the dump: `主控：分析、Google` on the controller's desk, `審查(Sonnet)、高風險(Fable)、讀檔(Haiku)` on Melo's, none on Prizu's. On screen every label hides while the board is open, so none shows through it.
  6. A mix of options saved with S becomes 自訂 1 (`NN-template-saved.png`).
  7. Two ArrowDowns reach 停用. Enter deletes the rules file, `workflow.json` records nothing written, and the title says CLAUDE.md is in effect (`NN-disabled.png`). The desk labels are the standard ones again. Esc closes the board, and the standard labels show under their desks (`NN-labels-after-board.png`).
  8. `emit:` takes Gemini's week to 4% with a reset 2 s away, then to 100% after it. Neon walks over with 「Gemini 每週額度恢復了」, one Tier 1 call (`NN-quota-reset.png`). The guards saw no real toast.
- **Proof.** `result.json`, `steps.jsonl` (each `wait-state:` with the value it saw), and the PNGs named above.
- **The expiry.** The journey does not wait for one. `e2e/m8-workflow-board.spec.ts` writes a reset 8 s away, waits for the banner, clicks it, and writes the standard workflow back.

## Gotchas

- The board reads quota when it opens. Close and reopen it to see a change that `emit:` made while it was open.
- `emit quota` takes `--window week` for the weekly window. Without it, emit writes the 5h window, which grays an option only when it is out and never changes the weekly percent.
- The fixture's statusline and agy usage are old, so every percent shows `--` until `emit:` writes fresh data.

## Manual checks (a verify run never does them)

- In the installed app, write 只用 Claude, then start a new Claude Code session and ask it which model reviews. It should name the Sonnet subagent from `~/.claude/rules/pixel-office-workflow.md`. Claude Code loading the rules folder is outside any verify run.
