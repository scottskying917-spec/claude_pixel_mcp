import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HOOK_EVENTS, hookCommand, hookSnippet, shellWord } from './hook-snippet.ts';

const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const HOOK = 'C:\\Users\\demo\\pixel office\\dist-electron\\hook\\pixel-hook.js';

/** Git Bash, the shell Claude Code runs hook commands in on Windows. */
const BASH = process.platform === 'win32' ? (process.env.CLAUDE_CODE_GIT_BASH_PATH ?? 'C:\\Program Files\\Git\\bin\\bash.exe') : '/bin/bash';

describe('hookSnippet', () => {
  it('hooks every office event once, async with a 5 s ceiling and no matcher', () => {
    const { hooks } = hookSnippet(NODE, HOOK);
    expect(Object.keys(hooks)).toEqual([...HOOK_EVENTS]);
    expect(HOOK_EVENTS).toEqual(['SessionStart', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd']);
    for (const event of HOOK_EVENTS) {
      expect(hooks[event], event).toEqual([{ hooks: [{ type: 'command', command: hookCommand(NODE, HOOK), async: true, timeout: 5 }] }]);
    }
  });

  it('runs node on the hook script by absolute path, with forward slashes and quotes for the spaces', () => {
    expect(hookCommand(NODE, HOOK)).toBe('"C:/Program Files/nodejs/node.exe" "C:/Users/demo/pixel office/dist-electron/hook/pixel-hook.js"');
  });
});

describe('shellWord', () => {
  it('escapes what bash expands inside double quotes', () => {
    expect(shellWord('C:\\a$b`c\\d')).toBe('"C:/a\\$b\\`c/d"');
    expect(shellWord('/home/demo/a"b\\c')).toBe('"/home/demo/a\\"b\\\\c"');
  });

  it.skipIf(!existsSync(BASH))('reads back as the same path in bash', () => {
    for (const path of ['C:\\Users\\demo\\my $HOME `x` folder\\hook.js', '/tmp/a "b" \\c $d']) {
      const r = spawnSync(BASH, ['-c', `printf '%s' ${shellWord(path)}`], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toBe(/^[A-Z]:/.test(path) ? path.replaceAll('\\', '/') : path);
    }
  });
});
