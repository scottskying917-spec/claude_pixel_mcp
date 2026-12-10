import { describe, expect, it } from 'vitest';
import { readVerdict } from './all.ts';
import { JOURNEY_ARGS, shellLine } from './journey-args.ts';

describe('JOURNEY_ARGS', () => {
  it('prints the same command lines the skill documented before the table (12/10 優化第 2 點)', () => {
    expect(shellLine(JOURNEY_ARGS['auto-update'])).toBe(`--set 'fake-update.json={"version":"0.2.1","failDownloads":1}'`);
    expect(shellLine(JOURNEY_ARGS['model-switch'])).toBe(`--mkdir 'switch project; demo' -- --project '{tmp}/switch project; demo'`);
    expect(shellLine(JOURNEY_ARGS.idle)).toBe('--idle-ms 1500 --idle-seed 6');
    expect(shellLine(JOURNEY_ARGS.setup)).toBe(
      `--set 'home/.claude/settings.json={"model":"opus","statusLine":{"type":"command","command":"echo mine"}}' --set 'home/.gemini/config/hooks.json={}' --set 'home/.codex/hooks.json={"hooks":{"PreToolUse":[{"matcher":"Bash|PowerShell","hooks":[{"type":"command","command":"\\"C:/Python/python.exe\\" -I C:/demo/block.py","timeout":10}]}]}}'`,
    );
  });

  it('every --set with a value writes JSON', () => {
    for (const [name, args] of Object.entries(JOURNEY_ARGS)) {
      args.forEach((arg, i) => {
        if (args[i - 1] !== '--set') return;
        const value = arg.slice(arg.indexOf('=') + 1);
        if (value !== '') expect(() => JSON.parse(value), `${name}: ${arg}`).not.toThrow();
      });
    }
  });
});

describe('shellLine', () => {
  it('quotes only words a shell would split or read', () => {
    expect(shellLine(['--set', 'bin/claude.cmd=', 'a b', `it's`, '{tmp}/x'])).toBe(`--set bin/claude.cmd= 'a b' "it's" {tmp}/x`);
  });
});

describe('readVerdict', () => {
  it('passes on exit 0 with RESULT PASS, and finds the evidence dir', () => {
    expect(readVerdict(0, 'evidence: test-results/verify/x\nRESULT PASS\n')).toEqual({ pass: true, evidence: 'test-results/verify/x', why: [] });
  });

  it('fails on RESULT FAIL, a non-zero exit, or no verdict, keeping the lines that say why', () => {
    expect(readVerdict(1, 'evidence: e\nPASS  one\nFAIL  two: got 3\nERROR boom\nRESULT FAIL')).toEqual({ pass: false, evidence: 'e', why: ['FAIL  two: got 3', 'ERROR boom'] });
    expect(readVerdict(1, 'RESULT PASS').pass).toBe(false);
    expect(readVerdict(0, 'evidence: e').pass).toBe(false);
    expect(readVerdict(null, '').evidence).toBeNull();
  });
});
