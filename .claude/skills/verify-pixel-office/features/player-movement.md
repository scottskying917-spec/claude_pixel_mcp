# Player movement

The user walks the human player around the office with the arrow keys. Walls, desks and seated creatures block the way, a held key keeps walking with a walk animation, and keys only count while the office window has focus.

## Sub-features

- `move-tap` makes one tap walk one tile, animate, and stand.
- `move-wall` stops the player at the outer wall, facing it.
- `move-desk` makes desks solid.
- `move-creature` makes a seated creature block its seat tile, which is walkable when empty.
- `move-hold` makes a held key chain steps through the whole walk cycle and stop on release.
- `move-shortcut` ignores Ctrl+arrow and Alt+arrow, which belong to the OS.
- `move-focus-guard` ignores arrow keys while another window has focus, and walks again once the office has it back.

## How to get to it (user POV)

- Click the Pixel Office window and press or hold the arrow keys.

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

## Gotchas

- A single step only reaches walk frames 1 and 0. Frame 2 appears only when steps chain under a held key, which is what `move-hold` asserts.
- `press` waits up to 300 ms for a step to start. A blocked key shows `movingSamples: 0`, not a timeout.
- `focus:other` opens a real second window titled `verify-other`. Playwright's keyboard still reaches the office page while it is unfocused, which is exactly the case the guard handles. Native focus is read from the main process, because `document.hasFocus()` stays true under Playwright.
- The window is a fixed 960x672 (`instance.json` shows the content size). A screenshot is taken from the page, not the desktop, so other windows never cover it.
