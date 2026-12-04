import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findWindowsTerminal, launchPlan, loadLastProject, saveLastProject, terminalCommand } from './launcher.ts';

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
