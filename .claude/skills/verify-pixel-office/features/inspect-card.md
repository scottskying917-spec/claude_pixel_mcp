# Inspect card

Walk up to a busy creature and a semi-transparent card opens under the tile in front of its desk. It shows the creature's name and model, its state, what it is doing in plain Traditional Chinese, its project, the time it has run, its quota, its last result on the 「上次」 line, and up to 4 earlier results under 「更早」 as `HH:mm 結果 · 摘要`: five results at most, with no repeats. The task line is the call's own `description` (Bash, PowerShell, Agent, Task), sanitized and cut to 40 characters, or a fixed phrase per tool or event. It never shows a command, tool input or raw event name. An idle creature opens a card only while the player faces it (12/9 第 6 點 D6): it says 「閒置中」 with no task, and walking past its desk without turning to it opens nothing. Walking away closes the card. The card never takes focus, so the arrow keys keep working.

## Sub-features

- `card-open`: next to a busy creature, or across its desk in a straight line, the card opens. Its lines are exactly what `popupLines` makes of `state().popup`.
- `card-redacted`: the task line is the call's plain description with its key shown as `[REDACTED]` and its markup as text. No line starts with `$ `, and the command, the key and the raw event name appear nowhere in the card or the state.
- `card-idle`: next to an idle creature or across its desk, not facing it, no card opens; facing it opens its card with 「閒置中」 and no task line.
- `card-close`: stepping out of reach closes the card.

## How to get to it (user POV)

- While Claude has Neon working through `agy -p`, walk the player with the arrow keys to the tile in front of Prizu's desk.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds, with the player on spawn `{x:9,y:11}`. Neon sits on `{8,4}` and Hydrogen on `{11,4}`, so the tiles in front of their desks are `{8,6}` and `{11,6}`.

- **Whole feature.** Run `D app --journey inspect-card`. It prints a `PASS` line per sub-feature and `RESULT PASS`.
- **Busy Neon.** `emit-hook:agy-neon-key` sends a `PreToolUse(Bash)` payload whose command is `GEMINI_API_KEY=<fake key> agy -p "review the diff" --model gemini-4-neon-high` and whose description is `<b>M2.6</b> 用 <fake key> 跑單元測試`. Neon's `task` reads `<b>M2.6</b> 用 [REDACTED] 跑單元測試`, and the state holds nothing of the command.
- **Idle Hydrogen.** The player walks up to `y:6`, then right to `{11,6}`, with real arrow-key taps, facing right. `state().popup` is null and `#inspect-popup` is hidden (`NN-idle-no-card.png`). `ArrowUp` only turns the player to the desk: `popup` is Hydrogen's with `state` `idle` and `task` null, and the card's second line is `閒置中` (`NN-idle-card.png`).
- **Open.** The player walks left to `{8,6}`. `popup.instanceId` is `model:neon`, the card is shown, and its line divs equal `popupLines(popup, "Prizu")`: `Prizu · neon`, `工作中`, `<b>M2.6</b> 用 [REDACTED] 跑單元測試`, `專案：demo-office`, `已跑 HH:MM:SS`, `額度 ?`, and `上次 逾時 · Neon：審查卡片白話計畫`. See `NN-neon-card.png`.
- **Close.** Two taps down to `{8,8}`. `popup` is null and the card is hidden. See `NN-card-closed.png`.
- **By hand.** Run `D app --do "emit-hook:agy-neon-key wait-state:creature:neon.state=working press:ArrowLeft hold:ArrowUp:1500 wait-state:popup.instanceId=model:neon shot:card"`. One tap left reaches `x:8`, and the held key walks up until the desk stops the player on `{8,6}`.
- **Proof.** Use `result.json` (the card lines and `state().popup` from one read), `steps.jsonl` (every key with the player before and after), and the four PNGs.

## Gotchas

- The journey reads the card's DOM and `state().popup` in one `page.evaluate`, so the `已跑` line cannot drift between them. It retries for up to 2 s while the card catches up with the frame that opened it.
- `額度 ?` is expected: the fixture's agy data is stale, so Neon's quota is unknown. Write `emit:"quota --model neon --remaining 50"` first to see `額度 50%`.
- The `上次 逾時` line is the fixture's agy call, which timed out when the events were replayed at start. The fixture is `v: 2`, so its plain summary shows. A `v: 1` line from before M2.6 never shows its own summary: the office rebuilds a phrase from its fields.
- The card closes by `hidden`. Its last lines stay in the DOM while it is hidden, so assert `hidden` and `popup`, not empty text.
- A subagent's card names the model it really runs (`Melo · claude-sonnet-5 · Explore`), and its task line is the description of the Agent call that launched it. `e2e/m2-visuals.spec.ts` covers it; this journey does not.
- Verify runs count the office as focused while no window of the app has the OS focus (優化第 3 點), so another program in front never eats a key. A walk that makes no progress fails with the window focus: `app: false` means another window of the app holds it, `app: true` that the office ignored the key. Either is a finding, not the desktop.
