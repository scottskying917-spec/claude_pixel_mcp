import { describe, expect, it } from 'vitest';
import { parseStatusline } from './formats.ts';
import { decodeWrap, encodeWrap, findGitBash, parseStatuslineArgs, parseStatuslineCommand, statuslineCommand, statuslineState, statuslineText, type StatuslineTarget } from './statusline.ts';

const EXE = 'C:\\Users\\demo\\AppData\\Local\\Programs\\Pixel Office\\Pixel Office.exe';
const SCRIPT = 'C:\\Users\\demo\\AppData\\Local\\Programs\\Pixel Office\\resources\\app.asar\\dist-electron\\hook\\pixel-statusline.js';
const BASH: StatuslineTarget = { exe: EXE, script: SCRIPT, shell: 'bash' };
const PS: StatuslineTarget = { ...BASH, shell: 'powershell' };
/** A status line holding every character either shell would otherwise read: quotes, $, backticks, ;, &, |, CJK. */
const NASTY = `python "C:\\Users\\demo\\my $HOME\\statusline.py" --x 'a;b' | tee \`x\` & echo 額度 %PATH%`;

/** Claude Code's stdin, as the facts in .ai/brief-setup.md give it. */
const STDIN = {
  model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
  rate_limits: { five_hour: { used_percentage: 23.6, resets_at: 1796321400 }, seven_day: { used_percentage: 41, resets_at: 1796472000 } },
  cwd: 'C:\\work',
  workspace: { current_dir: 'C:\\work' },
};

describe('statuslineCommand', () => {
  it('Git Bash: runs the exe as node on the script, both in double quotes with forward slashes', () => {
    expect(statuslineCommand(BASH, null)).toBe(
      'ELECTRON_RUN_AS_NODE=1 "C:/Users/demo/AppData/Local/Programs/Pixel Office/Pixel Office.exe" "C:/Users/demo/AppData/Local/Programs/Pixel Office/resources/app.asar/dist-electron/hook/pixel-statusline.js"',
    );
  });

  it('PowerShell: sets the variable, then calls the exe with & and single quotes', () => {
    expect(statuslineCommand(PS, null)).toBe(
      "$env:ELECTRON_RUN_AS_NODE=1; & 'C:/Users/demo/AppData/Local/Programs/Pixel Office/Pixel Office.exe' 'C:/Users/demo/AppData/Local/Programs/Pixel Office/resources/app.asar/dist-electron/hook/pixel-statusline.js'",
    );
  });

  it('carries the wrapped command whole as base64, which neither shell reads, and gives it back', () => {
    for (const target of [BASH, PS]) {
      const command = statuslineCommand(target, NASTY);
      expect(command).toMatch(new RegExp(` --shell ${target.shell} --wrap [A-Za-z0-9+/]+={0,2}$`));
      expect(command).not.toContain('$HOME');
      expect(parseStatuslineCommand(command)).toEqual({ exe: EXE.replaceAll('\\', '/'), script: SCRIPT.replaceAll('\\', '/'), wrapped: NASTY });
    }
    expect(decodeWrap(encodeWrap(NASTY))).toBe(NASTY);
  });

  it("refuses a path its shell's quote cannot carry", () => {
    for (const bad of ['C:\\a"b\\Pixel Office.exe', 'C:\\$HOME\\Pixel Office.exe', 'C:\\`x`\\Pixel Office.exe']) expect(() => statuslineCommand({ ...BASH, exe: bad }, null), bad).toThrow(/Git Bash/);
    expect(() => statuslineCommand({ ...PS, script: "C:\\it's\\pixel-statusline.js" }, null)).toThrow(/PowerShell/);
    // Each shell refuses only its own: $ is literal in PowerShell's single quotes.
    expect(statuslineCommand({ ...PS, exe: 'C:\\$HOME\\Pixel Office.exe' }, null)).toContain("'C:/$HOME/Pixel Office.exe'");
  });

  it('PowerShell also refuses each typographic quote it reads as a quote, U+2018 to U+201E', () => {
    for (let code = 0x2018; code <= 0x201e; code++) {
      const quote = String.fromCharCode(code);
      expect(() => statuslineCommand({ ...PS, exe: `C:\\a${quote}b\\Pixel Office.exe` }, null), `U+${code.toString(16)}`).toThrow(/PowerShell/);
      expect(() => statuslineCommand({ ...PS, script: `C:\\a${quote}b\\pixel-statusline.js` }, null), `U+${code.toString(16)}`).toThrow(/PowerShell/);
    }
    // Their neighbours are plain characters.
    expect(statuslineCommand({ ...PS, exe: 'C:\\a\u2017\u201fb\\Pixel Office.exe' }, null)).toContain('\u2017\u201f');
  });
});

describe('parseStatuslineCommand', () => {
  it("recognises the office's command from any install folder, and nothing else", () => {
    expect(parseStatuslineCommand(statuslineCommand({ ...BASH, exe: 'D:\\x\\PIXEL OFFICE.EXE' }, null))).toMatchObject({ exe: 'D:/x/PIXEL OFFICE.EXE', wrapped: null });
    for (const other of ['python ~/.claude/statusline.py', 'ELECTRON_RUN_AS_NODE=1 "C:/x/Other.exe" "C:/x/pixel-statusline.js"', 'ELECTRON_RUN_AS_NODE=1 "C:/x/Pixel Office.exe" "C:/x/other.js"', `${statuslineCommand(BASH, null)} ; rm -rf ~`]) {
      expect(parseStatuslineCommand(other), other).toBeNull();
    }
  });
});

describe('parseStatuslineArgs', () => {
  it('none prints the office line; --shell and --wrap run that command; anything else is refused', () => {
    expect(parseStatuslineArgs([])).toEqual({ wrapped: null });
    expect(parseStatuslineArgs(['--shell', 'powershell', '--wrap', encodeWrap(NASTY)])).toEqual({ wrapped: { shell: 'powershell', command: NASTY } });
    for (const bad of [['--wrap', 'eA=='], ['--shell', 'cmd', '--wrap', 'eA=='], ['--shell', 'bash', '--wrap', 'not base64!'], ['--statusline']]) expect(parseStatuslineArgs(bad), bad.join(' ')).toBeNull();
  });
});

describe('statuslineState', () => {
  it('records both windows, the model, the time and the office as its writer, in the format the office reads', () => {
    const now = new Date('2026-12-10T02:00:00Z');
    const state = statuslineState(STDIN, now)!;
    expect(state).toEqual({ updated_at: '2026-12-10T02:00:00.000Z', model: 'Opus 5.5', rate_limits: STDIN.rate_limits, writer: 'pixel-office' });
    expect(parseStatusline(JSON.stringify(state))).toEqual(state);
  });

  it('keeps a window that is there and drops one that is not, and records nothing with neither', () => {
    const now = new Date();
    expect(statuslineState({ rate_limits: { seven_day: STDIN.rate_limits.seven_day } }, now)?.rate_limits).toEqual({ seven_day: STDIN.rate_limits.seven_day });
    for (const none of [null, 'x', {}, { model: STDIN.model }, { rate_limits: { five_hour: { used_percentage: '23' } } }]) expect(statuslineState(none, now)).toBeNull();
  });
});

describe('statuslineText', () => {
  it('the model, then each window used, ASCII only', () => {
    expect(statuslineText(STDIN)).toBe('Opus 5.5 | 5h 24% | 7d 41%');
    expect(statuslineText({ model: STDIN.model })).toBe('Opus 5.5');
    expect(statuslineText(null)).toBe('Claude Code');
    expect(statuslineText(STDIN)).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe('findGitBash', () => {
  const on = (...paths: string[]) => (p: string) => paths.some((x) => x.toLowerCase() === p.toLowerCase());

  it('CLAUDE_CODE_GIT_BASH_PATH first, then the Git on PATH, then the default folder; null with none', () => {
    const env = { PATH: 'C:\\Windows;D:\\Git\\cmd', ProgramFiles: 'C:\\Program Files' };
    expect(findGitBash({ ...env, CLAUDE_CODE_GIT_BASH_PATH: 'E:\\bash.exe' }, on('E:\\bash.exe', 'D:\\Git\\cmd\\git.exe', 'D:\\Git\\bin\\bash.exe'))).toBe('E:\\bash.exe');
    expect(findGitBash(env, on('D:\\Git\\cmd\\git.exe', 'D:\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe'))).toBe('D:\\Git\\bin\\bash.exe');
    expect(findGitBash({ PATH: 'D:\\Git\\mingw64\\bin' }, on('D:\\Git\\mingw64\\bin\\git.exe', 'D:\\Git\\bin\\bash.exe'))).toBe('D:\\Git\\bin\\bash.exe');
    expect(findGitBash(env, on('C:\\Program Files\\Git\\bin\\bash.exe'))).toBe('C:\\Program Files\\Git\\bin\\bash.exe');
    expect(findGitBash(env, on())).toBeNull();
  });

  it('skips a PATH folder that is not a full path: the status line runs in a project folder (審查第 1 點)', () => {
    expect(findGitBash({ PATH: '.;Git\\cmd' }, on('git.exe', 'bash.exe', 'Git\\cmd\\git.exe', 'Git\\bin\\bash.exe'))).toBeNull();
  });
});
