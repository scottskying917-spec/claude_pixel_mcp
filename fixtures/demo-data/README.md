# Demo data

Fake data for tests, verify runs and screenshots. Every name, path, ID and number here is made up.
Point the app at a temp copy of this folder with `PIXEL_OFFICE_DATA_DIR`, never at the folder itself,
because `scripts/emit.ts` writes to the data dir.

| File | Stands in for | Says |
|---|---|---|
| `statusline-state.json` | `~/.claude/statusline-state.json` | Opus 5h window 40% used |
| `agy-usage.json` | `agy usage --json` | Neon/Hydrogen group 8% left in its 5h window (yellow) |
| `STATE.md` | a project's `.ai/STATE.md` | Grok exhausted |
| `events.jsonl` | the office's event log | a short session: a Neon call, a subagent, a notification |
| `cabinet/` | `~/.claude/` | a `CLAUDE.md` and two skills |
