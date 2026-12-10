# Idle creatures

A creature with nothing to do idles (M4 D5). After the threshold it either dozes on its seat with a `zzz` over its head, or walks to a free pantry tile and stands facing the counter. New work, or an exhausted quota, wakes a dozer at once and walks a pantry creature back to its seat. An 「AI 找我」 call walks it straight from where it stands to the player, then back to its own seat. Only a creature on its own seat, dozing included, blocks the player. Subagents never idle.

## Sub-features

- `idle-threshold`: `idleThresholdMs` in the dump. Normal mode idles after 20 s. Isolated mode never idles (`null`) unless `PIXEL_OFFICE_IDLE_MS` is set, and `PIXEL_OFFICE_IDLE_SEED` then fixes the doze-or-pantry rolls.
- `idle-doze`: `idle` `dozing`, `visit` `seated` on its own seat, facing down, with a `zzz` over the head on screen.
- `idle-pantry`: `idle` `at_pantry` on a pantry tile, one creature per tile, the row by the counter first, facing up. Its empty seat shows no `zzz`.
- `idle-blocking`: a dozer's seat blocks the player; an empty seat does not.
- `idle-wake`: new work wakes a dozer on the spot and walks a pantry creature back (`idle` `returning`). While the player stands on its seat it waits, then sits once the player steps off.
- `idle-call`: an 「AI 找我」 call walks a pantry creature from its pantry tile to the player, never by way of its seat, and afterwards back to its own seat.
- `idle-off`: a run without `--idle-ms` never idles, so the other journeys see every creature stay seated.

## How to get to it (user POV)

- Leave the office open while Claude has nothing to do for 20 s. Some creatures doze, others go for tea.
- Start some work: they wake or walk back.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds, and the run passes `--idle-ms 1500 --idle-seed 6`. The driver puts `PIXEL_OFFICE_IDLE_MS=1500` and `PIXEL_OFFICE_IDLE_SEED=6` in this app's env only; no other run gets them.
- Seed 6 rolls once per creature in seat order (Opus, Neon, Hydrogen, Grok, Sonnet): the pantry, doze, the pantry, doze, the pantry. All five start idle and cross the threshold in the same frame.

- **Whole feature.** Run `D app --journey idle --idle-ms 1500 --idle-seed 6`. It prints a `PASS` line per check and `RESULT PASS` in about 45 s. Without those two options it stops at once with the command to use. The journey takes these steps:
  1. The driver's own first check: `--idle-ms 1500: idleThresholdMs is 1500`.
  2. It waits for each creature's `idle`: Opus, Hydrogen and Sonnet `at_pantry`, Neon and Grok `dozing`. It checks the three pantry creatures stand on `{1,2}`, `{2,2}` and `{3,2}` facing up, with no `zzz` over their empty seats, and that a `zzz` is on screen over Neon and Grok, seated and facing down. See `NN-dozing-zzz.png`, `NN-pantry-facing-counter.png` and `NN-office-idle.png`.
  3. The player walks up to `{9,4}`. ArrowLeft does not move it: dozing Neon's seat `{8,4}` blocks. Two taps right walk it onto Hydrogen's empty seat `{11,4}`.
  4. Activity lines give Neon and Hydrogen work. Neon wakes on its seat and the `zzz` goes. Hydrogen turns `returning` but stays in the pantry for 1.5 s, because the player stands on its seat; Grok still dozes, Opus and Sonnet stay in the pantry.
  5. The player steps right. Hydrogen walks back (see `NN-walking-back.png`), sits facing down, and ArrowLeft no longer moves the player onto it.
  6. The player walks back to the spawn `{9,11}`. `emit:"notify --model opus --summary 來找你"` calls Opus, standing in the pantry. Opus walks to the player (see `NN-pantry-to-player.png`), says 「找你！」 next to it (see `NN-opus-talking.png`), and walks back to `{5,4}` and sits facing down.
  7. From a trace sampled page-side every 50 ms, it checks that Opus's first step left from its pantry tile and never passed its seat on the way, and that no creature ever stood on the player. The toast and sound guards saw no real toast and only volume-0 sounds.
- **The other journeys.** Every window run checks `idleThresholdMs` before anything else. Without `--idle-ms` the line reads `no --idle-ms: idleThresholdMs is null, so no creature leaves its seat to idle`.
- **By hand.** Run `D app --idle-ms 1500 --idle-seed 6 --do "wait-state:creature:neon.idle=dozing shot:dozing state"`.
- **Proof.** Use `result.json`, `steps.jsonl`, and the six PNGs.

## Gotchas

- `--idle-seed` without `--idle-ms` is a usage error: without a threshold the office never idles, so the seed would do nothing. A threshold must be a whole number of ms, at least 1.
- A creature that sits after a visit idles again 1.5 s later, so the journey polls for the moment it sits rather than waiting for the end state.
- The `zzz` is read off the screen at three pixels of the big z and its plate (`zzzOver` in `scripts/journeys/office-life.ts`, after `ZZZ` in `visuals.ts`).
- The 20 s threshold of normal mode, the idle clock restarting after a visit, and an exhausted quota bringing a creature back are covered by the unit tests in `src/shared/idle.test.ts` and by `e2e/m4-idle.spec.ts`, not by this journey.
- Verify runs count the office as focused while no window of the app has the OS focus (優化第 3 點), so another program in front never eats a key. A walk that makes no progress fails with the window focus: `app: false` means another window of the app holds it, `app: true` that the office ignored the key. Either is a finding, not the desktop.
