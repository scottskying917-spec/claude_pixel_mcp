# Live activity

The creatures act out what Claude Code is doing. The hook script appends one line per hook event to `events.jsonl`, and the running office tails that file. Each state has one cue: a bounce with a sparkle badge while working, a handoff badge while delegating, a check badge while verifying, a `!` bubble while waiting on the user, and a red countdown when the quota is out. Busy work with no newer event ends on its own after a per-creature timeout.

## Sub-features

- `activity-states`: Opus shows each of the six states, and each draws the cue `STATE_CUE` gives it (`idle` none, `working` bounce, `delegating` handoff, `verifying` check, `waiting_user` bubble, `exhausted` countdown). An exhausted quota wins over the activity and hides the bubble.
- `activity-permission`: a `PermissionRequest` hook payload puts the `!` bubble over Opus.
- `activity-delegates`: an `agy -p` Bash command makes Neon work, and a `grok -p` command makes Grok work, while Opus is delegating. Each works on its call's plain description, never the command. Hydrogen stays idle, because the command names a Neon model.
- `activity-subagent`: a subagent start brings in its own creature (M4 D6), which walks in at the door to a guest seat, working, while Melo stays Sonnet itself. The `PostToolUse(Agent)` that follows names the model it really runs, and its stop sends the creature to the player and then out of the door.
- `activity-timeout`: busy work with no newer event goes idle when the creature's work timeout passes (Grok: 300 s).
- `activity-agy-hook`: agy's own hook. An agy the user started puts Neon to work on agy's own steps (思考中, then the summary agy wrote for its command) and its Stop ends the work; an agy that Claude's `agy -p` started only changes the step on Neon's card. An agy the office's model switch started carries `PIXEL_OFFICE_AGY_ROLE=controller` into its hook, and its events land on Koru whatever the office's controller is now; agy never sends SessionEnd, so a wait such an agy left on Koru holds against nothing (the next agy conversation or Claude's work takes the seat) and switching back to Claude Code clears it, and a second marked conversation that starts within a minute while Koru works for the first is the controller's own `agy -p` and goes to Neon (`e2e/m10-agy-hook.spec.ts` covers that case and the Claude-started one; `emit.ts hook --as-controller` writes such a line).

## How to get to it (user POV)

- Install the hook with the installed office's one-click setup (or the snippet from `npm run hook-snippet` in Claude Code's settings by hand), then work in Claude Code. Koru (Opus) bounces while tools run, Prizu (Neon) and Zixi (Grok) work when Claude calls `agy -p` or `grok -p`, and an owl walks in for each subagent, wearing the model it runs. A Claude `agy -p --model gemini-4-carbon-…` works at Prizu's desk in Cinda's look (`look` `carbon`).

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds. Everyone is idle at start: the fixture's events are a day old, so their replay ends in timeouts.

- **Whole feature.** Run `D app --journey live-activity`. It prints a `PASS` line per state and per sub-feature, then `RESULT PASS`.
- **The six states.** The journey writes `emit:"activity --model opus --state <state> --task ..."` for `working`, `delegating`, `verifying` and `waiting_user`, then `quota --model opus --used 100` for `exhausted`, and waits for each with `wait-state:creature:opus.state=<state>`. Each check asserts the dump state, its `STATE_CUE` entry, and the cue's trace in the dump: `bubble` is `!` only for the bubble, and `countdownSec` is set only for the countdown. See `NN-opus-<state>.png`.
- **Permission bubble.** Run `D app --do "emit-hook:permission-bash wait-state:creature:opus.bubble=! shot:bubble"`. The payload goes through `emit.ts hook`, which converts and redacts it the way the real hook does. Opus ends `waiting_user` with `bubble` `!`.
- **Delegates.** `emit-hook:agy-neon` and `emit-hook:grok-search` are raw `PreToolUse(Bash)` payloads. Neon and Grok go `working`, their `task` is the payload's description (`Neon：審查這次的 diff`, `Grok：查 Phaser 4 的社群反應`), no creature in the state holds `agy -p`, `grok -p` or `$ `, and Opus is `delegating`. See `NN-neon-grok-working.png`.
- **Subagent.** `emit-hook:subagent-start`, then `emit-hook:subagent-launched` (with `resolvedModel` `claude-sonnet-5`), give the creature `subagent:agent-verify-1` the `subagent` `{ agentId: "agent-verify-1", agentType: "Explore", actualModel: "claude-sonnet-5" }`; it walks in from a door and sits on a guest seat (`wait-state:creature:subagent:agent-verify-1.visit=seated`). Melo (`creature:sonnet`) keeps `instanceId` `model:sonnet` and `subagent` null. Then `emit-hook:subagent-stop` turns it `idle`, and it leaves the dump once it has walked out of the door. See `NN-subagent-working.png`.
- **Timeout.** The journey writes a Grok `working` line backdated so that Grok's 300 s timeout ends 15 s later. `wait-state:creature:grok.state=idle` holds after about 15 s, and `steps.jsonl` records the time it waited. No event ends the work, so the timeout did.
- **agy's own hook.** Run `D app --do "emit-hook:agy-own-think wait-state:creature:neon.task=思考中 emit-hook:agy-own-run wait-state:creature:neon.state=verifying wait-state:creature:neon.task=執行單元測試 wait-state:creature:neon.monitorColor=green wait-state:creature:opus.state=idle shot:agy-neon emit-hook:agy-own-stop wait-state:creature:neon.state=idle"`. Neon's `task` is `執行單元測試`, the payload's `toolSummary`, never its command line, and Koru stays idle. See `NN-agy-neon.png`.
- **Proof.** Use `result.json`, `steps.jsonl` (each emit's output and each wait-state's value and time), and the PNGs.

## Gotchas

- `bounce`, `handoff` and `check` are drawn on the canvas and are not in the dump. The state, plus `STATE_CUE`, plus the screenshot are the proof. The bubble and the countdown also show in the dump.
- `emit-hook:<name>` takes only the payloads named in `scripts/actions.ts` (`HOOK_PAYLOADS`), built from the measured shapes in `fixtures/hook-payloads.ts`. Add a named payload there for a new case.
- A `PermissionRequest` does not raise the bubble again over an Opus that is already `waiting_user`. Bring Opus to another state first, as the journey does.
- These runs prove the path from a hook payload to the window. They do not prove that Claude Code runs the hook, which needs the snippet installed in real settings. That is the manual end-to-end check, outside verify runs.
- The other timeouts (Opus 120 s, or 300 s in a foreground Bash command; Neon, Hydrogen and Sonnet 600 s; waiting on the user 30 min) follow the same rule. The unit tests in `src/shared/state-machine.test.ts` cover them.
