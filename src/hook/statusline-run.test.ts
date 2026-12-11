import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DriftFinding } from '../shared/drift.ts';
import { parseDriftLog } from '../shared/drift.ts';
import { parseStatusline } from '../shared/formats.ts';
import { encodeWrap, findGitBash } from '../shared/statusline.ts';
import { killTree } from '../shared/system-exe.ts';
import { runShell, runStatusline, statuslineStatePath, writeTextAtomicSync, type StatuslineContext } from './statusline-run.ts';

const ENTRY = resolve(import.meta.dirname, 'pixel-statusline.ts');
const NOW = new Date('2026-12-10T02:00:00Z');
const STDIN = JSON.stringify({
  model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
  rate_limits: { five_hour: { used_percentage: 24, resets_at: 1796321400 }, seven_day: { used_percentage: 41, resets_at: 1796472000 } },
});

let dir: string;
let data: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-statusline-'));
  data = join(dir, 'data');
  mkdirSync(data);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * A time limit for runs of `shell` here: three times what one start and exit took, and never under 1.5 s. Measured
 * by a run first, which also pays a cold start (seconds on GitHub's runners), so the timed runs test the same anywhere.
 */
async function limitFor(shell: 'powershell' | 'bash'): Promise<number> {
  const start = Date.now();
  await runShell(shell, 'exit 0', '', process.env, { timeoutMs: 60_000 });
  return Math.max(1_500, 3 * (Date.now() - start));
}

/** A run on the isolated data dir; the shell only records what it was asked. */
async function run(args: string[], over: Partial<StatuslineContext> = {}) {
  const calls: { shell: string; command: string; input: string; env: NodeJS.ProcessEnv }[] = [];
  const drift: DriftFinding[] = [];
  const out = await runStatusline({
    args,
    stdin: STDIN,
    env: { PIXEL_OFFICE_DATA_DIR: data, ELECTRON_RUN_AS_NODE: '1', KEEP: 'yes' },
    platform: 'win32',
    homeDir: join(dir, 'home'),
    now: NOW,
    runShell: async (shell, command, input, env) => {
      calls.push({ shell, command, input, env });
      return { stdout: Buffer.from('theirs\n'), status: 3 };
    },
    writeFile: writeTextAtomicSync,
    recordDrift: (findings) => void drift.push(...findings),
    ...over,
  });
  return { ...out, text: out.stdout.toString('utf8'), calls, drift };
}
const stateFile = () => join(data, 'statusline-state.json');

describe('runStatusline', () => {
  it("prints the office's line and records the quota where the office reads it", async () => {
    const r = await run([]);
    expect(r).toMatchObject({ code: 0, text: 'Opus 5.5 | 5h 24% | 7d 41%\n', calls: [] });
    expect(parseStatusline(readFileSync(stateFile(), 'utf8'))).toEqual({ updated_at: NOW.toISOString(), model: 'Opus 5.5', rate_limits: JSON.parse(STDIN).rate_limits, writer: 'pixel-office' });
  });

  it('a wrapped status line gets the same stdin and the env without ELECTRON_RUN_AS_NODE; its output and exit code pass on', async () => {
    const r = await run(['--shell', 'bash', '--wrap', encodeWrap('python "a b.py"')]);
    expect(r).toMatchObject({ code: 3, text: 'theirs\n' });
    expect(r.calls).toEqual([{ shell: 'bash', command: 'python "a b.py"', input: STDIN, env: { PIXEL_OFFICE_DATA_DIR: data, KEEP: 'yes' } }]);
    expect(existsSync(stateFile())).toBe(true);
  });

  it('a shell that cannot start is a failed status line: nothing printed, exit 1', async () => {
    expect(await run(['--shell', 'powershell', '--wrap', encodeWrap('x')], { runShell: async () => null })).toMatchObject({ code: 1, text: '' });
  });

  it('stdin with no quota records nothing and still prints; arguments it does not know print nothing', async () => {
    expect(await run([], { stdin: 'not json' })).toMatchObject({ code: 0, text: 'Claude Code\n' });
    expect(existsSync(stateFile())).toBe(false);
    expect(await run(['--nope'])).toMatchObject({ code: 2, text: '' });
  });

  it('says nothing of an input it reads whole, and names what it could not read of another (12/11)', async () => {
    expect((await run([])).drift).toEqual([]);
    expect((await run([], { stdin: '{"x":1}' })).drift).toEqual([]);
    expect((await run([], { stdin: 'not json' })).drift).toMatchObject([{ source: 'statusline', kind: 'unreadable' }]);
    const renamed = JSON.stringify({ version: '2.2.0', model: { display_name: 'Opus 5.5' }, rate_limits: { five_hour: { utilization: 24, resets_at: 1796321400 } } });
    const r = await run([], { stdin: renamed });
    expect(r.drift).toEqual([{ source: 'statusline', kind: 'missing-field', event: null, field: 'rate_limits.five_hour', keys: ['model', 'rate_limits', 'version'], version: '2.2.0' }]);
    // The line itself still prints, without the window it could not read.
    expect(r).toMatchObject({ code: 0, text: 'Opus 5.5\n' });
  });

  it('leaves its drift line before a wrapped status line runs, so a slow one cannot lose it', async () => {
    const order: string[] = [];
    await run(['--shell', 'bash', '--wrap', encodeWrap('x')], {
      stdin: 'not json',
      recordDrift: (findings) => void order.push(`drift ${findings.length}`),
      runShell: async () => {
        order.push('shell');
        return { stdout: Buffer.alloc(0), status: 0 };
      },
    });
    expect(order).toEqual(['drift 1', 'shell']);
  });

  it('a file it cannot write loses the reading, never the line', async () => {
    expect(await run([], { writeFile: () => { throw new Error('EBUSY'); } })).toMatchObject({ code: 0, text: 'Opus 5.5 | 5h 24% | 7d 41%\n' });
  });

  it("writes the user's ~/.claude/statusline-state.json in default mode, the data dir's in isolated mode", () => {
    expect(statuslineStatePath({ env: {}, platform: 'win32', homeDir: 'C:\\Users\\demo' })).toBe(join('C:\\Users\\demo', '.claude', 'statusline-state.json'));
    expect(statuslineStatePath({ env: { PIXEL_OFFICE_DATA_DIR: data }, platform: 'win32', homeDir: 'C:\\Users\\demo' })).toBe(stateFile());
  });
});

describe('runShell', () => {
  it('a wrapped status line past its time ends with everything it started, and the run returns what it printed', async () => {
    const limit = await limitFor('powershell');
    const killed: number[] = [];
    const start = Date.now();
    // PowerShell starts node, which holds the run's stdout: ending PowerShell alone would leave the run waiting 5 minutes.
    const command = `Write-Output 'started'; & '${process.execPath}' -e 'setTimeout(() => {}, 300000)'`;
    const r = await runShell('powershell', command, '', process.env, {
      timeoutMs: limit,
      kill: (pid) => {
        killed.push(pid);
        killTree(pid);
      },
    });
    expect(killed).toHaveLength(1);
    expect(Date.now() - start).toBeLessThan(limit + 8_500);
    expect(r?.status).not.toBe(0);
    expect(r?.stdout.toString('utf8')).toContain('started');
  }, 240_000);

  it.skipIf(findGitBash(process.env, existsSync) === null)('a shell that exited, leaving a program in the background that holds stdout, is never killed: its PID may be another program by then', async () => {
    const limit = await limitFor('bash');
    const hold = Math.ceil(limit / 1_000) + 6;
    const killed: number[] = [];
    const start = Date.now();
    // Bash exits at once with 5; the sleep it left in the background holds its stdout for 6 s past the limit.
    const r = await runShell('bash', `echo early; sleep ${hold} & exit 5`, '', process.env, { timeoutMs: limit, kill: (pid) => killed.push(pid) });
    expect(killed).toEqual([]);
    expect(Date.now() - start).toBeLessThan(limit + 4_500);
    expect([r?.status, r?.stdout.toString('utf8').trim()]).toEqual([5, 'early']);
  }, 240_000);

  it('a status line that ends in time is never killed', async () => {
    const killed: number[] = [];
    const r = await runShell('powershell', "Write-Output 'mine'; exit 4", '', process.env, { timeoutMs: 15_000, kill: (pid) => killed.push(pid) });
    expect([r?.status, r?.stdout.toString('utf8').trim(), killed]).toEqual([4, 'mine', []]);
  }, 20_000);
});

describe('pixel-statusline (the script Claude Code runs)', () => {
  const entry = (args: string[], input = STDIN) => spawnSync(process.execPath, [ENTRY, ...args], { input, env: { ...process.env, PIXEL_OFFICE_DATA_DIR: data }, encoding: 'utf8', timeout: 20_000 });

  it('prints exactly the line, nothing before it, and records the quota', () => {
    const r = entry([]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe('Opus 5.5 | 5h 24% | 7d 41%\n');
    expect(parseStatusline(readFileSync(stateFile(), 'utf8')).rate_limits.seven_day?.used_percentage).toBe(41);
  });

  it('an input it cannot read whole leaves a line in the data dir drift.jsonl, and still prints; a whole one leaves none', () => {
    expect(existsSync(join(data, 'drift.jsonl'))).toBe(false);
    const r = entry([], JSON.stringify({ model: { id: 'claude-opus-5-5' }, rate_limits: { seven_day: { used_percentage: 41 } } }));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe('Claude Code\n');
    expect(parseDriftLog(readFileSync(join(data, 'drift.jsonl'), 'utf8')).map((d) => `${d.source} ${d.kind} ${d.field}`)).toEqual(['statusline missing-field rate_limits.seven_day', 'statusline missing-field model.display_name']);
  });

  it.skipIf(findGitBash(process.env, existsSync) === null)('runs a wrapped command in Git Bash: stdin in, stdout and exit code out', () => {
    const r = entry(['--shell', 'bash', '--wrap', encodeWrap('cat; echo " $((1+2))"; exit 7')], '{"x":1}');
    expect(r.status).toBe(7);
    expect(r.stdout).toBe('{"x":1} 3\n');
  });

  it('runs a wrapped command in PowerShell', () => {
    const r = entry(['--shell', 'powershell', '--wrap', encodeWrap("Write-Output ('a' + 'b'); exit 4")]);
    expect(r.status).toBe(4);
    expect(r.stdout.trim()).toBe('ab');
  });
});
