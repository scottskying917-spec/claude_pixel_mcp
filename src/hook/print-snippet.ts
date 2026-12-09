/**
 * `npm run hook-snippet`: prints the Claude Code settings fragment for this checkout's hook, with the absolute paths of
 * the node running this script and of pixel-hook.js. `npm run hook-snippet -- --agy` prints agy's hooks.json for the
 * same hook instead. It only prints; pasting it into a settings file is up to the user.
 */
import { join } from 'node:path';
import { agyCommandLine, agyHookSnippet, hookSnippet } from '../shared/hook-snippet.ts';

const args = [join(import.meta.dirname, 'pixel-hook.js')];
try {
  const snippet = process.argv.includes('--agy') ? agyHookSnippet(agyCommandLine(process.execPath, args)) : hookSnippet(process.execPath, args);
  console.log(JSON.stringify(snippet, null, 2));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
