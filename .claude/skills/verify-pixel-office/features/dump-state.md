# Dump state

`--dump-state` boots the office in a hidden window, prints its state as one JSON line (or writes it to `--out <file>`), and exits 0. It is the scripted way to read the office without showing a window.

## Sub-features

- `dump-office` holds the player, the five creatures and any subagent drawn, as `window.__pixelOffice.state()` shows them.
- `dump-meta` holds `mode` and `dataDir`, with the home dir shown as `~`.
- `dump-out` writes the same JSON to a file.
- `dump-find-me` holds the 「AI 找我」 fields (M3): `notifications`, `banner`, `logView`, and each creature's `visit` and `speech`.
- `dump-cabinet` holds the file cabinet's view (M3) in `cabinet`.
- `dump-setup` holds the one-click setup window (12/9 第 1 點) in `setup`. `--dump-state` never opens it by itself.

## The office fields

`office` is `OfficeStateDump` in `src/shared/types.ts`, the same object `window.__pixelOffice.state()` returns and `wait-state:` reads.

| Field | Holds |
|---|---|
| `player` | `{ tile, facing, moving, frame, route }`. `route` is the click walk under way (12/9 第 6 點), `{ kind, to }` with `kind` one of `floor`, `creature`, `terminal`, `file`, `cabinet`, `board`, `update_box` or `door` (a door, clickable only while 「+N」 shows) and `to` the tile its current path ends on, else null. It turns null on arrival, on an arrow key, when a window opens, and when the window loses focus. |
| `creatures` | The five fixed creatures in `MODEL_IDS` order, then one per subagent drawn, in arrival order (M4 D6): `{ instanceId, id, look, tile, seat, facing, state, quotaColor, remainingPct, countdownSec, bubble, task, project, subagent, visit, speech, monitorColor, idle }`. Melo (`model:sonnet`) is Sonnet itself and never stands in for a subagent; each subagent is `subagent:<agentId>` with `id` `sonnet`. `tile` follows a visitor or an idle walker as it walks; `monitorColor` stays with the desk (M4 D2). Select one in `wait-state:` with `creature:<model id>.` or `creature:subagent:<agentId>.`. |
| `creatures[].seat` | Where it sits: a fixed creature's own seat; a subagent's spot, the first free guest seat left to right, else the first free waiting tile (a spot someone still stands on is not free yet); null once a subagent gets up to leave by a door, and for one resumed under its id while it walked out until it has a spot again. A subagent walking in from a door, moving up to a freed guest seat, or walking out, its last step on the door included, shows `visit` `returning`. It comes in and goes out by the door the player is not standing on. |
| `creatures[].look` | The art it wears (12/9 第 3 點): `opus`, `sonnet`, `haiku`, `fable` (owls: Koru, Melo, Lumi, Vela), `neon`, `hydrogen`, `carbon` (snakes: Prizu, Piko, Cinda) or `grok` (Zixi). `id` is still its desk and quota. The controller's desk (`id` `opus`) wears the model in use: Claude Code's from the menu, or the agy model's (`agy:gemini-4-neon-high` is `neon`). A subagent wears its real model's (`subagent.actualModel`), `sonnet` until it is known. Neon's and Hydrogen's desks wear the model the agy work reports, so a Claude `agy -p --model gemini-4-carbon-…` puts `carbon` at Neon's desk. |
| `creatures[].monitorColor` | The monitor on its desk. Null for a subagent on a waiting tile (no desk), one still walking to its guest seat (the desk stays dark until it sits), or one leaving. |
| `rooms` | The tabs at the top (12/10 第 11 點): one `{ id, name, color, current, pinned, sessions, busy, findMe, attention }` per room, the pinned ones as saved, then each other as it showed up. `name` is a folder name only (home folded to `~`, masked like any shown text), never a path, a cwd or STATE.md text; while two rooms' folders share a name, each adds the name of the folder it is in, `app（work）`, or its place among them, `app（2）` (優化第 4 點); null for the room of an office opened with no project, which takes the first project's name whose work shows up. `color` is the tab's `#rrggbb` (12/10 分頁顏色), the one the terminals the office opens for it show, null for the room with no project. `sessions` counts its active sessions (a session ends at its `SessionEnd` or 30 minutes after its last event), `busy` its creatures at work, `findMe` the calls waiting for the player's visit, `attention` whether its tab shows 「!」 (never on the current room; else a call waiting, or someone waiting on the player who was not yet waiting when the player last left the room, so going there clears it). Every other field of the dump is the current room's. |
| `currentRoom` | The current room's name as its tab shows it, or null. |
| `offstageSubagents` | Live subagents not drawn: at most 8 are drawn, one per guest seat (3) and waiting tile (5). One gets a spot, walking in from a door, when one frees up. Above 0, 「+N」 shows at the doors (DOM `#subagent-overflow`), and a click on a door, or Enter beside one, opens the subagent list. |
| `subagentList` | `{ count, selectedIndex }` while the subagent list is open, else null. `count` is every live subagent, the drawn ones first. |
| `deskLabels` | The line under each fixed desk, by model id (DOM `#desk-labels .desk-label[data-desk=<id>]`, hidden when empty): the workflow roles it covers in the workflow written, else the standard one. The controller's desk starts with 「主控」; the subagent roles sit under Melo's desk with their model, `審查(Sonnet)`. Standard (Google research is the controller's own WebSearch): `{ opus: '主控：Google', neon: '分析、審查、高風險、讀檔', hydrogen: '', grok: 'X', sonnet: '' }`. |
| `creatures[].visit` | `seated`, `going` (walking to the player), `talking` (next to the player for 5 s), `returning` (walking back), or `queued` (waiting on its seat for a free tile next to the player). |
| `creatures[].idle` | What it does with nothing to do (M4 D5): `none`, `dozing` (on its seat, a `zzz` over its head), `to_pantry`, `at_pantry` (on a pantry tile, facing up to the counter), or `returning` (new work or an exhausted quota walks it back to its seat). Always `none` while it visits the player. Only a creature on its own seat (`none` or `dozing`, and `visit` `seated` or `queued`) blocks the player. |
| `creatures[].speech` | The bubble text while it talks: `找你！` for Tier 1, `做完了！` for Tier 2. Null otherwise. |
| `creatures[].bubble` | `!` while the creature waits on the player (a permission, a finished turn), null otherwise, and null too once the player has stood by it at its seat and walked off (12/10 第 3 點): it is what is drawn. |
| `idleThresholdMs` | How long a creature has nothing to do before it idles: 20000 in normal mode. Null means never, which is isolated mode unless `PIXEL_OFFICE_IDLE_MS` is a positive integer; `PIXEL_OFFICE_IDLE_SEED` then fixes the doze-or-pantry rolls. Both variables are ignored in normal mode. |
| `popup` | The open inspect card, or null. |
| `snapshotSeq` | The last data snapshot applied, 0 before the first. |
| `controller`, `modelMenu` | The model switch: see `model-switch.md`. `modelMenu.models` lists each row's key and efforts; `selectedModel`, `selectedEffort`, `selectedController` and `selectedClaude` say what Enter starts; `step` is `home`, `model` or `conversation` (12/10 第 9 點); `homeItem` is the home step's cursor item (`model`, `accounts`, `setup` or `help`), null on the other steps; `detect` is the model step's detection, `running`, `done` or `failed`, null on the home step. |
| `notifications` | `{ tier1, tier2, toast, sound, lastSound }`: the calls that reached the player this run. `toast` counts a toast the call would show (isolated mode never shows one), `sound` counts a `play()` that succeeded, and `lastSound` is `'default'`, `'custom'` or `null` (before any sound played). All 0 / `null` at start, because calls replayed at start are dropped. |
| `banner` | `{ model, summary, offersSwitch, offersWorkflow }` while the Tier 1 banner shows (5 s), else null. `offersSwitch` is true only for Opus's quota running out: that banner takes a click, which opens the model switch menu (M5). `offersWorkflow` is true only for a temporary workflow that ran out: that banner takes a click, which opens the workflow board (M8). |
| `logView` | `{ count, selectedIndex, error }` while the log window is open, else null. |
| `update` | A new version (`auto-update.md`): `{ phase: 'none' }`, `{ phase: 'available', version }`, `{ phase: 'downloading', version, percent }`, `{ phase: 'installing', version }` or `{ phase: 'failed', version, message }`, each with `bannerShown` (false once ✕ closed the banner for that version). The box stands, and blocks the player, whenever `phase` is not `none`. |
| `workflowBoard` | The workflow board (`workflow-board.md`) while open, else null: `{ loading, row, draft, expiry, template, draftTemplate, dirty, busy, error, notice }`. `row` is a role, `template` or `expiry`; `draft` maps each role to an option id. |
| `workflow` | The workflow last written: `{ active, templateName }`, `active` null before the first write. Null until main first answers. |
| `setup` | The one-click setup window (`setup.md`) while open, else null: `{ step, available, row, items, op, files, changed, backups, errors, error }`. `step` is `loading`, `failed`, `items`, `confirm` or `busy`; `row` is an item id, `install`, `remove` or `later`; `items` is `[{ id, status, checked, installable, removable }]` in `hooks`, `statusline`, `agy`, `codex` order; `op` is `install` or `remove` on the confirm step and after a write; `files` are the files the confirm step lists, `~`-folded; `changed`, `backups` and `errors` are the last write's. |
| `accounts` | The 模型帳號 window (`accounts.md`, 12/9 第 4 點) while open, else null: `{ step, row, accounts, action, checks, notice, error }`. `step` is `loading`, `failed`, `list`, `confirm` or `busy`; `row` is `claude`, `agy`, `codex` or `grok`; `accounts` is `[{ id, installed, login }]` with `login` `logged_in`, `logged_out` or `unknown`, never an email or a name; `action` is `login`, `logout` or `install` on the confirm and busy steps; `checks` counts the answers since it opened. |
| `cabinet` | `{ tab, selectedIndex, selectedId, viewingId, itemCount, error, scrollTop }` while the file cabinet is open, else null. `tab` is `claude_md`, `skills`, `plugins` or `manual` (12/9 第 5 點). `selectedId` and `viewingId` are opaque ids from main, or a manual chapter's id on `manual` (`walking`, `objects`, `creatures`, `find-me`, `workflow-board`, `setup`, `accounts`, `faq`); `viewingId` is null on the list. `scrollTop` is the first line of the open file or chapter in view, 0 on the list. |

## How to get to it (user POV)

- Run `electron . --dump-state`, or `electron . --dump-state --out <file>`.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds.

- **Dump to a file.** Run `D cli --name dump-state --expect-code 0 -- --dump-state --out "{evidence}/dump.json"`. It shows exit code 0. `dump.json` has `mode` `isolated`, a `dataDir` under `~\...\pixel-office-verify-*\data`, the player `{ tile: {x:9,y:11}, facing: "down", moving: false, frame: 0, route: null }`, and five creatures at the seats listed in the README, each `visit` `seated`, `idle` `none` and `speech` null. `idleThresholdMs` is null: a verify run never idles unless it passes `--idle-ms`. `notifications` is `{ tier1: 0, tier2: 0, toast: 0, sound: 0, lastSound: null }`, and `banner`, `logView`, `cabinet`, `setup` and `accounts` are null. `--dump-state` runs no status command, so it never picks a default controller.
- **Proof.** Use `dump.json` and `cli.json` in the evidence dir.

## Gotchas

- Prefer `--out`. Electron's stdout in a real PowerShell console was never measured. Through the driver, stdout is a pipe and works.
- No window is shown, so there is no screenshot. Use `D app --do "state shot"` for a visual.
- The office must publish its state within 20 s, or the command exits 1 with `did not publish its state`.
