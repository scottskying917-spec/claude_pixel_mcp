# Subagents

Every subagent is its own creature (M4 D6), drawn as the owl of the model it really runs (`look`: Melo for Sonnet, Lumi for Haiku, Vela for Fable, Koru for Opus; Melo until the model is known). It appears on a door tile at the bottom wall and walks to the first free guest seat, left to right: `{2,7}`, `{14,7}`, `{17,7}`. With the three taken it waits on a waiting tile (`{3,8}` first), with no desk and no monitor, and moves up when a guest seat frees. When it finishes (`SubagentStop`) it gets up, freeing its seat at once, walks to the player, says 「做完了！」, and leaves by a door. One that ends by timeout, with no find-me call, walks straight out. Melo at desk 5 is Sonnet itself and never stands in for a subagent. With every guest seat and waiting tile taken, the rest are not drawn: 「+N」 shows at the doors, and a click on a door (the player walks beside it first) or Enter beside one opens the subagent list, every live subagent with its name, model, type, task, project and time running; ↑↓ scroll, Esc closes.

## Sub-features

- `subagent-enter`: a subagent start adds `subagent:<agentId>` to the dump. It is first seen on a door tile, `visit` `returning`, then sits on its guest seat.
- `subagent-seats`: three on the guest seats left to right, the fourth on the first waiting tile with `monitorColor` null. `offstageSubagents` stays 0 until every guest seat and waiting tile is taken.
- `subagent-monitor`: each guest desk glows by its subagent's own tool, once the subagent sits there. It stays dark while the subagent walks in or moves up to it (M4 D2).
- `subagent-done`: a stop frees the seat at once (`seat` null), walks the subagent to the player to say 「做完了！」 (Tier 2: no toast, banner or sound), then out by a door, after which it is gone from the dump and the screen.
- `subagent-move-up`: the first waiting subagent moves up to the freed guest seat.
- `subagent-timeout`: a subagent whose work times out leaves by a door without visiting the player.
- `subagent-melo`: Melo, `model:sonnet`, stays on `{17,4}` with `subagent` null the whole time.
- `subagent-look`: each subagent's `look` follows `subagent.actualModel` (`claude-fable-5-2` is `fable`).
- `subagent-overflow`: past the eight spots, `offstageSubagents` counts the rest and `#subagent-overflow` reads `+N`, centred over the doors on their top edge. A door is a clickable object only then. The list (`subagentList` `{ count, selectedIndex }`) shows eight rows at a time, the drawn ones first. While it (or any window) is open, `+N` and the desk labels hide, and they come back when it closes.

## How to get to it (user POV)

- Have Claude Code start subagents (the Agent tool) with the hook installed. Each walks in at the door; when one finishes it comes to tell you, then leaves.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds, with the player on spawn `{x:9,y:11}`. The doors are `{9,13}` and `{10,13}`.

- **Whole feature.** Run `D app --journey subagents`. It prints a `PASS` line per check and `RESULT PASS` in about 75 s. The journey samples every creature page-side every 50 ms (a trace), because the door step lasts only one step. It takes these steps:
  1. A `SubagentStart` for `agent-sub-1`. It checks the trace: absent first, then `returning` on a door tile, then seated on `{2,7}`. While it still walks, the desk below `{2,7}` is dark: `monitorColor` null in the dump, and no lit colour on screen. See `NN-walking-in.png`.
  2. Starts for `agent-sub-2` to `-4`, then a tool call from each, carrying its `agent_id`: Bash, Edit, Read and Grep. It waits for each to sit and checks the dump order (the five fixed creatures, then the four subagents), the seats `{2,7}`, `{14,7}`, `{17,7}` and the waiting tile `{3,8}` with no monitor, `offstageSubagents` 0, and Melo. The three guest desks glow orange, blue and cyan, read off the screen. It waits 150 ms for the last step's tween, then shoots. See `NN-three-seated-one-waiting.png`.
  3. A `SubagentStop` for `agent-sub-2`. Its `seat` turns null and `agent-sub-4`'s turns `{14,7}` at once. While `agent-sub-4` walks up, the desk below `{14,7}` is dark, in the dump and on screen. It walks to the player and says 「做完了！」, in the dump and in `#speech-layer`; `tier2` grows by one and nothing else does. See `NN-reporting.png`.
  4. On the animation frame it steps onto a door tile, the journey shoots (see `NN-leaving-at-the-door.png`). It checks that the creature is then gone from the dump (`creatureIn(...) === undefined`, polled with `until`, since `wait-state:` cannot express absence), that the door tile is bare floor on screen, and that it never sat again after its talk. `agent-sub-4` sits on `{14,7}`, its desk cyan for its Grep.
  5. A `SubagentStart` for `agent-sub-timeout`, backdated (`emit.ts hook --ts`) so that Sonnet's work timeout ends about 6 s later. It sits on `{3,8}`, then its seat turns null, and it walks out with no `going`, `talking` or `queued` on the way. `tier2` does not grow.
  6. Over the whole trace, Melo sat on `{17,4}` facing down and no creature stood on the player.
  7. Seven more subagents join the three still running, each launched (`PostToolUse(Agent)` with `resolvedModel`) on Fable, Haiku, Opus, Sonnet, Fable, Haiku and Sonnet. `offstageSubagents` reaches 2 and the eight spots fill; each drawn newcomer wears its model's look, the three older ones `sonnet`. `#subagent-overflow` reads `+2` (`NN-overflow-plus-two.png`).
  8. A click on the door `{9,13}` walks the player beside it and opens the list: `subagentList.count` 10 (`NN-subagent-list.png`). Ten ArrowDowns reach the last row, and the two never drawn are in view (`NN-subagent-list-scrolled.png`). Esc closes it. The guards saw no real toast and only volume-0 sounds.
- **By hand.** Run `D app --do "emit-hook:subagent-start wait-state:creature:subagent:agent-verify-1.visit=seated shot:seated emit-hook:subagent-stop wait-state:creature:subagent:agent-verify-1.visit=talking shot:talking"`.
- **Proof.** Use `result.json` (the paths from the trace, as `visit@x,y:facing`), `steps.jsonl`, and the four PNGs.

## Gotchas

- Select a subagent with `creature:subagent:<agentId>.`; `creature:sonnet.` is always Melo.
- The dump says `seated` as the last step starts. Wait about 150 ms before a screenshot of a creature that just sat.
- A subagent walking in past the player opens its card for as long as it stands next to the player, like any busy creature.
- A guest desk lights only once its subagent sits there (`visit` `seated` on its seat). Until then the dump shows `monitorColor` null, though `seat` already names the desk.
- The snapshot arriving before or after the find-me push are covered by the unit tests in `src/shared/world.test.ts`. A subagent already running when the window opens sits at once, without walking in; `e2e/m4-subagents.spec.ts` covers that. This journey does neither.
