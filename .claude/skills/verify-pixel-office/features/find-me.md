# AI 找我 (find me)

When an AI needs the user, it gets up and walks over. Tier 1 calls (Opus finished a whole task, anyone waiting on the user, Opus's quota running out) walk the creature next to the player, where it says 「找你！」, and add a Windows toast, a banner at the bottom right of the window and a short sound. Tier 2 calls (a Neon, Hydrogen or Grok call that finished, a subagent that stopped) walk over and say 「做完了！」, with no toast, banner or sound. A subagent walks over itself, never Melo, and then leaves by the door (M4 D6). Every call adds a row to the log window by the file icon `f`, in plain words: who, the project folder, and what happened. The log never holds a command, a path or a key. After a 5 s talk the creature walks back to its seat.

## Sub-features

- `find-me-tier1-stop`: an Opus `Stop` with an empty `background_tasks` list is Tier 1. Opus leaves its seat, walks to a free tile next to the player (left, right or below first), faces them and says 「找你！」. `notifications` counts `tier1`, `toast` and `sound` once each (`lastSound` `'default'`, or `'custom'` when a custom sound plays). After the talk Opus returns to its seat and stays `waiting_user` (`!` bubble, task 「等你回覆」) until that session's next tool call, `SessionEnd`, or the 12-hour anti-zombie limit; its `!` goes once the player has stood by its seat and walked off (`find-me-wait-seen`). A paused `Stop` (with `background_tasks`) shows no `!`.
- `find-me-custom-sound`: placing `find-me-sound.wav`, `find-me-sound.mp3` or `find-me-sound.ogg` (first found, <= 2 MB) in `%APPDATA%\claude-pixel-office\` (or `PIXEL_OFFICE_DATA_DIR` in isolated mode) plays it via a Blob URL without restarting; missing, unreadable, empty, over-limit or unplayable files fall back to the built-in default sound (`e2e/m3-find-me.spec.ts` covers custom/corrupt/removed).
- `find-me-banner`: a Tier 1 call shows `#find-me-banner` with `<name>：<summary>`, here `Koru：這輪做完了`, for 5 s. `state().banner` is `{ model, summary, offersSwitch }` while it shows, then null. Only Opus's quota running out sets `offersSwitch`: that banner gains a hint line and takes a click, which opens the model switch menu (M5; the cursor starts on agy Opus while Claude Code is the controller, see [model-switch](./model-switch.md)); every other banner ignores the mouse.
- `find-me-isolated`: in isolated mode the app never shows a real toast (it only counts it) and plays the sound at volume 0. The driver's guards prove both: main's `Notification.show` only counts, and every page sound is recorded with the volume the app set, then played at volume 0 (not muted, so it meets the same autoplay rules as the app's own sound).
- `find-me-return`: after the talk the creature walks back to its seat and faces down. The speech bubble and the banner are gone; after a whole-task `Stop`, Opus keeps the `!` waiting cue until the session's next tool call, or until the player has stood by its seat and walked off.
- `find-me-wait-seen` (12/10 第 3 點): the player standing by a creature that waits at its seat (next to it, or across its desk) keeps its `!`; once the player walks off, that wait counts as seen and `creature.bubble` turns null while it still waits. Its next wait starts later and shows `!` again. A visit that finds the player away from its seat sees nothing; one that starts while the player stands by the seat, or a quota running out meanwhile, keeps the wait unseen until the player walks off. Seen waits are kept per room in the renderer, and the current room forgets those that ended. `e2e/m2-visuals.spec.ts` (M2-U4, last step) and the `noteSeenWaits` unit tests cover it.
- `find-me-tier2-done`: a `grok -p` Bash call that ends with a `PostToolUse` walks Grok over to say 「做完了！」. Only `tier2` grows. Toast, sound and banner stay as they were.
- `find-me-log`: Enter (or Space) on a tile next to `f`, or a click on it, opens the log window. A click first walks the player next to `f` (12/9 第 6 點). It lists the calls newest first as `▶ HH:mm <name> · <project> · <summary>`, and holds no `grok -p` and no key. The arrows move its cursor, never the player. Esc closes it.
- `find-me-background-pending`: a `Stop` whose `background_tasks` is not empty is not a call, because the task is not done yet. The unit tests in `src/shared/state-machine.test.ts` cover it; the journey does not.

## How to get to it (user POV)

- Install the hook snippet in Claude Code's settings, open the office, and let Claude finish a task. Koru walks over with the toast and the sound. A finished `agy -p` or `grok -p` call walks Prizu, Piko or Zixi over without them.
- Walk the player to the tile below `f` (top right, left of the cabinet) and press Enter to read the log.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds, with the player on spawn `{x:9,y:11}`. Opus sits on `{5,4}`, Grok on `{14,4}`, and the file icon is on `{15,1}`, so the tile below it is `{15,2}`.
- Calls made while the office replays its data at start are dropped, so the fixture's events bring nobody over. Every count starts at 0.

- **Whole feature.** Run `D app --journey find-me`. It prints a `PASS` line per check and `RESULT PASS` in about 25 s. The journey takes these steps:
  1. It checks that `pixelApi.isolated` is true, that `notifications` starts at zero with `lastSound` null, and that `banner` is null.
  2. `emit-hook:opus-stop` pipes a raw `Stop` payload with `background_tasks: []`. It waits for `creature:opus.visit=going`, then until Opus is off its seat, and checks that it walks `waiting_user` (`!` / 「等你回覆」) with no speech bubble yet. See `NN-opus-walking.png`.
  3. It waits up to 20 s for `creature:opus.visit=talking`. It checks that Opus stands next to the player, faces them, and says 「找你！」 in the state and in `#speech-layer`. It checks the banner in the state and in the DOM, `notifications` `{ tier1: 1, tier2: 0, toast: 1, sound: 1, lastSound: "default" }`, no real toast, and one `find-me.wav` played at volume 0. See `NN-opus-talking.png`.
  4. It waits for `creature:opus.visit=seated` and checks that Opus is on `{5,4}` facing down, still `waiting_user` (`!` / 「等你回覆」), with no speech bubble and no banner.
  5. `emit-hook:grok-call` and then `emit-hook:grok-done` send a `grok -p` Bash call with a fake key in its command, and its `PostToolUse`. The new tool call clears Opus's `!` (`delegating`, `bubble` null). It waits for `creature:grok.visit=talking`, checks 「做完了！」 next to the player, and checks that only `tier2` grew, with no banner and no second sound. See `NN-grok-talking.png`. Then it waits for Grok to sit again.
  6. It taps ArrowRight to `x:15` and ArrowUp to `{15,2}`, presses Enter and waits for `logView.count=2`. It checks `logView` `{ count: 2, selectedIndex: 0, error: null }` and the two rows: `▶ HH:mm Zixi · demo-office · Grok：查 Phaser 4 的社群反應`, then `  HH:mm Koru · demo-office · 這輪做完了`. It checks that the window text and the state hold no `grok -p` and no fake key. See `NN-log-window.png`.
  7. It presses Esc, waits for `logView=null`, and checks that the window is hidden, the player still stands on `{15,2}`, and the counters did not move.
- **By hand.** Run `D app --name find-me-by-hand --do "emit-hook:opus-stop wait-state:creature:opus.visit=talking shot:talking state"`. Opus walks over and talks. The state file shows `speech` `找你！`, `banner`, and `notifications`.
- **Proof.** Use `result.json` (each check with what it read, the guards' toast count and sound volumes included), `steps.jsonl` (each emit and wait-state, every key with the player before and after), and the four PNGs.

## Gotchas

- Do not send `opus-stop`, then `idle-prompt`, then `permission-bash` in that order. After a `Stop`, an `idle_prompt` is swallowed (Claude Code sends one about 60 s after it stops), and a `PermissionRequest` that follows it is swallowed too, on purpose. Real Claude Code always sends a `PreToolUse` before a `PermissionRequest`, which starts new activity and lifts the hold.
- The banner lasts 5 s from the call. Opus walks about 10 tiles at 200 ms a tile, so it starts talking about 2 s in and the banner is still up for the talking screenshot. A slow machine that took over 5 s to get there would fail the banner check on the talking step.
- `toast` counts a toast the call would show. In isolated mode main never calls `Notification.show`, and the driver's guard would count it if it did, so `realToasts` must stay 0.
- `sound` counts only a `play()` that succeeded. The app sets volume 0 in isolated mode, and the guard mutes on top, so a verify run is never audible.
- The grok call's command carries a fake key (`GROK_COMMAND` in `fixtures/hook-payloads.ts`). The log row shows the call's description instead, and neither the command nor the key reaches the window or the state.
- A visitor never blocks the player, and it retargets each step while the player walks. The journey waits for each creature to sit again before it walks, so the log screenshot shows the office at rest.
- The real toast, its click bringing the window forward (`bringToFront`: restore, show, brief always-on-top, focus, moveTop, release; for Opus's quota running out it then opens the model switch menu, M5), and the audible sound (built-in and custom) are manual checks in default mode with the user present. A verify run never does them.
- A click on a toast that has already moved into the Windows Action Center may never reach an unpackaged app, because Windows requires a Start Menu shortcut with a COM activator; that is deferred to M6 packaging.
- Verify runs count the office as focused while no window of the app has the OS focus (優化第 3 點), so another program in front never eats a key. A walk that makes no progress fails with the window focus: `app: false` means another window of the app holds it, `app: true` that the office ignored the key. Either is a finding, not the desktop.
