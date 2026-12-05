import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ControllerId } from './types.ts';
import { findWindowsTerminal, launchPlan, loadLastProject, saveLastProject, switchLaunchPlan, switchTerminalCommand, terminalCommand } from './launcher.ts';

const WT = 'C:\\Apps\\WindowsApps\\wt.exe';
const shell = (command = 'claude') => ['powershell.exe', '-NoLogo', '-NoExit', '-Command', command];

describe('terminalCommand', () => {
  it('opens a new Windows Terminal window in the project, running claude in PowerShell', () => {
    expect(terminalCommand({ projectDir: 'C:\\work\\my project', wtPath: WT })).toEqual({
      file: WT,
      args: ['-w', 'new', '-d', 'C:\\work\\my project', '--title', 'Claude Code', ...shell()],
    });
  });

  it('escapes `;` so wt never reads a folder name as a second command', () => {
    const { args } = terminalCommand({ projectDir: 'C:\\work\\a;b; new-tab calc', wtPath: WT });
    expect(args[3]).toBe('C:\\work\\a\\;b\\; new-tab calc');
  });

  it('without wt, opens a new console window with `start`; the folder goes only to cwd, never into the command', () => {
    const { file, args } = terminalCommand({ projectDir: 'C:\\work\\a;b %PATH% & calc', wtPath: null, claudeCommand: 'echo hi' });
    expect({ file, args }).toEqual({ file: 'cmd.exe', args: ['/d', '/c', 'start', 'Claude Code', 'powershell.exe', '-NoLogo', '-NoExit', '-Command', 'echo hi'] });
    expect(args.join(' ')).not.toContain('work');
  });
});

describe('findWindowsTerminal', () => {
  const alias = win32.join('C:\\Users\\someone\\AppData\\Local', 'Microsoft', 'WindowsApps', 'wt.exe');
  const env = { LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local', PATH: 'C:\\bin;;D:\\tools\\wt' };

  it('prefers the app alias, then the first wt.exe on PATH, else null', () => {
    expect(findWindowsTerminal(env, () => true)).toBe(alias);
    expect(findWindowsTerminal(env, (p) => p === 'D:\\tools\\wt\\wt.exe')).toBe('D:\\tools\\wt\\wt.exe');
    expect(findWindowsTerminal(env, () => false)).toBeNull();
    expect(findWindowsTerminal({}, () => true)).toBeNull();
  });

  it('reads env names in any case and unquotes PATH entries', () => {
    expect(findWindowsTerminal({ LocalAppData: 'C:\\L' }, (p) => p === 'C:\\L\\Microsoft\\WindowsApps\\wt.exe')).toBe('C:\\L\\Microsoft\\WindowsApps\\wt.exe');
    expect(findWindowsTerminal({ Path: 'C:\\bin; "C:\\Program Files\\wt" ' }, (p) => p === 'C:\\Program Files\\wt\\wt.exe')).toBe('C:\\Program Files\\wt\\wt.exe');
  });
});

describe('launchPlan', () => {
  const projectDir = 'C:\\work\\demo';
  const base = { projectDir, execPath: 'C:\\electron.exe', exists: (p: string) => p === WT };
  const seams = { PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PIXEL_OFFICE_CLAUDE_CMD: 'echo hi', PATH: 'C:\\Apps\\WindowsApps' };

  it('outside isolated mode ignores both seams and starts the real terminal with claude', () => {
    expect(launchPlan({ ...base, env: seams })).toEqual({ ...terminalCommand({ projectDir, wtPath: WT }), cwd: projectDir, env: {} });
  });

  it('in isolated mode hands the real plan, with the stand-in command, to the fake terminal', () => {
    const plan = launchPlan({ ...base, env: { ...seams, PIXEL_OFFICE_DATA_DIR: 'C:\\data' } });
    expect(plan).toMatchObject({ file: 'C:\\electron.exe', cwd: projectDir, env: { ELECTRON_RUN_AS_NODE: '1' } });
    expect(plan.args[0]).toBe('C:\\fake.js');
    expect(JSON.parse(plan.args[1])).toEqual({ ...terminalCommand({ projectDir, wtPath: WT, claudeCommand: 'echo hi' }), cwd: projectDir });
  });

  it('in isolated mode without a fake terminal starts the real one with the stand-in command', () => {
    const plan = launchPlan({ ...base, env: { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_CLAUDE_CMD: 'echo hi' } });
    expect(plan).toEqual({ ...terminalCommand({ projectDir, wtPath: null, claudeCommand: 'echo hi' }), cwd: projectDir, env: {} });
  });

  it('PIXEL_OFFICE_NO_WT forces the console fallback, but only in isolated mode', () => {
    expect(launchPlan({ ...base, env: { ...seams, PIXEL_OFFICE_NO_WT: '1' } }).file).toBe(WT);
    const plan = launchPlan({ ...base, env: { PATH: 'C:\\Apps\\WindowsApps', PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_NO_WT: '1' } });
    expect(plan).toEqual({ ...terminalCommand({ projectDir, wtPath: null }), cwd: projectDir, env: {} });
  });
});

describe('launcher.json', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pixel-office-launcher-'));
    file = join(dir, 'user-data', 'launcher.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('round-trips the last project and leaves no temp file behind', () => {
    expect(loadLastProject(file)).toBeUndefined();
    saveLastProject(file, dir);
    saveLastProject(file, join(dir, 'next'));
    expect(loadLastProject(file)).toBe(join(dir, 'next'));
    expect(readdirSync(join(dir, 'user-data'))).toEqual(['launcher.json']);
  });

  it('a corrupt file or a wrong type means no last project', () => {
    saveLastProject(file, dir);
    for (const text of ['{"lastProject": "C:\\\\x', 'null', '42', '[]', '{"lastProject": 7}', '{"lastProject": "relative\\\\dir"}']) {
      writeFileSync(file, text);
      expect(loadLastProject(file), text).toBeUndefined();
    }
  });
});

describe('switchTerminalCommand', () => {
  const projectDir = 'C:\\Users\\demo\\work\\my project';
  const agyShell = (id: string) => ['powershell.exe', '-NoLogo', '-NoExit', '-Command', `agy --model ${id} -i '讀 .ai/STATE.md（如果有 .ai/HANDOFF-agy.md 也讀），接續未完成的工作。'`];

  it('for Claude Code runs exactly what --launch runs', () => {
    for (const wtPath of [WT, null]) {
      expect(switchTerminalCommand({ projectDir, wtPath, controller: 'claude' })).toEqual(terminalCommand({ projectDir, wtPath }));
      expect(switchTerminalCommand({ projectDir, wtPath, controller: 'claude', claudeCommand: 'echo hi' })).toEqual(terminalCommand({ projectDir, wtPath, claudeCommand: 'echo hi' }));
    }
  });

  it('for an agy model opens a new wt window titled after the model, running agy with the fixed hand-off prompt', () => {
    expect(switchTerminalCommand({ projectDir, wtPath: WT, controller: 'agy:claude-opus-5-5-high' })).toEqual({
      file: WT,
      args: ['-w', 'new', '-d', projectDir, '--title', 'agy claude-opus-5-5-high', ...agyShell('claude-opus-5-5-high')],
    });
  });

  it('escapes `;` in the folder for wt, and the agy command carries none to escape', () => {
    const { args } = switchTerminalCommand({ projectDir: 'C:\\work\\switch project; demo', wtPath: WT, controller: 'agy:claude-sonnet-5-5-high' });
    expect(args[3]).toBe('C:\\work\\switch project\\; demo');
    expect(args.slice(4)).toEqual(['--title', 'agy claude-sonnet-5-5-high', ...agyShell('claude-sonnet-5-5-high')]);
  });

  it('without wt, starts a titled console window; the folder goes only to cwd', () => {
    const { file, args } = switchTerminalCommand({ projectDir: 'C:\\work\\a;b %PATH% & calc', wtPath: null, controller: 'agy:claude-opus-5-5-high' });
    expect({ file, args }).toEqual({ file: 'cmd.exe', args: ['/d', '/c', 'start', 'agy claude-opus-5-5-high', ...agyShell('claude-opus-5-5-high')] });
    expect(args.join(' ')).not.toContain('work');
  });

  it.each(['agy:claude-opus;calc', 'agy:x&calc', 'agy:gemini-4-neon-high', 'agy:', 'agy:claude-opus\n'])('refuses the unchecked controller %j before it reaches a command line', (controller) => {
    for (const wtPath of [WT, null]) {
      expect(() => switchTerminalCommand({ projectDir, wtPath, controller: controller as ControllerId })).toThrow(/invalid controller/);
    }
  });

  it('never lets the claude stand-in replace agy', () => {
    const { args } = switchTerminalCommand({ projectDir, wtPath: null, controller: 'agy:claude-opus-5-5-high', claudeCommand: 'echo hi' });
    expect(args.at(-1)).toMatch(/^agy --model claude-opus-5-5-high -i '/);
  });
});

describe('switchLaunchPlan', () => {
  const projectDir = 'C:\\work\\demo';
  const base = { projectDir, execPath: 'C:\\electron.exe', exists: (p: string) => p === WT };
  const seams = { PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PIXEL_OFFICE_CLAUDE_CMD: 'echo hi', PATH: 'C:\\Apps\\WindowsApps' };
  const controller = 'agy:claude-opus-5-5-high' as const;

  it('for Claude Code is the --launch plan, in and out of isolated mode', () => {
    for (const env of [seams, { ...seams, PIXEL_OFFICE_DATA_DIR: 'C:\\data' }, { ...seams, PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_NO_WT: '1' }]) {
      expect(switchLaunchPlan({ ...base, env, controller: 'claude' })).toEqual(launchPlan({ ...base, env }));
    }
  });

  it('outside isolated mode ignores every seam and starts the real terminal with agy', () => {
    expect(switchLaunchPlan({ ...base, controller, env: { ...seams, PIXEL_OFFICE_NO_WT: '1' } })).toEqual({
      ...switchTerminalCommand({ projectDir, wtPath: WT, controller }),
      cwd: projectDir,
      env: {},
    });
  });

  it('in isolated mode hands the real agy plan to the fake terminal, untouched by the claude stand-in', () => {
    const plan = switchLaunchPlan({ ...base, controller, env: { ...seams, PIXEL_OFFICE_DATA_DIR: 'C:\\data' } });
    expect(plan).toMatchObject({ file: 'C:\\electron.exe', cwd: projectDir, env: { ELECTRON_RUN_AS_NODE: '1' } });
    expect(plan.args[0]).toBe('C:\\fake.js');
    expect(JSON.parse(plan.args[1])).toEqual({ ...switchTerminalCommand({ projectDir, wtPath: WT, controller }), cwd: projectDir });
  });

  it('in isolated mode without the fake terminal refuses agy, so no test ever launches the real agy', () => {
    const env = { PIXEL_OFFICE_DATA_DIR: 'C:\data', PATH: 'C:\Apps\WindowsApps' };
    expect(() => switchLaunchPlan({ ...base, controller, env })).toThrow(/PIXEL_OFFICE_TERMINAL/);
    expect(switchLaunchPlan({ ...base, controller: 'claude', env })).toEqual(launchPlan({ ...base, env }));
  });

  it('PIXEL_OFFICE_NO_WT in isolated mode hands the fake terminal the console fallback', () => {
    const plan = switchLaunchPlan({ ...base, controller, env: { ...seams, PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_NO_WT: '1' } });
    expect(JSON.parse(plan.args[1])).toEqual({ ...switchTerminalCommand({ projectDir, wtPath: null, controller }), cwd: projectDir });
  });
});
