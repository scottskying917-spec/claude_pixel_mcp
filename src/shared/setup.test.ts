import { describe, expect, it } from 'vitest';
import { AGY_HOOK_EVENTS, CODEX_HOOK_EVENTS, HOOK_EVENTS, agyCommandLine, codexShimText, packagedAgyHookSnippet, packagedHookSnippet } from './hook-snippet.ts';
import { codexHooksHold, inspectSetup, planInstall, planRemove, promptsSetup, setupSignature, type SetupInput, type SetupItemId } from './setup.ts';
import { encodeWrap, statuslineCommand, type StatuslineTarget } from './statusline.ts';

const EXE = 'C:\\Users\\demo\\AppData\\Local\\Programs\\Pixel Office\\Pixel Office.exe';
const OLD_EXE = 'D:\\Apps\\Pixel Office\\Pixel Office.exe';
const SCRIPT = 'C:\\Users\\demo\\AppData\\Local\\Programs\\Pixel Office\\resources\\app.asar\\dist-electron\\hook\\pixel-statusline.js';
const TARGET: StatuslineTarget = { exe: EXE, script: SCRIPT, shell: 'bash' };
const OURS = statuslineCommand(TARGET, null);

/** Someone else's hook and status line, which every write must leave exactly as they are. */
const THEIR_HOOK = { type: 'command', command: 'C:\\tools\\notify.exe', args: ['--done'] };
const THEIR_LINE = { type: 'command', command: 'python ~/.claude/statusline.py', padding: 1 };
const THEIRS = { model: 'opus', hooks: { Stop: [{ matcher: '', hooks: [THEIR_HOOK] }], UserPromptSubmit: [{ hooks: [THEIR_HOOK] }] }, statusLine: THEIR_LINE, env: { A: '1' } };

const json = (value: unknown, indent: string | number = 2) => `${JSON.stringify(value, null, indent)}\n`;
const SHIM = 'C:\\Users\\demo\\AppData\\Roaming\\claude-pixel-office\\pixel-office-codex-hook.cmd';
const input = (over: Partial<SetupInput> = {}): SetupInput => ({
  claudeSettings: null,
  claudeDir: true,
  agyHooks: null,
  agyDir: true,
  codexHooks: null,
  codexDir: false,
  codexShim: { path: SHIM, text: null },
  quotaSeen: false,
  target: TARGET,
  ...over,
});
const statusOf = (i: SetupInput) => Object.fromEntries(inspectSetup(i).map((item) => [item.id, item.status]));
const ALL: SetupItemId[] = ['hooks', 'statusline', 'agy'];

/** Installs `ids`, and returns the next input: what the files hold afterwards. */
function install(i: SetupInput, ids: readonly SetupItemId[] = ALL): SetupInput {
  const w = planInstall(i, ids);
  return { ...i, claudeSettings: w.claudeSettings ?? i.claudeSettings, agyHooks: w.agyHooks ?? i.agyHooks };
}
function remove(i: SetupInput): SetupInput {
  const w = planRemove(i);
  return { ...i, claudeSettings: w.claudeSettings ?? i.claudeSettings, agyHooks: w.agyHooks ?? i.agyHooks };
}
const settings = (i: SetupInput) => JSON.parse(i.claudeSettings as string);

describe('inspectSetup', () => {
  it('a new computer with Claude Code and agy but no settings: everything missing, and suggested', () => {
    const items = inspectSetup(input());
    expect(items.map((i) => [i.id, i.status, i.suggested, i.installable, i.removable])).toEqual([
      ['hooks', 'missing', true, true, false],
      ['statusline', 'none', true, true, false],
      ['agy', 'missing', true, true, false],
      ['codex', 'not-installed', false, false, false],
    ]);
  });

  it('no ~/.claude or no ~/.gemini: that side is not installed, and nothing is offered there', () => {
    expect(statusOf(input({ claudeDir: false, agyDir: false }))).toEqual({ hooks: 'not-installed', statusline: 'not-installed', agy: 'not-installed', codex: 'not-installed' });
    expect(inspectSetup(input({ claudeDir: false, agyDir: false })).some((i) => i.suggested || i.installable)).toBe(false);
  });

  it("someone else's status line: wrap it, unless it already records the quota, then leave it unless asked", () => {
    expect(statusOf(input({ claudeSettings: json(THEIRS) })).statusline).toBe('other');
    const fresh = inspectSetup(input({ claudeSettings: json(THEIRS), quotaSeen: true }))[1];
    expect(fresh).toMatchObject({ status: 'other-has-quota', suggested: false, installable: true });
  });

  it('a file that is not JSON is unreadable for both Claude Code items and never written', () => {
    for (const bad of ['{ "hooks": ', '[]']) {
      const i = input({ claudeSettings: bad, agyHooks: '{' });
      expect(statusOf(i), bad).toEqual({ hooks: 'unreadable', statusline: 'unreadable', agy: 'unreadable', codex: 'not-installed' });
      expect(inspectSetup(i).filter((item) => item.id !== 'codex').every((item) => item.reason), bad).toBe(true);
      expect(planInstall(i, ALL)).toEqual({});
      expect(planRemove(i)).toEqual({});
    }
  });

  it('a hooks part of the wrong shape is never touched; the status line can still be written around it', () => {
    for (const hooks of [[], { Stop: {} }]) {
      const i = input({ claudeSettings: json({ hooks }) });
      expect(statusOf(i).hooks).toBe('unreadable');
      expect(planInstall(i, ['hooks'])).toEqual({});
      expect(settings(install(i))).toEqual({ hooks, statusLine: { type: 'command', command: OURS } });
    }
  });

  it('a status line with no command string is unreadable for the status line only', () => {
    expect(statusOf(input({ claudeSettings: json({ statusLine: 'x' }) }))).toMatchObject({ hooks: 'missing', statusline: 'unreadable' });
  });

  it('an install path a shell or cmd cannot carry is unsupported, with the reason', () => {
    const items = inspectSetup(input({ target: { exe: 'C:\\100%\\$x\\Pixel Office.exe', script: SCRIPT, shell: 'bash' } }));
    expect(items.map((i) => i.status)).toEqual(['missing', 'unsupported', 'unsupported', 'not-installed']);
    expect(items[1].reason).toBe('安裝資料夾的路徑有 " $ ` \\ 這類字元，Git Bash 的狀態列寫不進去');
    expect(items[2].reason).toBe('安裝資料夾的路徑有 " 或 %，agy 的指令列寫不進去');
    expect(inspectSetup(input({ target: { ...TARGET, exe: "C:\\it's\\Pixel Office.exe", shell: 'powershell' } }))[1].reason).toBe("安裝資料夾的路徑有 ' 或彎引號，PowerShell 的狀態列寫不進去");
  });

  it('an empty or blank status line command is no status line: the office fills it in, keeping the other fields', () => {
    for (const command of ['', '   ']) {
      const i = input({ claudeSettings: json({ statusLine: { type: 'command', command, padding: 2 } }) });
      expect(inspectSetup(i)[1]).toMatchObject({ status: 'none', suggested: true, installable: true, removable: false });
      expect(settings(install(i, ['statusline'])).statusLine).toEqual({ type: 'command', command: OURS, padding: 2 });
      expect(statusOf(install(i, ['statusline'])).statusline).toBe('ours');
    }
  });

  it('only some events: partial, naming the ones missing', () => {
    const snippet = packagedHookSnippet(EXE);
    const some = json({ hooks: { Stop: snippet.hooks.Stop, PreToolUse: snippet.hooks.PreToolUse } });
    const [hooks] = inspectSetup(input({ claudeSettings: some }));
    expect(hooks).toMatchObject({ status: 'partial', suggested: true, installable: true, removable: true });
    expect(hooks.missingEvents).toEqual(HOOK_EVENTS.filter((e) => e !== 'Stop' && e !== 'PreToolUse'));
  });

  it("a source checkout's node hook is not the office's: still missing, and never touched", () => {
    const dev = { type: 'command', command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\work\\office\\dist-electron\\hook\\pixel-hook.js'], async: true, timeout: 5 };
    const i = input({ claudeSettings: json({ hooks: { Stop: [{ hooks: [dev] }] } }) });
    expect(statusOf(i).hooks).toBe('missing');
    expect(settings(install(i)).hooks.Stop).toEqual([{ hooks: [dev] }, { hooks: [packagedHookSnippet(EXE).hooks.Stop[0].hooks[0]] }]);
    expect(planRemove(install(i)).claudeSettings).toBe(i.claudeSettings);
  });
});

describe('planInstall', () => {
  it('a new computer: every event runs this exe, the status line is the office own, agy gets its block', () => {
    const after = install(input());
    expect(settings(after)).toEqual({ ...packagedHookSnippet(EXE), statusLine: { type: 'command', command: OURS } });
    expect(JSON.parse(after.agyHooks as string)).toEqual(packagedAgyHookSnippet(EXE));
    expect(statusOf(after)).toEqual({ hooks: 'installed', statusline: 'ours', agy: 'installed', codex: 'not-installed' });
    expect(inspectSetup(after).some((i) => i.suggested)).toBe(false);
  });

  it('is idempotent: a second install changes nothing, byte for byte', () => {
    for (const start of [input(), input({ claudeSettings: json(THEIRS), agyHooks: json({ mine: { Stop: [] } }) })]) {
      const once = install(start);
      expect(planInstall(once, ALL)).toEqual({});
      expect(install(once)).toEqual(once);
    }
  });

  it("adds the office's hooks next to someone else's, wraps their status line, and leaves every other key and its order", () => {
    const after = install(input({ claudeSettings: json(THEIRS) }));
    const s = settings(after);
    expect(Object.keys(s)).toEqual(['model', 'hooks', 'statusLine', 'env']);
    expect(s.model).toBe('opus');
    expect(s.env).toEqual({ A: '1' });
    expect(s.hooks.Stop).toEqual([THEIRS.hooks.Stop[0], { hooks: [packagedHookSnippet(EXE).hooks.Stop[0].hooks[0]] }]);
    expect(s.hooks.UserPromptSubmit).toEqual(THEIRS.hooks.UserPromptSubmit);
    expect(Object.keys(s.hooks)).toEqual(['Stop', 'UserPromptSubmit', ...HOOK_EVENTS.filter((e) => e !== 'Stop')]);
    expect(s.statusLine).toEqual({ type: 'command', command: statuslineCommand(TARGET, THEIR_LINE.command), padding: 1 });
    expect(s.statusLine.command).toContain(`--wrap ${encodeWrap(THEIR_LINE.command)}`);
    expect(statusOf(after).statusline).toBe('wrapped');
  });

  it('only what is checked: an unchecked item stays as it was', () => {
    const after = install(input({ claudeSettings: json(THEIRS) }), ['hooks']);
    expect(settings(after).statusLine).toEqual(THEIR_LINE);
    expect(after.agyHooks).toBeNull();
    expect(statusOf(after)).toEqual({ hooks: 'installed', statusline: 'other', agy: 'missing', codex: 'not-installed' });
  });

  it('a moved install: the old path becomes the new one in place, an event never runs the office twice, and an old wrap keeps its command', () => {
    const old = packagedHookSnippet(OLD_EXE);
    const oldLine = statuslineCommand({ ...TARGET, exe: OLD_EXE }, THEIR_LINE.command);
    const start = input({
      claudeSettings: json({ hooks: { ...old.hooks, Stop: [...old.hooks.Stop, { hooks: [packagedHookSnippet(EXE).hooks.Stop[0].hooks[0]] }], Retired: old.hooks.Stop }, statusLine: { type: 'command', command: oldLine } }),
      agyHooks: json(packagedAgyHookSnippet(OLD_EXE)),
    });
    expect(statusOf(start)).toEqual({ hooks: 'stale', statusline: 'stale', agy: 'stale', codex: 'not-installed' });
    const after = install(start);
    const s = settings(after);
    for (const event of HOOK_EVENTS) expect(s.hooks[event], event).toEqual([{ hooks: [{ type: 'command', command: EXE, args: ['--hook'], async: true, timeout: 5 }] }]);
    // An old event the office no longer uses loses the office's hook, and with nothing else in it, itself.
    expect(s.hooks.Retired).toBeUndefined();
    expect(s.statusLine.command).toBe(statuslineCommand(TARGET, THEIR_LINE.command));
    expect(JSON.parse(after.agyHooks as string)).toEqual(packagedAgyHookSnippet(EXE));
    expect(statusOf(after)).toEqual({ hooks: 'installed', statusline: 'wrapped', agy: 'installed', codex: 'not-installed' });
  });

  it("a status line written for the other shell is stale and moves to this shell's form", () => {
    const ps = { ...TARGET, shell: 'powershell' as const };
    const start = input({ claudeSettings: json({ statusLine: { type: 'command', command: statuslineCommand(TARGET, null) } }), target: ps });
    expect(statusOf(start).statusline).toBe('stale');
    expect(settings(install(start)).statusLine.command).toBe(statuslineCommand(ps, null));
  });

  it('fills in the events a partial install lacks, keeping the ones there', () => {
    const snippet = packagedHookSnippet(EXE);
    const after = install(input({ claudeSettings: json({ hooks: { Stop: snippet.hooks.Stop } }) }), ['hooks']);
    expect(settings(after)).toEqual({ hooks: { Stop: snippet.hooks.Stop, ...Object.fromEntries(HOOK_EVENTS.filter((e) => e !== 'Stop').map((e) => [e, snippet.hooks[e]])) } });
  });

  it("keeps the file's indent, CRLF line endings and byte order mark", () => {
    const text = `\uFEFF${JSON.stringify({ model: 'opus' }, null, '\t').replaceAll('\n', '\r\n')}\r\n`;
    const out = planInstall(input({ claudeSettings: text }), ['hooks']).claudeSettings!;
    expect(out.startsWith('\uFEFF{\r\n\t"model": "opus",\r\n\t"hooks": {\r\n\t\t"SessionStart"')).toBe(true);
    expect(out.endsWith('}\r\n')).toBe(true);
    expect(out.replaceAll('\r\n', '')).not.toContain('\n');
    const four = planInstall(input({ agyHooks: json({ mine: {} }, 4) }), ['agy']).agyHooks!;
    expect(four.startsWith('{\n    "mine": {},\n    "pixel-office": {\n        "PreInvocation"')).toBe(true);
  });

  it('keeps a one-line file on one line, and a missing final newline missing: install then remove gives back the same bytes', () => {
    const text = '{"model":"opus","statusLine":{"type":"command","command":"echo mine"}}';
    const installed = planInstall(input({ claudeSettings: text }), ['hooks', 'statusline']).claudeSettings!;
    expect(installed).not.toContain('\n');
    expect(JSON.parse(installed).hooks.Stop).toHaveLength(1);
    expect(planRemove(input({ claudeSettings: installed })).claudeSettings).toBe(text);
    // An empty object says nothing about style: it is filled in with two spaces.
    expect(planInstall(input({ agyHooks: '{}' }), ['agy']).agyHooks!.startsWith('{\n  "pixel-office"')).toBe(true);
  });

  it('agy: adds the block after the others, or replaces it where it is, never touching another block', () => {
    const mine = { PreToolUse: [{ matcher: 'run', hooks: [{ type: 'command', command: 'x', timeout: 3 }] }] };
    const fresh = JSON.parse(install(input({ agyHooks: json({ mine }) }), ['agy']).agyHooks as string);
    expect(Object.keys(fresh)).toEqual(['mine', 'pixel-office']);
    expect(fresh.mine).toEqual(mine);
    const moved = JSON.parse(install(input({ agyHooks: json({ 'pixel-office': { Stop: [] }, mine }) }), ['agy']).agyHooks as string);
    expect(Object.keys(moved)).toEqual(['pixel-office', 'mine']);
    expect(moved['pixel-office']).toEqual(packagedAgyHookSnippet(EXE)['pixel-office']);
  });

  it('agy: a block the user turned off is disabled, not suggested; an install only moves its commands and keeps it off', () => {
    const old = packagedAgyHookSnippet(OLD_EXE)['pixel-office'];
    const off = { 'pixel-office': { enabled: false, ...old }, mine: {} };
    const [, , agy] = inspectSetup(input({ agyHooks: json(off) }));
    expect(agy).toMatchObject({ status: 'disabled', suggested: false, installable: true, removable: true });
    expect(promptsSetup([agy], null)).toBe(false);
    const after = JSON.parse(install(input({ agyHooks: json(off) }), ['agy']).agyHooks as string);
    expect(after).toEqual({ 'pixel-office': { enabled: false, ...packagedAgyHookSnippet(EXE)['pixel-office'] }, mine: {} });
    expect(statusOf(input({ agyHooks: json(after) })).agy).toBe('disabled');
    // Already pointing here: checking it changes nothing.
    expect(planInstall(input({ agyHooks: json(after) }), ['agy'])).toEqual({});
  });

  it('agy: only the hook commands decide stale; a reinstall replaces the commands and keeps every other key', () => {
    const now = agyCommandLine(EXE, ['--hook']);
    const custom = { enabled: true, note: 'mine', PreInvocation: [{ type: 'command', command: now, timeout: 9 }], PreToolUse: [{ matcher: 'run_*', hooks: [{ type: 'command', command: now, timeout: 5 }] }], PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: now, timeout: 5 }] }], Stop: [{ type: 'command', command: now, timeout: 5 }] };
    // Its own timeout, matcher and keys: still installed, and an install writes nothing.
    expect(statusOf(input({ agyHooks: json({ 'pixel-office': custom }) })).agy).toBe('installed');
    expect(planInstall(input({ agyHooks: json({ 'pixel-office': custom }) }), ['agy'])).toEqual({});
    const moved = JSON.parse(JSON.stringify(custom).replaceAll(JSON.stringify(now).slice(1, -1), JSON.stringify(agyCommandLine(OLD_EXE, ['--hook'])).slice(1, -1)));
    const i = input({ agyHooks: json({ 'pixel-office': moved }) });
    expect(statusOf(i).agy).toBe('stale');
    const after = JSON.parse(install(i, ['agy']).agyHooks as string);
    expect(after['pixel-office']).toEqual(custom);
    expect(Object.keys(after['pixel-office'])).toEqual(Object.keys(custom));
    // An office event with no hook gets this install's entry.
    const { Stop: _stop, ...noStop } = custom;
    const filled = JSON.parse(install(input({ agyHooks: json({ 'pixel-office': noStop }) }), ['agy']).agyHooks as string)['pixel-office'];
    expect(statusOf(input({ agyHooks: json({ 'pixel-office': noStop }) })).agy).toBe('stale');
    expect(filled.Stop).toEqual(packagedAgyHookSnippet(EXE)['pixel-office'].Stop);
    for (const event of AGY_HOOK_EVENTS) expect(filled[event], event).toBeDefined();
  });

  it('never installs an unsupported or not-installed item', () => {
    expect(planInstall(input({ claudeDir: false, agyDir: false }), ALL)).toEqual({});
    expect(planInstall(input({ target: { ...TARGET, exe: 'C:\\x"\\Pixel Office.exe' } }), ['agy', 'statusline'])).toEqual({});
  });
});

describe('planRemove', () => {
  it("takes the office out and leaves exactly what was there before: someone else's hooks, status line and keys", () => {
    for (const before of [json(THEIRS), json({ model: 'opus' }), json({ hooks: { Stop: [{ hooks: [] }], WorktreeCreate: [] }, statusLine: THEIR_LINE }), json(THEIRS, '\t').replaceAll('\n', '\r\n')]) {
      const start = input({ claudeSettings: before, agyHooks: json({ mine: { Stop: [] } }) });
      const back = remove(install(start));
      expect(back.claudeSettings).toBe(before);
      expect(back.agyHooks).toBe(start.agyHooks);
    }
  });

  it('a settings file the office created ends as an empty object, and agy hooks.json as {}', () => {
    const back = remove(install(input()));
    expect(back.claudeSettings).toBe('{}\n');
    expect(back.agyHooks).toBe('{}\n');
  });

  it('takes out an old install too, and unwraps its status line', () => {
    const oldTarget = { ...TARGET, exe: OLD_EXE };
    const start = input({ claudeSettings: json({ ...packagedHookSnippet(OLD_EXE), statusLine: { ...THEIR_LINE, command: statuslineCommand(oldTarget, THEIR_LINE.command) } }), agyHooks: json(packagedAgyHookSnippet(OLD_EXE)) });
    const back = remove(start);
    expect(settings(back)).toEqual({ statusLine: THEIR_LINE });
    expect(JSON.parse(back.agyHooks as string)).toEqual({});
  });

  it('keeps a group that holds someone else hook next to the office one, without the office one', () => {
    const office = packagedHookSnippet(EXE).hooks.Stop[0].hooks[0];
    const start = input({ claudeSettings: json({ hooks: { Stop: [{ matcher: '', hooks: [THEIR_HOOK, office] }] } }) });
    expect(settings(remove(start))).toEqual({ hooks: { Stop: [{ matcher: '', hooks: [THEIR_HOOK] }] } });
  });

  it('takes the office out even when this install could not write it now: a path its shell rejects, or another shell', () => {
    const installed = install(input());
    const blocked = [
      { ...TARGET, exe: 'C:\\Pixel $Office\\Pixel Office.exe' },
      { ...TARGET, exe: "C:\\it's\\Pixel Office.exe", shell: 'powershell' as const },
      { ...TARGET, exe: 'C:\\100%\\Pixel Office.exe', shell: 'powershell' as const },
      { ...TARGET, shell: 'powershell' as const },
    ];
    for (const target of blocked) {
      const i = { ...installed, target };
      const items = inspectSetup(i);
      expect(items.filter((item) => item.id !== 'codex').every((item) => item.removable), JSON.stringify(target)).toBe(true);
      const back = remove(i);
      expect([back.claudeSettings, back.agyHooks], JSON.stringify(target)).toEqual(['{}\n', '{}\n']);
    }
    // A wrapped line written for another shell gives back the user's own.
    const wrapped = install(input({ claudeSettings: json({ statusLine: THEIR_LINE }) }), ['statusline']);
    expect(settings(remove({ ...wrapped, target: { ...TARGET, exe: 'C:\\$\\Pixel Office.exe' } }))).toEqual({ statusLine: THEIR_LINE });
  });

  it('changes nothing where the office is not, and never creates a file', () => {
    expect(planRemove(input())).toEqual({});
    expect(planRemove(input({ claudeSettings: json(THEIRS), agyHooks: json({ mine: {} }) }))).toEqual({});
  });
});

describe('promptsSetup', () => {
  it("someone else's status line never opens the window by itself, quota or not; it is still checked when opened", () => {
    const hooked = install(input({ claudeSettings: json(THEIRS) }), ['hooks', 'agy']);
    for (const quotaSeen of [false, true]) {
      const items = inspectSetup({ ...hooked, quotaSeen });
      expect(items.map((i) => i.status)).toEqual(['installed', quotaSeen ? 'other-has-quota' : 'other', 'installed', 'not-installed']);
      expect(promptsSetup(items, null)).toBe(false);
    }
    expect(inspectSetup(hooked)[1].suggested).toBe(true);
  });

  it('a quota that comes and goes is one state: closing the window on one never reopens it on the other', () => {
    const base = input({ claudeSettings: json(THEIRS) });
    const seen = inspectSetup({ ...base, quotaSeen: true });
    const unseen = inspectSetup(base);
    expect(setupSignature(seen)).toBe(setupSignature(unseen));
    expect(setupSignature(seen)).toBe('hooks:missing,statusline:other,agy:missing,codex:not-installed');
    expect(promptsSetup(unseen, setupSignature(seen))).toBe(false);
    expect(promptsSetup(seen, setupSignature(unseen))).toBe(false);
  });

  it('opens by itself while something is suggested, until closed on that same state; a change opens it again', () => {
    const items = inspectSetup(input());
    expect(promptsSetup(items, null)).toBe(true);
    expect(setupSignature(items)).toBe('hooks:missing,statusline:none,agy:missing,codex:not-installed');
    expect(promptsSetup(items, setupSignature(items))).toBe(false);
    const moved = inspectSetup(input({ claudeSettings: json(packagedHookSnippet(OLD_EXE)) }));
    expect(promptsSetup(moved, setupSignature(items))).toBe(true);
    expect(promptsSetup(inspectSetup(install(input())), null)).toBe(false);
    expect(promptsSetup(inspectSetup(input({ claudeDir: false, agyDir: false })), null)).toBe(false);
  });
});

describe('Codex hook (12/10 第 6 點)', () => {
  /** Shaped like a real user's file: Codex's import of a Claude Code PreToolUse hook. */
  const USERS_TEXT = `${JSON.stringify(
    { hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `"C:/Python/python.exe" -I 'C:\\Users\\demo\\.codex\\hooks\\block.py'`, timeout: 10 }] }] } },
    null,
    2,
  )}\n`;
  const SHIM_TEXT = codexShimText(EXE);
  const codex = (over: Partial<SetupInput> = {}) => input({ claudeDir: false, agyDir: false, codexDir: true, codexHooks: USERS_TEXT, ...over });
  const codexItemOf = (i: SetupInput) => inspectSetup(i).find((item) => item.id === 'codex')!;
  /** Installs Codex, and returns the next input with what the files hold afterwards. */
  function installCodex(i: SetupInput): SetupInput {
    const w = planInstall(i, ['codex']);
    return { ...i, codexHooks: w.codexHooks ?? i.codexHooks, codexShim: { ...i.codexShim, text: w.codexShim === undefined ? i.codexShim.text : w.codexShim } };
  }
  function removeCodex(i: SetupInput): SetupInput {
    const w = planRemove(i);
    return { ...i, codexHooks: w.codexHooks ?? i.codexHooks, codexShim: { ...i.codexShim, text: w.codexShim === undefined ? i.codexShim.text : w.codexShim } };
  }
  const hooksOf = (i: SetupInput) => JSON.parse(i.codexHooks as string).hooks;
  const ours = (event: string, command = SHIM) =>
    event === 'SessionEnd'
      ? { hooks: [{ type: 'command', command, timeout: 3 }] }
      : ['PreToolUse', 'PostToolUse', 'PermissionRequest'].includes(event)
        ? { matcher: '.*', hooks: [{ type: 'command', command, timeout: 5, async: true }] }
        : { hooks: [{ type: 'command', command, timeout: 5, async: true }] };

  it('no Codex folder: not installed, nothing offered; with one and no office hook: missing and checked', () => {
    expect(codexItemOf(input())).toMatchObject({ status: 'not-installed', installable: false, suggested: false, removable: false });
    expect(codexItemOf(codex())).toMatchObject({ status: 'missing', installable: true, suggested: true, removable: false });
    expect(codexItemOf(codex({ codexHooks: null })).status).toBe('missing');
  });

  it("install: the shim runs this exe with --hook --codex in CRLF, and every event runs the shim's bare path; the user's entry, its event and the key order stay", () => {
    expect(SHIM_TEXT).toBe(`@"${EXE}" --hook --codex\r\n`);
    const after = installCodex(codex());
    expect(after.codexShim.text).toBe(SHIM_TEXT);
    const hooks = hooksOf(after);
    expect(Object.keys(hooks)).toEqual(['PreToolUse', ...CODEX_HOOK_EVENTS.filter((e) => e !== 'PreToolUse')]);
    expect(hooks.PreToolUse).toEqual([JSON.parse(USERS_TEXT).hooks.PreToolUse[0], ours('PreToolUse')]);
    for (const event of CODEX_HOOK_EVENTS.filter((e) => e !== 'PreToolUse')) expect(hooks[event], event).toEqual([ours(event)]);
    expect(codexItemOf(after)).toMatchObject({ status: 'installed', suggested: false, removable: true });
    // Nothing else is planned for an item that was not asked for.
    expect(planInstall(codex(), ['hooks', 'agy'])).toEqual({});
  });

  it('is idempotent, and a remove gives back the user file byte for byte and deletes the shim', () => {
    const after = installCodex(codex());
    expect(planInstall(after, ['codex'])).toEqual({});
    const back = removeCodex(after);
    expect(back.codexHooks).toBe(USERS_TEXT);
    expect(back.codexShim.text).toBeNull();
    expect(codexItemOf(back).status).toBe('missing');
    // A file the office created ends as {}.
    expect(removeCodex(installCodex(codex({ codexHooks: null }))).codexHooks).toBe('{}\n');
  });

  it('some events only: partial, not checked; an install fills in the rest', () => {
    const some = codex({ codexHooks: json({ hooks: { Stop: [ours('Stop')] } }), codexShim: { path: SHIM, text: SHIM_TEXT } });
    expect(codexItemOf(some)).toMatchObject({ status: 'partial', suggested: false, installable: true, missingEvents: CODEX_HOOK_EVENTS.filter((e) => e !== 'Stop') });
    expect(codexItemOf(installCodex(some)).status).toBe('installed');
  });

  it('stale: a hook that runs another shim, a shim gone, or a shim that runs another exe; an install moves each in place', () => {
    const installed = installCodex(codex());
    const otherShim = 'D:\\Other\\pixel-office-codex-hook.cmd';
    const moved = { ...installed, codexHooks: (installed.codexHooks as string).replaceAll(JSON.stringify(SHIM).slice(1, -1), JSON.stringify(otherShim).slice(1, -1)) };
    expect(codexItemOf(moved)).toMatchObject({ status: 'stale', suggested: true });
    expect(hooksOf(installCodex(moved))).toEqual(hooksOf(installed));
    const gone = { ...installed, codexShim: { path: SHIM, text: null } };
    expect(codexItemOf(gone).status).toBe('stale');
    expect(planInstall(gone, ['codex'])).toEqual({ codexShim: SHIM_TEXT });
    const oldExe = { ...installed, codexShim: { path: SHIM, text: codexShimText(OLD_EXE) } };
    expect(codexItemOf(oldExe).status).toBe('stale');
    expect(planInstall(oldExe, ['codex'])).toEqual({ codexShim: SHIM_TEXT });
  });

  it("knows its own hook by the office shim's name or an office exe run with --hook --codex, and never touches another (F1)", () => {
    const byHand = codex({ codexHooks: json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `"${OLD_EXE}" --hook --codex` }] }] } }) });
    expect(codexItemOf(byHand).status).toBe('stale');
    expect(removeCodex(byHand).codexHooks).toBe('{}\n');
    const quoted = codex({ codexHooks: json({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `"${SHIM}"` }] }] } }) });
    expect(codexItemOf(quoted).status).not.toBe('missing');
    // A user's own hooks: another codex-hook.cmd, a name that only starts like the office's, --hook --codex from another program.
    const users = [
      { type: 'command', command: 'C:\\tools\\codex-hook.cmd' },
      { type: 'command', command: 'C:\\tools\\pixel-office-codex-hook.cmd.bak' },
      { type: 'command', command: 'C:\\tools\\my-pixel-office-codex-hook.cmd' },
      { type: 'command', command: '"C:\\tools\\notify.exe" --hook --codex' },
      { type: 'command', command: `"${OLD_EXE}" --hook --codex --verbose` },
      { type: 'command', command: 'notify --hook' },
    ];
    const text = json({ hooks: { Stop: [{ hooks: users }] } });
    const theirs = codex({ codexHooks: text });
    expect(codexItemOf(theirs).status).toBe('missing');
    expect(planRemove(theirs)).toEqual({});
    const after = installCodex(theirs);
    expect(hooksOf(after).Stop).toEqual([{ hooks: users }, ours('Stop')]);
    expect(codexItemOf(after).status).toBe('installed');
    expect(removeCodex(after).codexHooks).toBe(text);
  });

  it('a remove deletes the shim only once no hook is left to run it (F2)', () => {
    const shim = { path: SHIM, text: SHIM_TEXT };
    expect(planRemove(codex({ codexShim: shim })).codexShim).toBeNull();
    expect(planRemove(codex({ codexDir: false, codexHooks: null, codexShim: shim })).codexShim).toBeNull();
    for (const bad of ['{ "hooks": ', json({ hooks: { Stop: {} } }), { error: 'EACCES' }]) {
      expect(planRemove(codex({ codexHooks: bad, codexShim: shim })), JSON.stringify(bad)).toEqual({});
    }
    expect(codexHooksHold(null)).toBe('none');
    expect(codexHooksHold(USERS_TEXT)).toBe('none');
    expect(codexHooksHold(installCodex(codex()).codexHooks)).toBe('office');
    expect(codexHooksHold('{ "hooks": ')).toBe('unknown');
    expect(codexHooksHold({ error: 'EBUSY' })).toBe('unknown');
  });

  it('unsupported: a shim path outside the allowlist, or an exe path with " or % or a non-ASCII letter; still removable (F3, F4)', () => {
    const shimIn = (folder: string) => `C:\\Users\\${folder}\\pixel-office-codex-hook.cmd`;
    for (const folder of ['Demo User', "o'neil", 'a$b', 'a;b', 'a,b', 'a=b', 'a`b', 'a{b}', 'a&b', '(x)', '100%', 'hi!', 'a^b', 'a|b', 'a<b>', 'a"b']) {
      const path = shimIn(folder);
      const item = codexItemOf(codex({ codexShim: { path, text: null } }));
      expect(item, path).toMatchObject({ status: 'unsupported', installable: false, suggested: false, removable: false });
      expect(item.reason, path).toBe('辦公室資料夾的路徑只能有英文字母、數字、. _ - 和中文這類文字；有空格或其他符號時，Codex 的 hook 指令不能加引號，所以裝不了');
      expect(planInstall(codex({ codexShim: { path, text: null } }), ['codex']), path).toEqual({});
    }
    // A share or a relative path has no drive.
    for (const path of ['\\\\server\\share\\pixel-office-codex-hook.cmd', 'pixel-office-codex-hook.cmd']) expect(codexItemOf(codex({ codexShim: { path, text: null } })).status, path).toBe('unsupported');
    // Non-ASCII letters reach cmd and PowerShell as UTF-16: allowed.
    for (const folder of ['小明', 'José', 'demo.user_1-2']) expect(codexItemOf(codex({ codexShim: { path: shimIn(folder), text: null } })).status, folder).toBe('missing');
    expect(codexItemOf(codex({ target: { ...TARGET, exe: 'C:\\100%\\Pixel Office.exe' } })).reason).toContain('Codex 的 hook 轉接檔寫不進去');
    // cmd reads the shim in the OEM code page: the exe's path stays ASCII.
    for (const exe of ['C:\\Users\\小明\\AppData\\Local\\Programs\\Pixel Office\\Pixel Office.exe', 'C:\\Programs\\José\\Pixel Office.exe']) {
      const item = codexItemOf(codex({ target: { ...TARGET, exe } }));
      expect(item, exe).toMatchObject({ status: 'unsupported', installable: false });
      expect(item.reason).toBe('安裝資料夾的路徑有非英文的字元，Codex 的 hook 轉接檔用 cmd 讀會讀錯：請把 Pixel Office 裝到路徑只有英文字母和數字的資料夾');
    }
    expect(/^[\x00-\x7F]*$/.test(installCodex(codex()).codexShim.text as string)).toBe(true);
    const installed = installCodex(codex());
    const blocked = { ...installed, codexShim: { path: 'C:\\Demo User\\pixel-office-codex-hook.cmd', text: SHIM_TEXT } };
    expect(codexItemOf(blocked)).toMatchObject({ status: 'unsupported', removable: true });
    expect(removeCodex(blocked).codexHooks).toBe(USERS_TEXT);
  });

  it('unreadable: not JSON, or an event that is not a list; never written', () => {
    for (const bad of ['{ "hooks": ', '[]', json({ hooks: { Stop: {} } }), json({ hooks: [] })]) {
      const i = codex({ codexHooks: bad });
      expect(codexItemOf(i), bad).toMatchObject({ status: 'unreadable', installable: false });
      expect(codexItemOf(i).reason, bad).not.toBeNull();
      expect(planInstall(i, ['codex']), bad).toEqual({});
      expect(planRemove(i).codexHooks, bad).toBeUndefined();
    }
    expect(codexItemOf(codex({ codexHooks: { error: 'EACCES' } })).reason).toBe('讀取失敗 EACCES');
  });
});

