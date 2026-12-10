# Demo data

Fake data for tests, verify runs and screenshots. Every name, path, ID and number here is made up.
Point the app at a temp copy of this folder with `PIXEL_OFFICE_DATA_DIR`, never at the folder itself,
because `scripts/emit.ts` writes to the data dir.

| File | Stands in for | Says |
|---|---|---|
| `statusline-state.json` | `~/.claude/statusline-state.json` | Opus 5h window 40% used |
| `agy-usage.json` | `agy usage --json` | Neon/Hydrogen group 8% left in its 5h window (yellow); the Claude group never used (1970 resets) |
| `agy-models.txt` | `agy models` | Gemini models, then six `claude-*` models (Opus and Sonnet 5.5, low to high) |
| `STATE.md` | a project's `.ai/STATE.md` | Grok exhausted |
| `settings.json` | the office's own settings | the tutorial was seen, so it never opens by itself over a test (12/10 第 7 點) |
| `events.jsonl` | the office's event log | a short session: a Neon call, a subagent, a notification |
| `cabinet/` | `~/.claude/` and a project (M3 D8 isolated layout) | a `CLAUDE.md` and two skills; `project/` with a `CLAUDE.md`, a `.claude/CLAUDE.md` and the skill `demo-deploy`; `plugins/installed_plugins.json` installing `demo-toolkit` by a relative path, whose skill `demo-lint` has the body marker `SECRET_PLUGIN_BODY_MUST_NOT_APPEAR` |
