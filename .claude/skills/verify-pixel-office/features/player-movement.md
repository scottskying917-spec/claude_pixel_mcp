# Player movement

The user walks the human player around the office with the arrow keys, or with a left click (12/9 第 6 點). Walls, desks and seated creatures block the way, a held key keeps walking with a walk animation, and keys and clicks only count while the office window has focus. A click walks the player to the clicked tile by the shortest way, a tile at a time with the same walk, and then uses what it clicked: the terminal opens the model switch menu, the file icon the AI 找我 log, the cabinet the file cabinet, the workflow board the board, and the update box starts the update; a creature (or its desk) only gets faced, which shows its card, 「閒置中」 for an idle one.

## Sub-features

- `move-tap` makes one tap walk one tile, animate, and stand.
- `move-wall` stops the player at the outer wall, facing it.
- `move-desk` makes desks solid.
- `move-creature` makes a seated creature block its seat tile, which is walkable when empty.
- `move-hold` makes a held key chain steps through the whole walk cycle and stop on release.
- `move-shortcut` ignores Ctrl+arrow and Alt+arrow, which belong to the OS.
- `move-focus-guard` ignores arrow keys while another window has focus, and walks again once the office has it back.
- `click-floor` walks to a clicked floor tile a tile at a time, through the whole walk cycle, and stands there keeping its facing. A wall, the pantry counter, a desk with nobody behind it and the tile the player stands on do nothing, and so does a tile nobody can reach. Mid-step the tile being left counts as floor: a click there walks back, and one on the tile being stepped onto stops there.
- `click-object` walks to the nearest tile where Enter would work (the first in map order between equally near ones), faces the object, and opens it. The terminal, the file icon, the cabinet and the board are on every map; the update box only while a version waits.
- `click-creature` walks next to the creature or across its desk, faces it, and its card shows: busy ones their work, an idle one 「閒置中」. A creature that moves on the way is followed: the path is planned again on every tile.
- `click-cancel` ends the click walk on an arrow key (the arrows walk on their own from the next tile), a second click changes the goal, a click without focus only brings the window to the front, and a click with a window open outside its box closes it and walks nowhere (12/10 第 8 點; a click inside, or on a busy window, does nothing).

## How to get to it (user POV)

- Click the Pixel Office window and press or hold the arrow keys, or left-click a tile, a creature or an object.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds, with the player on spawn `{x:9,y:11}`.

- **Whole feature.** Run `D app --journey player-move`. It prints one `PASS` line per sub-feature and `RESULT PASS`, and exits 0. `result.json` holds every check.
- **Tap.** Run `D app --do "press:ArrowUp state"`. In `steps.jsonl` the step goes from tile `{x:9,y:11}` to `{x:9,y:10}`, facing `up`, with `walking.frames` `[0,1]` and an end `frame` of 0.
- **Wall.** In the journey, repeated `ArrowLeft` taps end on `x:1`, where the tile to the left is a wall. The last tap has `walking.movingSamples` 0 and `facing` `left`. See `NN-wall.png`.
- **Desk.** In the journey, standing on `{x:5,y:6}` and pressing `ArrowUp` stays on `{x:5,y:6}`, because opus's desk is at `{5,5}`. See `NN-desk.png`.
- **Creature.** In the journey, standing on `{x:9,y:4}` and pressing `ArrowLeft` stays put, because neon sits on `{8,4}`. See `NN-creature.png`.
- **Hold.** Run `D app --do "hold:ArrowUp:1000 shot:held"`. Hold up, not down: from the spawn `{x:9,y:11}` only two tiles lie below (the floor, then the door), but ten lie above. The step moves at least 3 tiles, `walking.frames` includes 1 and 2, and the player ends standing with frame 0.
- **Focus guard.** Run `D app --do "focus:other press:ArrowUp press:ArrowLeft focus:office press:ArrowUp state"`. The two presses under `focus:other` leave the tile unchanged, and the last press walks one tile up.
- **Proof.** Use the `before` and `after` state JSON, the six PNGs, `steps.jsonl` and `result.json` in the run's evidence dir.
- **Click walking.** Run `D app --journey click-walk`. It clicks the floor at `{3,10}`, the terminal (then a click inside the menu keeps it, and one on the floor at `{6,3}` closes it without a walk), the board, the file icon, idle Hydrogen and busy Grok's desk, then presses an arrow mid-walk, and prints one `PASS` line per check. Each `click:` step in `steps.jsonl` holds the player before and after and the walk samples of the whole walk. See `NN-floor.png`, `NN-terminal-menu.png`, `NN-board.png`, `NN-idle-card.png`, `NN-busy-card.png` and `NN-arrow-took-over.png`.
- **One click by hand.** Run `D app --do "click:12,12 state"`. The player walks from `{x:9,y:11}` to `{12,11}` (above and left of the terminal are both 3 steps away; the tile above comes first in map order), faces `down`, and `modelMenu.open` is true. `player.route` was `{ kind: "terminal", to: {x:12,y:11} }` on the way and is null in the state.

## Gotchas

- A single step only reaches walk frames 1 and 0. Frame 2 appears only when steps chain under a held key, which is what `move-hold` asserts.
- `press` waits up to 300 ms for a step to start. A blocked key shows `movingSamples: 0`, not a timeout.
- `focus:other` opens a real second window titled `verify-other`. Playwright's keyboard still reaches the office page while it is unfocused, which is exactly the case the guard handles. Native focus is read from the main process, because `document.hasFocus()` stays true under Playwright.
- The window is a fixed 960x672 (`instance.json` shows the content size). A screenshot is taken from the page, not the desktop, so other windows never cover it.
- `click:<x>,<y>` clicks the middle of map tile `{x,y}` at the 3x zoom, then samples until the player stands, for up to 10 s. A click that starts no walk shows `movingSamples: 0`. Wait for an object's window with `wait-state:` (the menu answers asynchronously), not a fixed `wait:`.
- Every action, `wait-state:` included, ends by waiting up to 3 s for the player to stand. To act in the middle of a long click walk (the journey's arrow), a journey waits for `moving` in the page itself.
- The nearest stand tile depends on where the player is, so a journey that clicks one thing after another asserts "next to it, facing it", not a fixed tile.
