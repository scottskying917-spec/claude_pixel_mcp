import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClaudeLaunch, ControllerId, SwitchLaunchChoice } from './types.ts';
import { findWindowsTerminal, launchTarget, loadLastProject, relaunchArgs, sameFolder, saveLastProject, switchLaunchPlan, switchTerminalCommand } from './launcher.ts';

/** Claude Code, as --launch opens it. */
const claudeTerminal = (opts: { projectDir: string; wtPath: string | null; claudeCommand?: string }) => switchTerminalCommand({ ...opts, controller: 'claude' });
const claudePlan = (opts: Omit<Parameters<typeof switchLaunchPlan>[0], 'controller'>) => switchLaunchPlan({ ...opts, controller: 'claude' });

const WT = 'C:\\Apps\\WindowsApps\\wt.exe';
const shell = (command = 'claude') => ['powershell.exe', '-NoLogo', '-NoExit', '-Command', command];

describe('switchTerminalCommand for Claude Code', () => {
  it('opens a new Windows Terminal window in the project, running claude in PowerShell', () => {
    expect(claudeTerminal({ projectDir: 'C:\\work\\my project', wtPath: WT })).toEqual({
      file: WT,
      args: ['-w', 'new', '-d', 'C:\\work\\my project', '--title', 'Claude Code', ...shell()],
    });
  });

  it('escapes `;` so wt never reads a folder name as a second command', () => {
    const { args } = claudeTerminal({ projectDir: 'C:\\work\\a;b; new-tab calc', wtPath: WT });
    expect(args[3]).toBe('C:\\work\\a\\;b\\; new-tab calc');
  });

  it('without wt, opens a new console window with `start`; the folder goes only to cwd, never into the command', () => {
    const { file, args } = claudeTerminal({ projectDir: 'C:\\work\\a;b %PATH% & calc', wtPath: null, claudeCommand: 'echo hi' });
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

describe('switchLaunchPlan for Claude Code', () => {
  const projectDir = 'C:\\work\\demo';
  const base = { projectDir, execPath: 'C:\\electron.exe', exists: (p: string) => p === WT };
  const seams = { PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PIXEL_OFFICE_CLAUDE_CMD: 'echo hi', PATH: 'C:\\Apps\\WindowsApps' };

  it('outside isolated mode ignores both seams and starts the real terminal with claude', () => {
    expect(claudePlan({ ...base, env: seams })).toEqual({ ...claudeTerminal({ projectDir, wtPath: WT }), cwd: projectDir, env: {} });
  });

  it('in isolated mode hands the real plan, with the stand-in command, to the fake terminal', () => {
    const plan = claudePlan({ ...base, env: { ...seams, PIXEL_OFFICE_DATA_DIR: 'C:\\data' } });
    expect(plan).toMatchObject({ file: 'C:\\electron.exe', cwd: projectDir, env: { ELECTRON_RUN_AS_NODE: '1' } });
    expect(plan.args[0]).toBe('C:\\fake.js');
    expect(JSON.parse(plan.args[1])).toEqual({ ...claudeTerminal({ projectDir, wtPath: WT, claudeCommand: 'echo hi' }), cwd: projectDir });
  });

  it('in isolated mode without a fake terminal starts the real one with the stand-in command', () => {
    const plan = claudePlan({ ...base, env: { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_CLAUDE_CMD: 'echo hi' } });
    expect(plan).toEqual({ ...claudeTerminal({ projectDir, wtPath: null, claudeCommand: 'echo hi' }), cwd: projectDir, env: {} });
  });

  it('PIXEL_OFFICE_NO_WT forces the console fallback, but only in isolated mode', () => {
    expect(claudePlan({ ...base, env: { ...seams, PIXEL_OFFICE_NO_WT: '1' } }).file).toBe(WT);
    const plan = claudePlan({ ...base, env: { PATH: 'C:\\Apps\\WindowsApps', PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_NO_WT: '1' } });
    expect(plan).toEqual({ ...claudeTerminal({ projectDir, wtPath: null }), cwd: projectDir, env: {} });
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
  /** PowerShell marks the agy as the controller for as long as it runs; wt reads `;` as its own separator, so its copy says `\;`. */
  const agyShell = (id: string, separator = ';') => [
    'powershell.exe',
    '-NoLogo',
    '-NoExit',
    '-Command',
    `$env:PIXEL_OFFICE_AGY_ROLE='controller'${separator} try { agy --model ${id} -i '讀 .ai/STATE.md（如果有 .ai/HANDOFF-agy.md 也讀），接續未完成的工作。' } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`,
  ];

  it('for an agy model opens a new wt window titled after the model, running agy with the fixed hand-off prompt', () => {
    expect(switchTerminalCommand({ projectDir, wtPath: WT, controller: 'agy:claude-opus-5-5-high' })).toEqual({
      file: WT,
      args: ['-w', 'new', '-d', projectDir, '--title', 'agy claude-opus-5-5-high', ...agyShell('claude-opus-5-5-high', '\\;')],
    });
  });

  it('escapes `;` for wt in the folder and in the command that marks the controller', () => {
    const { args } = switchTerminalCommand({ projectDir: 'C:\\work\\switch project; demo', wtPath: WT, controller: 'agy:claude-sonnet-5-5-high' });
    expect(args[3]).toBe('C:\\work\\switch project\\; demo');
    expect(args.slice(4)).toEqual(['--title', 'agy claude-sonnet-5-5-high', ...agyShell('claude-sonnet-5-5-high', '\\;')]);
  });

  it('without wt, starts a titled console window; the folder goes only to cwd', () => {
    const { file, args } = switchTerminalCommand({ projectDir: 'C:\\work\\a;b %PATH% & calc', wtPath: null, controller: 'agy:claude-opus-5-5-high' });
    expect({ file, args }).toEqual({ file: 'cmd.exe', args: ['/d', '/c', 'start', 'agy claude-opus-5-5-high', ...agyShell('claude-opus-5-5-high')] });
    expect(args.join(' ')).not.toContain('work');
  });

  it.each(['agy:claude-opus;calc', 'agy:x&calc', 'agy:gpt-5-high', 'agy:', 'agy:claude-opus\n'])('refuses the unchecked controller %j before it reaches a command line', (controller) => {
    for (const wtPath of [WT, null]) {
      expect(() => switchTerminalCommand({ projectDir, wtPath, controller: controller as ControllerId })).toThrow(/invalid controller/);
    }
  });

  it('never lets the claude stand-in replace agy', () => {
    const { args } = switchTerminalCommand({ projectDir, wtPath: null, controller: 'agy:claude-opus-5-5-high', claudeCommand: 'echo hi' });
    expect(args.at(-1)).toMatch(/^\$env:PIXEL_OFFICE_AGY_ROLE='controller'; try \{ agy --model claude-opus-5-5-high -i '/);
  });
});

describe('switchLaunchPlan', () => {
  const projectDir = 'C:\\work\\demo';
  const base = { projectDir, execPath: 'C:\\electron.exe', exists: (p: string) => p === WT };
  const seams = { PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PIXEL_OFFICE_CLAUDE_CMD: 'echo hi', PATH: 'C:\\Apps\\WindowsApps' };
  const controller = 'agy:claude-opus-5-5-high' as const;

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
    const env = { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PATH: 'C:\\Apps\\WindowsApps' };
    expect(() => switchLaunchPlan({ ...base, controller, env })).toThrow(/PIXEL_OFFICE_TERMINAL/);
    expect(switchLaunchPlan({ ...base, controller: 'claude', env })).toEqual({ ...claudeTerminal({ projectDir, wtPath: WT }), cwd: projectDir, env: {} });
  });

  it('PIXEL_OFFICE_NO_WT in isolated mode hands the fake terminal the console fallback', () => {
    const plan = switchLaunchPlan({ ...base, controller, env: { ...seams, PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_NO_WT: '1' } });
    expect(JSON.parse(plan.args[1])).toEqual({ ...switchTerminalCommand({ projectDir, wtPath: null, controller }), cwd: projectDir });
  });
});

describe('switchTerminalCommand with a launch choice (12/8)', () => {
  const projectDir = 'C:\\Users\\demo\\work\\my project';
  const ID = 'a0000000-0000-4000-8000-000000000004';
  const command = (controller: ControllerId, launch: SwitchLaunchChoice, wtPath: string | null = WT, claudeCommand?: string) =>
    switchTerminalCommand({ projectDir, wtPath, controller, claudeCommand, launch }).args.at(-1);

  it('resumes an agy conversation by id, marked as the controller, with no hand-off prompt, in wt and without it', () => {
    for (const [wtPath, separator] of [[WT, '\\;'], [null, ';']] as const) {
      expect(command('agy:gemini-4-neon-high', { kind: 'resume', id: ID }, wtPath)).toBe(`$env:PIXEL_OFFICE_AGY_ROLE='controller'${separator} try { agy --model gemini-4-neon-high --conversation ${ID} } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`);
    }
  });

  it('keeps the hand-off prompt for a new agy conversation, which is also the default', () => {
    const fresh = switchTerminalCommand({ projectDir, wtPath: WT, controller: 'agy:claude-opus-5-5-high' });
    expect(command('agy:claude-opus-5-5-high', { kind: 'new' })).toBe(fresh.args.at(-1));
    expect(fresh.args.at(-1)).toContain(" -i '讀 .ai/STATE.md");
  });

  it('resumes a Claude Code conversation by id, starts one or opens its picker, with the stand-in command too (v2)', () => {
    for (const wtPath of [WT, null]) expect(command('claude', { kind: 'resume', id: ID }, wtPath)).toBe(`claude --resume ${ID}`);
    expect(command('claude', { kind: 'new' })).toBe('claude');
    expect(command('claude', { kind: 'resume-picker' })).toBe('claude --resume');
    expect(command('claude', { kind: 'resume', id: ID }, null, 'echo hi')).toBe(`echo hi --resume ${ID}`);
  });

  it.each([
    ['claude', { kind: 'continue' }],
    ['claude', { kind: 'resume', id: `${ID} --dangerously-skip-permissions` }],
    ['agy:claude-opus-5-5-high', { kind: 'continue' }],
    ['agy:claude-opus-5-5-high', { kind: 'resume-picker' }],
    ['agy:claude-opus-5-5-high', { kind: 'resume', id: `${ID}; calc` }],
    ['agy:claude-opus-5-5-high', { kind: 'resume', id: ID.toUpperCase() }],
  ] as const)('refuses %s with %j before it reaches a command line', (controller, launch) => {
    for (const wtPath of [WT, null]) expect(() => command(controller, launch as SwitchLaunchChoice, wtPath)).toThrow(/invalid launch/);
  });

  it('switchLaunchPlan passes the choice on to the real plan and to the fake terminal', () => {
    const base = { projectDir, execPath: 'C:\\electron.exe', exists: (p: string) => p === WT };
    expect(switchLaunchPlan({ ...base, controller: 'claude', env: {}, launch: { kind: 'resume', id: ID } }).args.at(-1)).toBe(`claude --resume ${ID}`);
    const env = { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PATH: 'C:\\Apps\\WindowsApps' };
    const plan = switchLaunchPlan({ ...base, controller: 'agy:gemini-4-carbon-high', env, launch: { kind: 'resume', id: ID } });
    expect(JSON.parse(plan.args[1]).args.at(-1)).toBe(`$env:PIXEL_OFFICE_AGY_ROLE='controller'\\; try { agy --model gemini-4-carbon-high --conversation ${ID} } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`);
  });
});

describe('switchTerminalCommand with Claude Code\'s model and effort (12/9 D1)', () => {
  const projectDir = 'C:\\Users\\demo\\work\\my project';
  const ID = 'c0000000-0000-4000-8000-000000000001';
  const claude = (launch: SwitchLaunchChoice, wtPath: string | null, launchClaude: ClaudeLaunch | null) =>
    switchTerminalCommand({ projectDir, wtPath, controller: 'claude', launch, claude: launchClaude });

  it('adds --model and --effort before the resume flags, in wt and without it', () => {
    for (const wtPath of [WT, null]) {
      expect(claude({ kind: 'new' }, wtPath, { model: 'opus', effort: 'high' }).args.at(-1)).toBe('claude --model opus --effort high');
      expect(claude({ kind: 'resume', id: ID }, wtPath, { model: 'sonnet', effort: 'xhigh' }).args.at(-1)).toBe(`claude --model sonnet --effort xhigh --resume ${ID}`);
      expect(claude({ kind: 'resume-picker' }, wtPath, { model: 'fable', effort: 'max' }).args.at(-1)).toBe('claude --model fable --effort max --resume');
    }
    expect(claude({ kind: 'new' }, WT, null).args.at(-1)).toBe('claude');
  });

  it('keeps the rest of the window as it was: wt in the folder, or a titled console window', () => {
    const inWt = claude({ kind: 'new' }, WT, { model: 'haiku', effort: 'low' });
    expect(inWt.args.slice(0, 6)).toEqual(['-w', 'new', '-d', projectDir, '--title', 'Claude Code']);
    expect(claude({ kind: 'new' }, null, { model: 'haiku', effort: 'low' }).args.slice(0, 4)).toEqual(['/d', '/c', 'start', 'Claude Code']);
  });

  it.each([
    ['agy:claude-opus-5-5-high', { model: 'opus', effort: 'high' }],
    ['claude', { model: 'opus; calc', effort: 'high' }],
    ['claude', { model: 'opus', effort: 'high --dangerously-skip-permissions' }],
  ] as const)('refuses %s with %j before it reaches a command line', (controller, launchClaude) => {
    expect(() => switchTerminalCommand({ projectDir, wtPath: WT, controller, claude: launchClaude as ClaudeLaunch })).toThrow(/invalid Claude Code launch/);
  });

  it('switchLaunchPlan passes it on to the real plan and to the fake terminal, with the stand-in command', () => {
    const base = { projectDir, execPath: 'C:\\electron.exe', exists: (p: string) => p === WT, controller: 'claude' as const, claude: { model: 'opus', effort: 'max' } as const };
    expect(switchLaunchPlan({ ...base, env: {} }).args.at(-1)).toBe('claude --model opus --effort max');
    const env = { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PIXEL_OFFICE_CLAUDE_CMD: 'node fake-claude.js', PATH: 'C:\\Apps\\WindowsApps' };
    const plan = switchLaunchPlan({ ...base, env, launch: { kind: 'resume', id: ID } });
    expect(JSON.parse(plan.args[1]).args.at(-1)).toBe(`node fake-claude.js --model opus --effort max --resume ${ID}`);
  });
});

describe('launchTarget (a double-click asks for a folder only the first time)', () => {
  const ALPHA = 'C:\\work\\alpha';
  const BETA = 'C:\\work\\beta';

  it('--project wins over the last project, and Claude Code opens there', () => {
    expect(launchTarget({ projectArg: ALPHA, lastProject: BETA, updated: false })).toEqual({ dir: ALPHA, ask: false, terminal: true });
  });

  it('with no --project the last project opens straight away, with no dialog', () => {
    expect(launchTarget({ projectArg: undefined, lastProject: BETA, updated: false })).toEqual({ dir: BETA, ask: false, terminal: true });
  });

  it('the first time, with neither, it asks', () => {
    expect(launchTarget({ projectArg: undefined, lastProject: undefined, updated: false })).toEqual({ dir: undefined, ask: true, terminal: true });
  });

  it('a restart after an update (--updated) reopens the office only: no second Claude Code, and never a dialog', () => {
    expect(launchTarget({ projectArg: undefined, lastProject: BETA, updated: true })).toEqual({ dir: BETA, ask: false, terminal: false });
    expect(launchTarget({ projectArg: ALPHA, lastProject: BETA, updated: true })).toEqual({ dir: ALPHA, ask: false, terminal: false });
    expect(launchTarget({ projectArg: undefined, lastProject: undefined, updated: true })).toEqual({ dir: undefined, ask: false, terminal: false });
  });
});

describe('sameFolder (picking the folder the office already shows changes nothing; Neon review)', () => {
  it('on Windows ignores case, a trailing separator and the slash direction', () => {
    expect(sameFolder('C:\\work\\alpha', 'c:\\Work\\ALPHA\\', 'win32')).toBe(true);
    expect(sameFolder('C:/work/alpha', 'C:\\work\\alpha', 'win32')).toBe(true);
    expect(sameFolder('C:\\work\\alpha', 'C:\\work\\alpha\\..\\alpha', 'win32')).toBe(true);
    expect(sameFolder('C:\\work\\alpha', 'C:\\work\\beta', 'win32')).toBe(false);
  });

  it('elsewhere case counts', () => {
    expect(sameFolder('/work/alpha', '/work/alpha/', 'linux')).toBe(true);
    expect(sameFolder('/work/alpha', '/work/Alpha', 'linux')).toBe(false);
  });

  it('a folder never matches none', () => {
    expect(sameFolder('C:\\work\\alpha', undefined, 'win32')).toBe(false);
  });
});

describe('relaunchArgs (a click on the project name switches the project)', () => {
  const NEW = 'C:/work/new project';

  it('drops the old --project and its value, and launches in the new folder', () => {
    expect(relaunchArgs(['--project', 'C:/work/old'], NEW)).toEqual(['--launch', '--project', NEW]);
  });

  it('keeps what else the app started with (the app folder in development), and drops --updated and a second --launch', () => {
    expect(relaunchArgs(['.', '--launch', '--project', 'C:/work/old', '--updated'], NEW)).toEqual(['.', '--launch', '--project', NEW]);
    expect(relaunchArgs(['--updated'], NEW)).toEqual(['--launch', '--project', NEW]);
    expect(relaunchArgs([], NEW)).toEqual(['--launch', '--project', NEW]);
  });

  it('drops every --project, so the old one can never win on the next start', () => {
    expect(relaunchArgs(['--project', 'C:/a', '--project', 'C:/b'], NEW)).toEqual(['--launch', '--project', NEW]);
  });
});
