/**
 * `npm run hook-snippet`: prints the Claude Code settings fragment for this checkout's hook, with the absolute paths of
 * the node running this script and of pixel-hook.js. It only prints; pasting it into a settings file is up to the user.
 */
import { join } from 'node:path';
import { hookSnippet } from '../shared/hook-snippet.ts';

console.log(JSON.stringify(hookSnippet(process.execPath, [join(import.meta.dirname, 'pixel-hook.js')]), null, 2));
