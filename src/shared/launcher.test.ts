import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ClaudeLaunch, CodexLaunch, ControllerId, SwitchLaunchChoice } from './types.ts';
import type { AccountAction, AccountId } from './accounts.ts';
import { accountLaunchPlan, findWindowsTerminal, launchTarget, loadLauncher, saveLauncher, switchLaunchPlan, switchTerminalCommand, terminalTab } from './launcher.ts';
import { MAX_PINNED_ROOMS } from './rooms.ts';
import { HANDOFF_PROMPT } from './model-switch.ts';
import { terminalPrograms } from './system-exe.ts';

/** Claude Code, as --launch opens it. */
const claudeTerminal = (opts: { projectDir: string; wtPath: string | null; cli?: string }) => switchTerminalCommand({ system: SYSTEM, ...opts, controller: 'claude' });
const claudePlan = (opts: Omit<Parameters<typeof switchLaunchPlan>[0], 'controller'>) => switchLaunchPlan({ ...opts, controller: 'claude' });

const WT = 'C:\\Apps\\WindowsApps\\wt.exe';
/** cmd and PowerShell where an env with no SystemRoot puts them: `C:\\Windows`. */
const SYSTEM = terminalPrograms({}, () => false);
const shell = (command = 'claude') => [SYSTEM.powershell, '-NoLogo', '-NoExit', '-Command', command];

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
    const { file, args } = claudeTerminal({ projectDir: 'C:\\work\\a;b %PATH% & calc', wtPath: null, cli: 'echo hi' });
    expect({ file, args }).toEqual({ file: SYSTEM.cmd, args: ['/d', '/c', 'start', 'Claude Code', SYSTEM.powershell, '-NoLogo', '-NoExit', '-Command', 'echo hi'] });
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

  it('never looks in a folder that is not a full path, which Windows reads against the current folder (審查第 1 點)', () => {
    expect(findWindowsTerminal({ LOCALAPPDATA: 'Local', PATH: '.;bin' }, () => true)).toBeNull();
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
    expect(JSON.parse(plan.args[1])).toEqual({ ...claudeTerminal({ projectDir, wtPath: WT, cli: 'echo hi' }), cwd: projectDir });
  });

  it('in isolated mode without a fake terminal starts the real one with the stand-in command', () => {
    const plan = claudePlan({ ...base, env: { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_CLAUDE_CMD: 'echo hi' } });
    expect(plan).toEqual({ ...claudeTerminal({ projectDir, wtPath: null, cli: 'echo hi' }), cwd: projectDir, env: {} });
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

  it('round-trips the last project and the pinned rooms, and leaves no temp file behind', () => {
    expect(loadLauncher(file)).toEqual({ lastProject: undefined, projects: [] });
    saveLauncher(file, { lastProject: dir, projects: [] });
    const next = { lastProject: join(dir, 'next'), projects: [join(dir, 'next'), join(dir, 'other')] };
    saveLauncher(file, next);
    expect(loadLauncher(file)).toEqual(next);
    expect(readdirSync(join(dir, 'user-data'))).toEqual(['launcher.json']);
  });

  it('keeps lastProject where 0.4.0 reads it, and reads a 0.4.0 file as no pinned rooms (12/10 第 11 點)', () => {
    saveLauncher(file, { lastProject: dir, projects: [dir] });
    expect(JSON.parse(readFileSync(file, 'utf8')).lastProject).toBe(dir);
    writeFileSync(file, JSON.stringify({ lastProject: dir }));
    expect(loadLauncher(file)).toEqual({ lastProject: dir, projects: [] });
  });

  it('a corrupt file or a wrong type means no last project; only full paths are pinned, the newest eight', () => {
    expect(MAX_PINNED_ROOMS).toBe(8);
    saveLauncher(file, { lastProject: dir, projects: [] });
    for (const text of ['{"lastProject": "C:\\\\x', 'null', '42', '[]', '{"lastProject": 7}', '{"lastProject": "relative\\\\dir"}']) {
      writeFileSync(file, text);
      expect(loadLauncher(file).lastProject, text).toBeUndefined();
    }
    const many = Array.from({ length: 10 }, (_, i) => join(dir, `p${i}`));
    writeFileSync(file, JSON.stringify({ projects: ['relative', 7, null, ...many] }));
    expect(loadLauncher(file).projects).toEqual(many.slice(-8));
    writeFileSync(file, JSON.stringify({ projects: 'C:\\x' }));
    expect(loadLauncher(file).projects).toEqual([]);
  });
});

describe('switchTerminalCommand', () => {
  const projectDir = 'C:\\Users\\demo\\work\\my project';
  /** PowerShell marks the agy as the controller for as long as it runs; wt reads `;` as its own separator, so its copy says `\;`. */
  const agyShell = (id: string, separator = ';') => [
    SYSTEM.powershell,
    '-NoLogo',
    '-NoExit',
    '-Command',
    `$env:PIXEL_OFFICE_AGY_ROLE='controller'${separator} try { agy --model ${id} -i '${HANDOFF_PROMPT}' } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`,
  ];

  it('for an agy model opens a new wt window titled after the model, running agy with the fixed hand-off prompt', () => {
    expect(switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller: 'agy:claude-opus-5-5-high' })).toEqual({
      file: WT,
      args: ['-w', 'new', '-d', projectDir, '--title', 'agy claude-opus-5-5-high', ...agyShell('claude-opus-5-5-high', '\\;')],
    });
  });

  it("keeps a project's tab on its name in its room's colour, whatever the program sets; start keeps the program's name (12/10 分頁)", () => {
    const tab = terminalTab('my project; demo', '#2fb5a3')!;
    const inWt = switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller: 'claude', tab });
    expect(inWt.args.slice(0, 9)).toEqual(['-w', 'new', '-d', projectDir, '--title', 'my project\\; demo', '--suppressApplicationTitle', '--tabColor', '#2fb5a3']);
    expect(inWt.args.slice(9)).toEqual(switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller: 'claude' }).args.slice(6));
    const agy = switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller: 'agy:claude-opus-5-5-high', tab });
    expect(agy.args.slice(4, 9)).toEqual(['--title', 'my project\\; demo', '--suppressApplicationTitle', '--tabColor', '#2fb5a3']);
    const noWt = switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: null, controller: 'claude', tab });
    expect(noWt.args.slice(0, 4)).toEqual(['/d', '/c', 'start', 'Claude Code']);
  });

  it('takes no tab that terminalTab would not make, whoever calls it', () => {
    for (const tab of [{ title: '--help', color: '#2fb5a3' }, { title: 'a\nb', color: '#2fb5a3' }, { title: '', color: '#2fb5a3' }, { title: 'alpha', color: 'red' }, { title: 'alpha', color: '#2fb5a3;x' }]) {
      expect(() => switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller: 'claude', tab })).toThrow(/invalid tab/);
    }
  });

  it('a tab shows only what can be shown: no control character, no leading dash wt would take for an option', () => {
    expect(terminalTab('alpha（work）', '#e05d5d')).toEqual({ title: 'alpha（work）', color: '#e05d5d' });
    expect(terminalTab('--evil\tname\n', '#e05d5d')).toEqual({ title: 'evil name', color: '#e05d5d' });
    expect(terminalTab('x'.repeat(80), '#e05d5d')!.title).toHaveLength(60);
    // Cut by character, never between the halves of an emoji.
    expect(terminalTab('x'.repeat(59) + '😀😀', '#e05d5d')!.title).toBe('x'.repeat(59) + '😀');
    expect(terminalTab('  -  ', '#e05d5d')).toBeNull();
    expect(terminalTab(null, '#e05d5d')).toBeNull();
    expect(terminalTab('alpha', 'red')).toBeNull();
    expect(terminalTab('alpha', '#e05d5d; x')).toBeNull();
  });

  it('escapes `;` for wt in the folder and in the command that marks the controller', () => {
    const { args } = switchTerminalCommand({ system: SYSTEM, projectDir: 'C:\\work\\switch project; demo', wtPath: WT, controller: 'agy:claude-sonnet-5-5-high' });
    expect(args[3]).toBe('C:\\work\\switch project\\; demo');
    expect(args.slice(4)).toEqual(['--title', 'agy claude-sonnet-5-5-high', ...agyShell('claude-sonnet-5-5-high', '\\;')]);
  });

  it('without wt, starts a titled console window; the folder goes only to cwd', () => {
    const { file, args } = switchTerminalCommand({ system: SYSTEM, projectDir: 'C:\\work\\a;b %PATH% & calc', wtPath: null, controller: 'agy:claude-opus-5-5-high' });
    expect({ file, args }).toEqual({ file: SYSTEM.cmd, args: ['/d', '/c', 'start', 'agy claude-opus-5-5-high', ...agyShell('claude-opus-5-5-high')] });
    expect(args.join(' ')).not.toContain('work');
  });

  it.each(['agy:claude-opus;calc', 'agy:x&calc', 'agy:gpt-5-high', 'agy:', 'agy:claude-opus\n'])('refuses the unchecked controller %j before it reaches a command line', (controller) => {
    for (const wtPath of [WT, null]) {
      expect(() => switchTerminalCommand({ system: SYSTEM, projectDir, wtPath, controller: controller as ControllerId })).toThrow(/invalid controller/);
    }
  });
});

describe('switchLaunchPlan', () => {
  const projectDir = 'C:\\work\\demo';
  const base = { projectDir, execPath: 'C:\\electron.exe', exists: (p: string) => p === WT };
  const seams = { PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PIXEL_OFFICE_CLAUDE_CMD: 'echo hi', PATH: 'C:\\Apps\\WindowsApps' };
  const controller = 'agy:claude-opus-5-5-high' as const;

  it('outside isolated mode ignores every seam and starts the real terminal with agy', () => {
    expect(switchLaunchPlan({ ...base, controller, env: { ...seams, PIXEL_OFFICE_NO_WT: '1' } })).toEqual({
      ...switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller }),
      cwd: projectDir,
      env: {},
    });
  });

  it('in isolated mode hands the real agy plan to the fake terminal, untouched by the claude stand-in', () => {
    const plan = switchLaunchPlan({ ...base, controller, env: { ...seams, PIXEL_OFFICE_DATA_DIR: 'C:\\data' } });
    expect(plan).toMatchObject({ file: 'C:\\electron.exe', cwd: projectDir, env: { ELECTRON_RUN_AS_NODE: '1' } });
    expect(plan.args[0]).toBe('C:\\fake.js');
    expect(JSON.parse(plan.args[1])).toEqual({ ...switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller }), cwd: projectDir });
  });

  it('in isolated mode without the fake terminal refuses agy, so no test ever launches the real agy', () => {
    const env = { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PATH: 'C:\\Apps\\WindowsApps' };
    expect(() => switchLaunchPlan({ ...base, controller, env })).toThrow(/PIXEL_OFFICE_TERMINAL/);
    expect(switchLaunchPlan({ ...base, controller: 'claude', env })).toEqual({ ...claudeTerminal({ projectDir, wtPath: WT }), cwd: projectDir, env: {} });
  });

  it('PIXEL_OFFICE_NO_WT in isolated mode hands the fake terminal the console fallback', () => {
    const plan = switchLaunchPlan({ ...base, controller, env: { ...seams, PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_NO_WT: '1' } });
    expect(JSON.parse(plan.args[1])).toEqual({ ...switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: null, controller }), cwd: projectDir });
  });
});

describe('switchTerminalCommand with a launch choice (12/8)', () => {
  const projectDir = 'C:\\Users\\demo\\work\\my project';
  const ID = 'a0000000-0000-4000-8000-000000000004';
  const command = (controller: ControllerId, launch: SwitchLaunchChoice, wtPath: string | null = WT, cli?: string) =>
    switchTerminalCommand({ system: SYSTEM, projectDir, wtPath, controller, cli, launch }).args.at(-1);

  it('resumes an agy conversation by id, marked as the controller, with no hand-off prompt, in wt and without it', () => {
    for (const [wtPath, separator] of [[WT, '\\;'], [null, ';']] as const) {
      expect(command('agy:gemini-4-neon-high', { kind: 'resume', id: ID }, wtPath)).toBe(`$env:PIXEL_OFFICE_AGY_ROLE='controller'${separator} try { agy --model gemini-4-neon-high --conversation ${ID} } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }`);
    }
  });

  it('keeps the hand-off prompt for a new agy conversation, which is also the default', () => {
    const fresh = switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller: 'agy:claude-opus-5-5-high' });
    expect(command('agy:claude-opus-5-5-high', { kind: 'new' })).toBe(fresh.args.at(-1));
    expect(fresh.args.at(-1)).toContain(` -i '${HANDOFF_PROMPT}'`);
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

  it("starts each CLI alone for a room's 「＋」, with no hand-off prompt: nothing runs until the player types (審查第 3 點)", () => {
    const alone = (controller: ControllerId, launch: { claude?: ClaudeLaunch; codex?: CodexLaunch } = {}) =>
      switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller, launch: { kind: 'interactive' }, claude: launch.claude ?? null, codex: launch.codex ?? null }).args.at(-1);
    expect(alone('claude')).toBe('claude');
    expect(alone('claude', { claude: { model: 'opus', effort: 'high' } })).toBe('claude --model opus --effort high');
    expect(alone('agy:claude-opus-5-5-high')).toBe("$env:PIXEL_OFFICE_AGY_ROLE='controller'\\; try { agy --model claude-opus-5-5-high } finally { Remove-Item Env:PIXEL_OFFICE_AGY_ROLE -ErrorAction SilentlyContinue }");
    expect(alone('codex')).toBe('codex');
    expect(alone('codex', { codex: { effort: 'xhigh' } })).toBe('codex -c model_reasoning_effort=xhigh');
    for (const controller of ['claude', 'agy:claude-opus-5-5-high', 'codex'] as const) expect(alone(controller)).not.toContain(HANDOFF_PROMPT);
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
    switchTerminalCommand({ system: SYSTEM, projectDir, wtPath, controller: 'claude', launch, claude: launchClaude });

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
    expect(() => switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller, claude: launchClaude as ClaudeLaunch })).toThrow(/invalid Claude Code launch/);
  });

  it('switchLaunchPlan passes it on to the real plan and to the fake terminal, with the stand-in command', () => {
    const base = { projectDir, execPath: 'C:\\electron.exe', exists: (p: string) => p === WT, controller: 'claude' as const, claude: { model: 'opus', effort: 'max' } as const };
    expect(switchLaunchPlan({ ...base, env: {} }).args.at(-1)).toBe('claude --model opus --effort max');
    const env = { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PIXEL_OFFICE_CLAUDE_CMD: 'node fake-claude.js', PATH: 'C:\\Apps\\WindowsApps' };
    const plan = switchLaunchPlan({ ...base, env, launch: { kind: 'resume', id: ID } });
    expect(JSON.parse(plan.args[1]).args.at(-1)).toBe(`node fake-claude.js --model opus --effort max --resume ${ID}`);
  });
});

describe('Codex as the controller (12/9 第 4 點 L5)', () => {
  const projectDir = 'C:\\Users\\demo\\work\\my project';
  const codex = (launch: SwitchLaunchChoice, codexLaunch: CodexLaunch | null, wtPath: string | null = WT) =>
    switchTerminalCommand({ system: SYSTEM, projectDir, wtPath, controller: 'codex', launch, codex: codexLaunch });

  it('starts Codex on its own default model at the effort, with the hand-off prompt or its own picker; no -m', () => {
    for (const wtPath of [WT, null]) {
      expect(codex({ kind: 'new' }, { effort: 'xhigh' }, wtPath).args.at(-1)).toBe(`codex -c model_reasoning_effort=xhigh '${HANDOFF_PROMPT}'`);
      expect(codex({ kind: 'resume-picker' }, { effort: 'low' }, wtPath).args.at(-1)).toBe('codex -c model_reasoning_effort=low resume');
    }
    expect(codex({ kind: 'new' }, null).args.at(-1)).toMatch(/^codex '/);
    expect(codex({ kind: 'new' }, { effort: 'high' }).args.at(-1)).not.toContain(' -m ');
    expect(codex({ kind: 'new' }, null).args.slice(0, 6)).toEqual(['-w', 'new', '-d', projectDir, '--title', 'Codex ChatGPT']);
    expect(codex({ kind: 'new' }, null, null).args.slice(0, 4)).toEqual(['/d', '/c', 'start', 'Codex ChatGPT']);
  });

  it.each([
    ['codex', { kind: 'resume', id: 'a0000000-0000-4000-8000-000000000004' }, null],
    ['codex', { kind: 'continue' }, null],
    ['codex', { kind: 'new' }, { effort: 'max' }],
    ['codex', { kind: 'new' }, { effort: 'high; calc' }],
    ['claude', { kind: 'new' }, { effort: 'high' }],
  ] as const)('refuses %s with %j and %j before it reaches a command line', (controller, launch, codexLaunch) => {
    expect(() => switchTerminalCommand({ system: SYSTEM, projectDir, wtPath: WT, controller, launch: launch as SwitchLaunchChoice, codex: codexLaunch as CodexLaunch | null })).toThrow(/invalid/);
  });

  it('switchLaunchPlan hands Codex to the fake terminal in isolated mode and refuses without it', () => {
    const base = { projectDir, execPath: 'C:\\electron.exe', exists: (p: string) => p === WT, controller: 'codex' as const, codex: { effort: 'medium' } as const };
    const env = { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PIXEL_OFFICE_CLAUDE_CMD: 'node fake-claude.js', PATH: 'C:\\Apps\\WindowsApps' };
    expect(JSON.parse(switchLaunchPlan({ ...base, env }).args[1]).args.at(-1)).toMatch(/^codex -c model_reasoning_effort=medium '/);
    expect(() => switchLaunchPlan({ ...base, env: { PIXEL_OFFICE_DATA_DIR: 'C:\\data' } })).toThrow(/Codex only through PIXEL_OFFICE_TERMINAL/);
  });
});

describe('accountLaunchPlan (12/9 第 4 點 L3)', () => {
  const homeDir = 'C:\\Users\\demo';
  const NPM = 'C:\\Users\\demo\\AppData\\Roaming\\npm';
  /** An npm folder as npm fills it: each CLI as a `.ps1` beside its `.cmd` shim. */
  const onDisk = new Set([WT, `${NPM}\\codex.ps1`, `${NPM}\\codex.cmd`, `${NPM}\\claude.ps1`, `${NPM}\\claude.cmd`, 'C:\\nodejs\\npm.ps1', 'C:\\nodejs\\npm.cmd', 'C:\\bin\\agy.exe']);
  const base = { homeDir, execPath: 'C:\\electron.exe', exists: (p: string) => onDisk.has(p) };
  const env = { PATH: `C:\\Apps\\WindowsApps;${NPM};C:\\nodejs;C:\\bin`, PATHEXT: '.COM;.EXE;.BAT;.CMD;.PS1' };

  it('opens a new window in the home folder, calling the CLI by its full path, the .cmd shim before the .ps1', () => {
    const plan = accountLaunchPlan({ ...base, id: 'codex', action: 'login', env });
    expect(plan).toEqual({ ok: true, plan: { file: WT, args: ['-w', 'new', '-d', homeDir, '--title', 'codex login', ...shell(`& '${NPM}\\codex.cmd' login`)], cwd: homeDir, env: {} } });
    const command = (id: AccountId, action: AccountAction) => {
      const launch = accountLaunchPlan({ ...base, id, action, env });
      return launch.ok ? launch.plan.args.at(-1) : launch.reason;
    };
    expect(command('codex', 'install')).toBe("& 'C:\\nodejs\\npm.cmd' install -g @openai/codex");
    expect(command('claude', 'logout')).toBe(`& '${NPM}\\claude.cmd' auth logout`);
    expect(command('agy', 'login')).toBe("& 'C:\\bin\\agy.exe'");
  });

  it('carries a \' in the path as PowerShell reads it, doubled inside the single quotes (第 2 輪第 1 點)', () => {
    const dir = "C:\\Users\\O'Brien\\AppData\\Roaming\\npm";
    const exists = (p: string) => p === `${dir}\\codex.cmd`;
    const launch = accountLaunchPlan({ ...base, exists, id: 'codex', action: 'login', env: { PATH: dir } });
    expect(launch.ok && launch.plan.args.at(-1)).toBe("& 'C:\\Users\\O''Brien\\AppData\\Roaming\\npm\\codex.cmd' login");
  });

  it('says missing when PATH has no such program, and unsafe when its path holds a typographic quote, a control character or a character cmd reads', () => {
    expect(accountLaunchPlan({ ...base, id: 'grok', action: 'login', env })).toEqual({ ok: false, reason: 'missing' });
    expect(accountLaunchPlan({ ...base, id: 'codex', action: 'install', env: { PATH: NPM } })).toEqual({ ok: false, reason: 'missing' });
    for (const dir of ['C:\\100%', 'C:\\a&b', 'C:\\a\u2019b', 'C:\\a\u201cb', 'C:\\a\tb']) {
      const exists = (p: string) => p === `${dir}\\grok.exe`;
      expect(accountLaunchPlan({ ...base, exists, id: 'grok', action: 'login', env: { PATH: dir } }), dir).toEqual({ ok: false, reason: 'unsafe' });
    }
  });

  it('refuses an action the account has no command for', () => {
    expect(() => accountLaunchPlan({ ...base, id: 'agy', action: 'logout', env })).toThrow(/no logout/);
    expect(() => accountLaunchPlan({ ...base, id: 'grok', action: 'install', env })).toThrow(/no install/);
  });

  it('in isolated mode finds the CLI on PIXEL_OFFICE_PATH and goes only through the fake terminal, refusing without it', () => {
    const isolated = { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_TERMINAL: 'C:\\fake.js', PIXEL_OFFICE_NO_WT: '1', PIXEL_OFFICE_PATH: 'C:\\data\\bin', PATH: env.PATH };
    const exists = (p: string) => p === 'C:\\data\\bin\\grok.cmd';
    const launch = accountLaunchPlan({ ...base, exists, id: 'grok', action: 'login', env: isolated });
    if (!launch.ok) throw new Error(`refused: ${launch.reason}`);
    expect(launch.plan).toMatchObject({ file: 'C:\\electron.exe', env: { ELECTRON_RUN_AS_NODE: '1' } });
    expect(JSON.parse(launch.plan.args[1])).toEqual({ file: SYSTEM.cmd, args: ['/d', '/c', 'start', 'grok login', ...shell("& 'C:\\data\\bin\\grok.cmd' login")], cwd: homeDir });
    expect(accountLaunchPlan({ ...base, id: 'codex', action: 'login', env: isolated })).toEqual({ ok: false, reason: 'missing' });
    expect(() => accountLaunchPlan({ ...base, exists, id: 'grok', action: 'login', env: { PIXEL_OFFICE_DATA_DIR: 'C:\\data', PIXEL_OFFICE_PATH: 'C:\\data\\bin' } })).toThrow(/PIXEL_OFFICE_TERMINAL/);
  });
});

describe('every terminal starts cmd and PowerShell by full path (審查第 1 點)', () => {
  const projectDir = 'C:\\work\\demo';
  const system = 'C:\\WINDOWS';
  const onDisk = new Set([`${system}\\System32\\cmd.exe`, `${system}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`, WT]);
  const exists = (p: string) => onDisk.has(p);

  it.each([
    ['claude', null],
    ['codex', null],
    ['agy:gemini-4-neon-high', null],
    ['claude', WT],
    ['agy:gemini-4-neon-high', WT],
  ] as const)('%s with wt %s: no bare cmd or PowerShell, whatever runs', (controller, wt) => {
    const env = { SystemRoot: system, PATH: wt === null ? '' : 'C:\\Apps\\WindowsApps' };
    const plan = switchLaunchPlan({ projectDir, execPath: 'C:\\electron.exe', exists, env, controller });
    expect(plan.file).toBe(wt ?? `${system}\\System32\\cmd.exe`);
    expect(plan.args).toContain(`${system}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`);
    expect([plan.file, ...plan.args].filter((arg) => /^(cmd|powershell)(\.exe)?$/i.test(arg))).toEqual([]);
  });

  it('starts a full path whatever SystemRoot, LOCALAPPDATA and PATH say, relative ones and a wt in them included (第 2 輪第 4 點)', () => {
    const odd = [{}, { SystemRoot: 'Windows' }, { SystemRoot: '.', LOCALAPPDATA: 'AppData', PATH: '.;Apps;C:\\npm' }, { SystemRoot: '\\Windows', PATH: 'wt' }];
    for (const env of odd) {
      for (const controller of ['claude', 'codex', 'agy:gemini-4-neon-high'] as const) {
        const plan = switchLaunchPlan({ projectDir, execPath: 'C:\\electron.exe', exists: () => true, env, controller });
        expect(plan.file, `${controller} ${JSON.stringify(env)}`).toMatch(/^[A-Za-z]:\\/);
      }
    }
  });

  it('the model switch calls the CLI by the full path PATH gives, the .cmd shim before the .ps1, else by its bare name', () => {
    const NPM = 'C:\\npm';
    const withCodex = (p: string) => exists(p) || p === `${NPM}\\codex.cmd` || p === `${NPM}\\codex.ps1`;
    const env = { SystemRoot: system, PATH: NPM, PATHEXT: '.PS1;.CMD' };
    expect(switchLaunchPlan({ projectDir, execPath: 'x', exists: withCodex, env, controller: 'codex', codex: { effort: 'high' } }).args.at(-1)).toMatch(/^& 'C:\\npm\\codex\.cmd' -c model_reasoning_effort=high '/);
    expect(switchLaunchPlan({ projectDir, execPath: 'x', exists, env, controller: 'claude' }).args.at(-1)).toBe('claude');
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
