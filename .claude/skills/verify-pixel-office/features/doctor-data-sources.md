# Doctor and data sources

`--doctor` prints which data sources the office reads, where each lives, and whether it parses, then exits. In isolated mode every source sits inside `PIXEL_OFFICE_DATA_DIR`. A missing data dir is fatal, a corrupt file is a warning, and data written by `scripts/emit.ts` shows up in the report.

## Sub-features

- `doctor-isolated` reports `mode: isolated`, five `[ok]` sources with paths inside the data dir, `[ok] cli-format`, and `all sources ok`, with exit 0.
- `doctor-cli-format` (12/11): the last block, `cli-format`, lists what the hook and the status line could not read of a CLI's input in the last 7 days, from `drift.jsonl` and `drift.old.jsonl` in the data dir. Each line names the CLI, the event, the missing field and the payload's field names, never what a field holds; any line makes the block `[warn]` and counts as one warning. The same finding is written once an hour, so `noted 3 times` means three hours it was met in. A CLI update that renames a field shows up here.
- `doctor-missing-dir` exits 2 with `PIXEL_OFFICE_DATA_DIR does not exist: <path>` and prints nothing on stdout.
- `doctor-corrupt` reports a corrupt JSON file as `[warn]` with `not JSON` in its summary, ends with `1 warning(s)`, and still exits 0.
- `doctor-sees-emit` reflects quota and events injected with `emit.ts`.

## How to get to it (user POV)

- Run `electron . --doctor`, optionally with `--out <file>` or `--project <folder>`.

## Driving it with drive.ts

Preconditions:

- The baseline from the README holds.

- **Healthy.** Run `D cli --name doctor --expect-code 0 -- --doctor`. stdout starts with `Pixel Office 0.2.0 doctor` and `mode: isolated`, shows five `[ok]` source blocks and `[ok] cli-format`, whose `path:` lines start with the temp data dir (shown with `~`), and ends with `all sources ok`.
- **A payload the hook cannot read.** Run `D cli --name doctor-drift --set "drift.jsonl={\"v\":1,\"ts\":\"<now, ISO>\",\"source\":\"claude\",\"kind\":\"missing-field\",\"event\":\"Stop\",\"field\":\"session_id\",\"keys\":[\"cwd\"],\"version\":null}" --expect-code 0 -- --doctor` (from PowerShell or Git Bash). It shows `[warn] cli-format`, the line `Claude Code hook: Stop without session_id (noted once, …; fields: cwd)`, and `1 warning(s)`. `ts` must be written as the hook writes it (`2026-12-11T06:00:00.000Z`, milliseconds and `Z` included): any other form is skipped, and one more than 7 days old is left out.
- **Missing data dir.** Run `D cli --name doctor-missing --missing-data-dir --expect-code 2 -- --doctor`. It shows exit code 2, empty stdout, and stderr `pixel-office: PIXEL_OFFICE_DATA_DIR does not exist: ~\...\missing`.
- **Corrupt file.** Run `D cli --name doctor-corrupt --set "agy-usage.json={broken" --expect-code 0 -- --doctor`. The value has no inner quotes, so the command works as written in PowerShell, cmd and Git Bash. It shows `[warn] agyUsage` with a `not JSON` summary and `1 warning(s)`.
- **Injected data.** Run `D cli --name emit --emit "quota --model neon --remaining 0" --emit "notify --model opus --summary done" --expect-code 0 -- --doctor`. The agyUsage summary reads `Neon/Hydrogen 0% remaining`, and the events summary reads `6 lines, 0 unparsable` with a last event of `Notification`.
- **Proof.** Use `cli.json` from each run. `run.json` lists the setup steps that ran before the doctor.

## Gotchas

- The doctor never opens a window and takes no lock, so it is safe next to a running office.
- Paths under the home dir print as `~`. Assert on the `~` form.
- `--emit` splits its value like a shell, so quote a value with spaces inside it: `--emit "notify --model opus --summary 'all done'"`. For other setups, run `node scripts/emit.ts` yourself with `PIXEL_OFFICE_DATA_DIR` set.
- Default mode (no data dir) reads the real `~/.claude`. Never run the doctor that way, except with a fake HOME, USERPROFILE and APPDATA as `e2e/m1-u3.spec.ts` does.
