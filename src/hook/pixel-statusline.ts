/**
 * The office's Claude Code status line, run as `ELECTRON_RUN_AS_NODE=1 "<exe>" "<this script>" [--shell <s> --wrap <b64>]`
 * (src/shared/statusline.ts) with Claude Code's JSON on stdin. It prints the status line and exits with its code.
 */
import { readFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { RUN_TIMEOUT_MS, runShell, runStatusline, writeTextAtomicSync } from './statusline-run.ts';

// Whatever a wrapped status line leaves behind, the line never stays stuck past this.
setTimeout(() => process.exit(1), RUN_TIMEOUT_MS).unref();

let stdin = '';
try {
  stdin = readFileSync(0, 'utf8');
} catch {
  // No stdin: the line still prints.
}
const { stdout, code } = await runStatusline({ args: process.argv.slice(2), stdin, env: process.env, platform: process.platform, homeDir: homedir(), now: new Date(), runShell, writeFile: writeTextAtomicSync });
try {
  // Synchronous, so the whole line is out before the exit.
  if (stdout.length > 0) writeSync(1, stdout);
} catch {
  // Claude Code stopped reading: a newer update replaced this run.
}
process.exit(code);
