import { describe, expect, it } from 'vitest';
import { HOOK_EVENTS, hookSnippet } from './hook-snippet.ts';

const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const HOOK = 'C:\\Users\\demo\\my $HOME `x` "pixel" office\\dist-electron\\hook\\pixel-hook.js';

describe('hookSnippet', () => {
  it('hooks every office event once, async with a 5 s ceiling and no matcher', () => {
    const { hooks } = hookSnippet(NODE, HOOK);
    expect(Object.keys(hooks)).toEqual([...HOOK_EVENTS]);
    expect(HOOK_EVENTS).toEqual(['SessionStart', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd']);
    for (const event of HOOK_EVENTS) {
      expect(hooks[event], event).toEqual([{ hooks: [{ type: 'command', command: NODE, args: [HOOK], async: true, timeout: 5 }] }]);
    }
  });

  it('spawns node directly on the script (exec form), so no shell ever parses either path', () => {
    const [{ hooks: [hook] }] = hookSnippet(NODE, HOOK).hooks.PreToolUse;
    expect(hook).toMatchObject({ command: NODE, args: [HOOK] });
  });
});
