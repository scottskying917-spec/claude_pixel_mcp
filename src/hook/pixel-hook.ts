/**
 * Claude Code runs this as an async command hook: `node pixel-hook.js` with the hook payload on stdin.
 * It prints nothing and always exits 0, so the office never shows up as a hook error, open or closed.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { recordHook } from './record-hook.ts';

try {
  recordHook(readFileSync(0, 'utf8'), { env: process.env, platform: process.platform, homeDir: homedir(), now: new Date() });
} catch {
  // A missing data dir, a locked file, unreadable stdin: the event is lost, Claude Code is not disturbed.
}
