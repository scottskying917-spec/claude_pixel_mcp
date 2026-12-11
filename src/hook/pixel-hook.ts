/**
 * Claude Code runs this as an async command hook: `node pixel-hook.js` with the hook payload on stdin, and Codex as
 * `node pixel-hook.js --codex`. It prints nothing and always exits 0, so the office never shows up as a hook error, open
 * or closed. An installed app runs the same body as `Pixel Office.exe --hook [--codex]` (src/main/boot.ts).
 */
import { recordHookFromStdin } from './record-hook.ts';

await recordHookFromStdin();
process.exit(0);
