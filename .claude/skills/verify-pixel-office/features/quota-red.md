# Quota colors

Each creature wears its model's quota. Under 10% left it turns yellow, at 0% it turns red and shows a reset countdown over its head, and stale or missing data turns it gray. Neon and Hydrogen share one agy group, so they always change together. The office reads the data files live, so a change shows without a restart.

## Sub-features

- `quota-yellow`: Neon at 5% turns Neon and Hydrogen yellow, with the desk bar short and yellow.
- `quota-red`: at 0% both turn red and `exhausted`, with one countdown near an hour that runs down every second.
- `quota-recover`: at 50% both are normal again, and the countdown is gone.
- `quota-1970`: a bucket whose reset is 1970 is agy's "never used", so it is no data. A 0% 5h bucket with that reset is skipped, and the weekly window shows.
- `quota-opus-source`: Opus reads only the Claude statusline. An exhausted Claude group in `agy-usage.json` leaves it as the statusline says.
- `quota-stale`: a statusline older than 10 minutes turns Opus gray, with no percentage and no countdown.

## How to get to it (user POV)

- Use Gemini through `agy` until its 5h window runs low. The office shows Prizu (Neon) and Piko (Hydrogen) yellow, then red with the countdown.
- Leave Claude Code idle for more than 10 minutes. Its statusline goes stale, and Koru (Opus) turns gray.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds. Every quota there is gray at start except Grok's, so each step writes fresh data first with `emit:`.

- **Whole feature.** Run `D app --journey quota-red`. It prints a `PASS` line for each emit, each wait-state and each sub-feature, then `RESULT PASS`.
- **Yellow.** Run `D app --do 'emit:"quota --model neon --remaining 5" wait-state:creature:neon.quotaColor=yellow wait-state:creature:hydrogen.quotaColor=yellow state shot:yellow'`. Both creatures show `quotaColor` `yellow` and `remainingPct` 5. See `NN-yellow.png`.
- **Red and the countdown.** In the journey, `quota --model neon --remaining 0` turns both `red` and `exhausted` with the same `countdownSec` above 3500. `NN-countdown-1.state.json` and `NN-countdown-2.state.json`, read 2 s apart, show it falling. `NN-red.png` shows `00:59:5x` in red over both heads.
- **Recover.** `--remaining 50` brings both back to `normal`, with `countdownSec` null.
- **1970.** `quota --model neon --remaining 0 --resets-at 1970-01-01T00:00:00Z` leaves both `normal` at `remainingPct` 60, which is the fixture's weekly bucket. Had the 0% bucket counted, both would be red.
- **Opus's source.** After `quota --model opus --used 10`, Opus is `normal` at 45%, because the fixture's 7d window (55% used) is tighter than the 5h 10%. The journey then rewrites `agy-usage.json` with the Claude group at 0% and the Gemini 5h bucket at 25%. Neon moves to 25%, which proves the office read the file, and Opus stays at 45%.
- **Stale.** `quota --model opus --used 10 --stale` writes an hour-old statusline, and Opus turns `gray` with `remainingPct` null.
- **Proof.** Use `result.json`, `steps.jsonl` (each emit's output and each wait-state's value and time), the two countdown state files, and the six PNGs.

## Gotchas

- `emit:` takes its args in quotes inside the `--do` text. Use single quotes around the whole `--do` value in Git Bash and PowerShell 7.
- Grok has no usage percentage. It is red only through a `grok` line in `STATE.md`'s 額度 block (`emit:"quota --model grok --remaining 0"`), and the journey does not cover it.
- Yellow does not tint the sprite. Only the desk bar changes, while red and gray tint the creature. Compare against `NN-yellow.png`, not against a tinted sprite.
- The Claude-group rewrite is the journey's only direct file write. It goes through a temp file and a rename, like emit, so the watcher never reads half a file.
- The countdown counts down to the reset that emit wrote, one hour ahead by default. The real agy reset can be days away, and then the countdown reads in minutes (`2880m`).
