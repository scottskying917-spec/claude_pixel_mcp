# Several projects: one room each

One room per project (12/10 第 11 點): every project's work lands in its own room, with its own Koru, subagents and Grok colour, and the office shows one room at a time. Tabs on the top wall (`#room-tabs`) list the rooms by folder name, the current one lit. Each tab starts with a swatch of the room's colour (12/10 分頁顏色): no two rooms share one while the ten-colour palette lasts, and a terminal the office opens for the room (switch, 「＋」, `--launch`) is a Windows Terminal tab titled with the room's name and kept so (`--title <name> --suppressApplicationTitle --tabColor <colour>`), in that colour; with no wt the console window keeps the program's name. A room is its project folder (優化第 4 點): two folders of one name are two rooms, whose tabs add the folder each is in, `app（work）`, or their place, `app（2）`, when those share a name too; a click on a tab or a number key 1–9 switches rooms (not while a window is open). The player stays on the same tile, or moves to the nearest free one when a creature sits there in the new room, and the window's title becomes `Pixel Office: <name>`. Only folder names show: never a path, a cwd, or any other text of a STATE.md.

## Behaviours

- `rooms-tabs`: one `.tab` per room in `state().rooms` order (pinned ones as saved, then each other as it showed up), each `<number><name>` with `.current` on the current one, then `.add` (「＋」). It never takes the focus. `state().currentRoom` names the current room.
- `rooms-switch`: a click on a tab, or the keys 1–9, switch rooms; a key past the last tab, or any of them while a window is open, does nothing; a tab click while a window is open only closes the window (12/10 第 8 點). The current room, when pinned, is saved as `launcher.json`'s `lastProject`; switching to a room that only showed up by its work leaves it as it was. A room shown for the first time has everyone at their seat; a room seen before shows each creature where it stood when the player left (12/11 第 5 點): its visit and idle walk go on from there, a subagent that finished meanwhile is gone and one that came is on its spot, however fast the switches come (`e2e/m15-rooms.spec.ts`, `src/shared/world.test.ts`).
- `rooms-own-creatures`: each room has its own office machine: its Koru works only on its project, its subagents take its own guest seats from the first, and the other room's never show. A session stays in the room its first event went to, even when it works in a subfolder (`cd src`, a worktree subagent) later.
- `rooms-add`: 「＋」 asks for a folder (isolated mode: `<dataDir>/pick-folder.txt`, no file = a cancel). A folder outside the data dir is accepted, as the test named it, but its `.ai/STATE.md` is not read in isolated mode. A new project gets a pinned room, the office switches there, and a new terminal opens in it with the CLI alone, never a hand-off prompt (isolated: the fake terminal): the project's own saved controller from `controller.json`'s `projects` when it passes the model switch's checks (an agy model in agy's list, Codex installed and not logged out by its last check), else plain `claude`; nothing is saved. A project with a pinned room only switches; one whose room only showed up by its work is pinned in the picked folder, with no terminal. A cancel changes nothing. At most 8 pinned; past that the oldest pinned room that is neither current nor the one just pinned is unpinned.
- `rooms-unpin`: 「✕」 shows on a pinned room that is neither current nor has a session; a click unpins it, and a quiet one closes at once. An unpinned room closes once quiet (no session, work, subagent, background job or waiting call) for 5 minutes.
- `rooms-calls`: a call from another room shows the banner `<name>：<角色> 找你` with `→ 點這裡切過去`, its tab a red `!`, the sound and the toast (titled `Pixel Office: <name>`; never shown in isolated runs); nobody walks in the current room. A click on the banner, the toast or the tab switches there, and the creature then walks over. A call no longer due (its creature started new work since) is dropped. Calls with no project (quota, workflow) show in the current room. The log lists every room's.
- `rooms-grok`: Grok reads the current room's own `.ai/STATE.md` 額度 block, so it is red only in the room whose file says Grok is out.
- `rooms-controller`: each room keeps its own controller (`controller.json`'s `projects`, the top-level entry for every other room); the model menu, the conversation list and new terminals use the current room's folder.
- `rooms-card`: each card shows `專案：<its project>`.
- `rooms-no-leak`: neither the dump nor the page text holds a path of the run or STATE.md free text.
- `rooms-tabs-clear`: the tabs cover none of the inspect card, the banner and the model menu, which are drawn over them.

## How to get to it (user POV)

- Open the office for one project (`npm run launch` or `electron . --project <folder>`) and work in Claude Code in another project too: a second tab shows. Or click 「＋」 and pick a folder.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds. The run binds `alpha`, a folder inside the data dir, with `-- --project "{tmp}/data/alpha"`. In isolated mode every event's `cwd` must lie inside the data dir, or the office reads no STATE.md from it.
- The journey writes `alpha/.ai/STATE.md` and `beta/.ai/STATE.md` in the data dir itself, each with a task and a phase in free text holding a marker, then a 額度 block. `beta`'s first block has a `neon` line only, so Grok is not out yet. Nothing goes in `fixtures/demo-data/`.

- **Whole feature.** Run `D app --journey multi-project -- --project "{tmp}/data/alpha"`. It prints a `PASS` line per check and `RESULT PASS` in about 45 s. Without the bound project it stops at once with the command to use. The journey takes these steps:
  1. The tabs read `1alpha* ＋`, `rooms` holds alpha alone, pinned and current, and Grok is not red.
  2. Hook payloads with a `session_id` and a `cwd`: a subagent start from session `s-alpha` in `alpha`, and a subagent start and an Edit from `s-beta` in `beta`. The tabs read `1alpha* 2beta ＋`; alpha's room shows alpha's subagent on `{2,7}`, none of beta's, and Koru not working. See `NN-room-alpha.png`.
  3. The `2` key: beta's room, its Koru working on `beta`, its subagent on `{2,7}`, the title `Pixel Office: beta`. See `NN-room-beta.png`.
  4. The player walks up to `y:6`, then left to `{2,6}`: the beta subagent's card shows `專案：beta`, clear of the tabs, and the leak check runs: the dump and the page text hold no form of the run's temp path (as is, with `/`, JSON-escaped, or its folder name), no marker, and no `任務` or `階段`. See `NN-card-beta.png`.
  5. `beta`'s STATE.md is rewritten with a `grok` line: Grok turns red; the `1` key goes to alpha, where Grok is not red.
  6. A `Stop` from `s-beta` while in alpha: the banner reads `beta：Koru 找你` with `→ 點這裡切過去`, the tab `2beta!`, Koru stays seated; the banner is clear of the tabs. See `NN-call-from-beta.png`. A click on the banner goes to beta, and beta's Koru walks over. See `NN-koru-walks-in-beta.png`.
  7. `m` opens the model menu: it names `專案 beta`, never `alpha`, clear of the tabs (see `NN-model-menu.png`). Esc closes it, a click on alpha's tab goes back, and the leak check runs a last time; the guards saw no real toast.
- **Proof.** Use `result.json` (the tabs, `rooms`, the boxes compared), `steps.jsonl` (each `hook:` step with its session and project), and the PNGs.

## Gotchas

- `--mkdir` makes folders under `{tmp}`, not inside the data dir, and writes no STATE.md, so the journey makes its own two projects. Bind `{tmp}/data/alpha` exactly.
- In isolated mode the bound project's own STATE.md is the data dir's `STATE.md` (the fixture's, whose Grok reset has passed). `beta/.ai/STATE.md` is read once an event comes from `beta`.
- 「＋」, 「✕」, pinned rooms surviving a restart, and each room's own controller are covered by `e2e/m15-rooms.spec.ts`; the file cabinet staying on the data dir's project in isolated mode by `e2e/m4-multi-project.spec.ts`; the room rules (grace, pending calls, the 8-pin cap) by `src/shared/rooms.test.ts`.
- Two folders of one name are two rooms (優化第 4 點), their tabs `alpha（data）` and `alpha（other）`: `e2e/m15-rooms.spec.ts` and `src/shared/rooms.test.ts` cover it, while this journey opens folders of different names.
- Verify runs count the office as focused while no window of the app has the OS focus (優化第 3 點), so another program in front never eats an arrow or number key. A walk that makes no progress fails with the window focus: `app: false` means another window of the app holds it, `app: true` that the office ignored the key. Either is a finding, not the desktop.
