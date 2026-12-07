/**
 * Claude Code runs this as an async command hook: `node pixel-hook.js` with the hook payload on stdin.
 * It prints nothing and always exits 0, so the office never shows up as a hook error, open or closed.
 * An installed app runs the same body as `Pixel Office.exe --hook` (src/main/index.ts).
 */
import { recordHookFromStdin } from './record-hook.ts';

recordHookFromStdin();
