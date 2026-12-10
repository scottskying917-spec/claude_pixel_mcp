# Desk monitor

Every desk carries a small monitor that glows by what its creature does (M4 D2). Editing glows blue, Bash orange, reading cyan, delegating purple, verifying green, any other tool white, and an idle creature's monitor is off. The colour stays with the desk: a creature that walks to the player leaves its monitor glowing as it was. A subagent lights the guest desk it sits at by its own tools, once it has sat down there: the desk stays dark while it walks in or moves up. One on a waiting tile has no desk and no monitor.

## Sub-features

- `monitor-tools`: the tool groups shared with the card's phrases. Edit, Write, MultiEdit and NotebookEdit are `blue`; Bash and PowerShell `orange`; Read, NotebookRead, Grep, Glob and LS `cyan`; Agent and Task `purple`; any other tool, or work with no tool, `white`.
- `monitor-states`: the state wins over the tool. `verifying` is `green` even through Bash (a test run), `delegating` is `purple` even through Bash (an `agy -p` or `grok -p` call), and `idle` or an exhausted quota is `off`.
- `monitor-guest-desk`: a subagent's guest desk glows by the subagent's own tools.
- `monitor-card`: walking up to a busy creature opens its card, with `專案：<folder>` after the task, 「上次」 for the newest result, and up to four 「更早」 rows as `HH:mm 結果 · 摘要`.

## How to get to it (user POV)

- Work in Claude Code with the hook installed. Koru's monitor changes colour with each tool, and a subagent lights its guest desk.
- Walk up to a busy creature to read its card.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds. Every monitor starts `off`, because everyone starts idle.
- Hydrogen sits on `{11,4}`, so the tile across its desk is `{11,6}`. No guest seat touches that tile, so only Hydrogen's card can open there.

- **Whole feature.** Run `D app --journey desk-monitor`. It prints a `PASS` line per check and `RESULT PASS` in about 40 s. Each colour check waits for `monitorColor` in the dump, then reads one screen pixel, the middle of the monitor on that creature's desk, and compares it with `MONITOR_SCREEN` in `src/renderer/visuals.ts`. The journey takes these steps:
  1. It checks that all five monitors are `off` in the dump and on screen. See `NN-all-off.png`.
  2. It writes five finished tasks for Hydrogen, A to E, each a `working` then an `idle` activity line.
  3. Three subagent starts bring three subagents (Melo's look until their model is known) to the guest seats `{2,7}`, `{14,7}` and `{17,7}`. Each then runs a tool of its own (a `PreToolUse` with its `agent_id`): Bash lights `{2,7}`'s desk orange, Edit `{14,7}`'s blue, and Read `{17,7}`'s cyan.
  4. Opus runs `mcp__demo__lookup`, a tool in no group: white. Then Opus runs `npx vitest run` through Bash: green, because verifying wins over Bash's orange. Neon's activity line says `verifying`: green.
  5. Opus runs `agy -p ... --model gemini-4-hydrogen-high` through Bash with a plain description. Opus turns `delegating` and purple; Hydrogen works on the call with no tool of its own: white.
  6. It checks all eight monitors in one read: purple, green, white, off and off on the five desks, and orange, blue and cyan on the guest desks. See `NN-desks-glowing.png` and the close-up `NN-desks-closeup.png`.
  7. The player walks up to `y:6`, then right to `{11,6}`. Hydrogen's card opens, line for line what `popupLines(state().popup, "Piko")` makes. Its lines are `Piko · hydrogen`, `工作中`, the call's description, `專案：demo-office`, `已跑 ...`, `額度 ?`, `上次 完成 · E：...`, `更早`, and four `HH:mm 完成 · <task>` rows, D to A. See `NN-hydrogen-card.png`.
  8. The player walks two tiles down, and the card closes. An `idle` line for Opus turns its monitor off again.
- **By hand.** Run `D app --do 'emit:"activity --model neon --state verifying --task t" wait-state:creature:neon.monitorColor=green shot:green'`.
- **Proof.** Use `result.json` (each colour with the pixel it read and the one it wanted), `steps.jsonl`, and the four PNGs.

## Gotchas

- The pixel is read from a one-CSS-pixel screenshot (`onePixelRgb` in `scripts/actions.ts`). The window draws the office at 3x, so `screenOf` in `scripts/journeys/office-life.ts` follows `drawMonitor` in `src/renderer/creature-overlay.ts`, and the colours come from `MONITOR_SCREEN` in `src/renderer/visuals.ts`. If the monitor art moves, move `screenOf` with it.
- `emit-hook:` has no payload for a subagent's own tool call or for an unknown tool. The journey builds those with `fixtures/hook-payloads.ts` and pipes them through the same `emit.ts hook` (its `hook:` steps in `steps.jsonl`).
- `Agent` and `Task` (purple) and `PostToolUse` keeping the tool's colour are covered by `e2e/m4-monitor-card.spec.ts`, not by this journey.
- A guest desk stays dark (`monitorColor` null, the screen `MONITOR_SCREEN.off`) until its subagent sits there, though `seat` already names it while the subagent walks in or moves up. The `subagents` journey checks both.
- The card's edge cases (a long row cut with `…`, a card next to a visitor in a corner, always inside the window) are covered by `e2e/m4-monitor-card.spec.ts`.
- Verify runs count the office as focused while no window of the app has the OS focus (優化第 3 點), so another program in front never eats a key. A walk that makes no progress fails with the window focus: `app: false` means another window of the app holds it, `app: true` that the office ignored the key. Either is a finding, not the desktop.
