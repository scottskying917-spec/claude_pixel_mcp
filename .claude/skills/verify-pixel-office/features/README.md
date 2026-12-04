# Pixel Office verification map

This directory is the maintained source for verifying what a Pixel Office user can see and do. Read this index before you drive the app, then use the matching feature file as the recipe. `D` below stands for `node .claude/skills/verify-pixel-office/scripts/drive.ts`, run from the repo root.

## Baseline preconditions

- `npm run build` has run since the last change under `src/`. The driver refuses a stale build.
- Every run gets a fresh temp copy of `fixtures/demo-data` as `PIXEL_OFFICE_DATA_DIR`, plus a fake terminal. The driver sets both. Never drive default mode or the user's own window.
- The demo data holds Opus at 40% of its 5h window, Neon/Hydrogen at 8% left, Grok exhausted in `STATE.md`, 5 events, and a cabinet with `CLAUDE.md` and two skills.
- The office opens with the player on `{x:9,y:11}` facing down, and the creatures at opus `{5,4}`, neon `{8,4}`, hydrogen `{11,4}`, grok `{14,4}`, sonnet `{17,4}`, each with a desk one tile below.

## Driving conventions

- Window features go through `D app`, and one-shot CLI modes through `D cli`.
- Keys go through the real keyboard. Never write to the world state.
- Treat every command as literal, including the quotes around folder names.

## Proof and skip reporting

- A window proof pairs each key with the player before and after (`steps.jsonl`), and adds screenshots and the state JSON.
- A CLI proof is the args, exit code, stdout and stderr (`cli.json`), or the `--out` file.
- A launcher proof includes the side effects `terminal.json` and `launcher.json`, not only the window.
- Report the evidence dir and the feature ID with every result.
- Report an unreachable path with the attempted command and the unmet precondition. Do not report a skipped entry point as verified through another one.

## Features

- [Player movement](./player-movement.md): arrow-key walking, collision with walls, desks and creatures, the held-key walk cycle, and the focus guard. Journey `player-move`.
- [Launcher](./launcher.md): `--launch --project` opens the terminal in the project, then the office, and refuses a missing folder.
- [Doctor and data sources](./doctor-data-sources.md): `--doctor` in isolated mode, a missing data dir, a corrupt file, and data injected with `emit.ts`.
- [Dump state](./dump-state.md): `--dump-state` prints the office from a hidden window and exits.

## Planned (not built)

These come from `docs/verification-plan.md` and land in M2. They get no journey files until the app has them.

- `inspect-card`: walk up to a creature to see its task, run time, last result, quota and recent log.
- `quota-red`: a creature turns yellow under 10% quota and red with a reset countdown at 0%.
- `live-activity`: creatures react to real Claude Code activity (working, subagents walking in, a waiting `!`).
