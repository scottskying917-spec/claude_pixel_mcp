import { describe, expect, it } from 'vitest';
import { AGY_HOOK_EVENTS, HOOK_EVENTS, agyCommandLine, agyHookSnippet, hookSnippet, packagedAgyHookSnippet, packagedHookSnippet } from './hook-snippet.ts';

const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const HOOK = 'C:\\Users\\demo\\my $HOME `x` "pixel" office\\dist-electron\\hook\\pixel-hook.js';

describe('hookSnippet', () => {
  it('hooks every office event once, async with a 5 s ceiling and no matcher', () => {
    const { hooks } = hookSnippet(NODE, [HOOK]);
    expect(Object.keys(hooks)).toEqual([...HOOK_EVENTS]);
    expect(HOOK_EVENTS).toEqual(['SessionStart', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd']);
    for (const event of HOOK_EVENTS) {
      expect(hooks[event], event).toEqual([{ hooks: [{ type: 'command', command: NODE, args: [HOOK], async: true, timeout: 5 }] }]);
    }
  });

  it('spawns node directly on the script (exec form), so no shell ever parses either path', () => {
    const [{ hooks: [hook] }] = hookSnippet(NODE, [HOOK]).hooks.PreToolUse;
    expect(hook).toMatchObject({ command: NODE, args: [HOOK] });
  });
});

describe('packagedHookSnippet (M6)', () => {
  const EXE = 'C:\\Users\\demo\\AppData\\Local\\Programs\\Pixel Office\\Pixel Office.exe';

  it('runs the installed app itself with --hook: no node, no script path, no shell', () => {
    const snippet = packagedHookSnippet(EXE);
    expect(snippet).toEqual(hookSnippet(EXE, ['--hook']));
    expect(snippet.hooks.Stop[0].hooks[0]).toMatchObject({ command: EXE, args: ['--hook'], async: true });
  });
});

describe('agyHookSnippet', () => {
  const EXE = 'C:\\Users\\demo\\AppData\\Local\\Programs\\Pixel Office\\Pixel Office.exe';
  const hook = { type: 'command', command: 'x --hook', timeout: 5 };

  it("is a whole hooks.json: one pixel-office block with only the four events the office reads, tools matched by '*'", () => {
    expect(agyHookSnippet('x --hook')).toEqual({
      'pixel-office': {
        PreInvocation: [hook],
        PreToolUse: [{ matcher: '*', hooks: [hook] }],
        PostToolUse: [{ matcher: '*', hooks: [hook] }],
        Stop: [hook],
      },
    });
    expect(AGY_HOOK_EVENTS).toEqual(['PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop']);
  });

  it('runs the installed exe as one command line, its path in double quotes because it holds a space', () => {
    expect(packagedAgyHookSnippet(EXE)['pixel-office'].Stop).toEqual([{ type: 'command', command: `"${EXE}" "--hook"`, timeout: 5 }]);
  });

  it("quotes every part, so cmd's & ^ ( ) | < > stay literal in a path with no space", () => {
    expect(agyCommandLine(NODE, ['C:\\Users\\demo\\my office\\pixel-hook.js'])).toBe(`"${NODE}" "C:\\Users\\demo\\my office\\pixel-hook.js"`);
    expect(agyCommandLine('C:\\node\\node.exe', ['C:\\R&D(x)^1\\pixel-hook.js', '--hook'])).toBe('"C:\\node\\node.exe" "C:\\R&D(x)^1\\pixel-hook.js" "--hook"');
  });

  it('throws for a part holding " (cmd cannot quote it) or % (cmd expands it even inside quotes)', () => {
    expect(() => agyCommandLine(NODE, [HOOK])).toThrow(/" or %/);
    expect(() => agyCommandLine('C:\\100%\\node.exe', ['C:\\x\\pixel-hook.js'])).toThrow(/" or %/);
    expect(() => packagedAgyHookSnippet('C:\\%USERNAME%\\Pixel Office.exe')).toThrow(/" or %/);
  });
});
