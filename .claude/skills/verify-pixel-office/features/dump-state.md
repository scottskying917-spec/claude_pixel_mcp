# Dump state

`--dump-state` boots the office in a hidden window, prints its state as one JSON line (or writes it to `--out <file>`), and exits 0. It is the scripted way to read the office without showing a window.

## Sub-features

- `dump-office` holds the player and all five creatures, as `window.__pixelOffice.state()` shows them.
- `dump-meta` holds `mode` and `dataDir`, with the home dir shown as `~`.
- `dump-out` writes the same JSON to a file.

## How to get to it (user POV)

- Run `electron . --dump-state`, or `electron . --dump-state --out <file>`.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds.

- **Dump to a file.** Run `D cli --name dump-state --expect-code 0 -- --dump-state --out "{evidence}/dump.json"`. It shows exit code 0. `dump.json` has `mode` `isolated`, a `dataDir` under `~\...\pixel-office-verify-*\data`, the player `{ tile: {x:9,y:11}, facing: "down", moving: false, frame: 0 }`, and five creatures at the seats listed in the README.
- **Proof.** Use `dump.json` and `cli.json` in the evidence dir.

## Gotchas

- Prefer `--out`. Electron's stdout in a real PowerShell console was never measured. Through the driver, stdout is a pipe and works.
- No window is shown, so there is no screenshot. Use `D app --do "state shot"` for a visual.
- The office must publish its state within 20 s, or the command exits 1 with `did not publish its state`.
