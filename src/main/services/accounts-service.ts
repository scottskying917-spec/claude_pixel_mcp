/**
 * The accounts window's main side (12/9 第 4 點): where each CLI is on PATH, and its login as its own status command
 * says, one command at a time with a time limit, none spending tokens. Only the window asks (every 5 seconds while it
 * is open), and a first start asks once for its default controller (L4). Nothing a command prints is kept or shown:
 * only the login state read from it. No Electron import: tests inject the runner.
 *
 * Isolated mode never runs a real CLI: PATH is `PIXEL_OFFICE_PATH` only, and a status command runs only through the
 * test's `PIXEL_OFFICE_STATUS_CMD` (a Node script given the command and its arguments); without it every login reads
 * unknown.
 *
 * Every command runs in a fixed folder (the home folder; isolated mode's data dir), never the office's own, and cmd by
 * its full path (審查第 1、2 點).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { ACCOUNTS, ACCOUNT_IDS, CMD_UNSAFE, findOnPath, lookupPath, runsThroughCmd, type AccountId, type AccountStatus, type LoginState, type StatusRun } from '../../shared/accounts.ts';
import { killTree, systemProgram } from '../../shared/system-exe.ts';

/** Long enough for a Node CLI's cold start on a slow disk; a status check never needs the network for long. */
export const STATUS_TIMEOUT_MS = 15_000;

export interface StatusRunOptions {
  timeoutMs: number;
  /** The folder it runs in. */
  cwd: string;
  /** Added to the office's environment. */
  env?: Record<string, string>;
  verbatim?: boolean;
}

/** Runs `file` with `args` (no shell), at most `timeoutMs`; never rejects. */
export type StatusRunner = (file: string, args: readonly string[], options: StatusRunOptions) => Promise<StatusRun>;

/** Past this much output on both streams together the command is ended and reads as saying nothing. */
export const OUTPUT_LIMIT = 64 * 1024;

/**
 * Runs a status command with its stdin closed at once, so one that waits for input reads EOF instead of its time
 * running out. Past the time or the output limit the whole tree is ended (an npm shim's cmd has a node under it that
 * holds the pipes) and the run answers at once, without waiting for the pipes to close.
 */
export const runStatus: StatusRunner = (file, args, { timeoutMs, cwd, env, verbatim }, kill: (pid: number) => void = killTree) =>
  new Promise((done) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    let settled = false;
    let child: ChildProcess;
    const finish = (run: StatusRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(run);
    };
    const text = (chunks: Buffer[]) => Buffer.concat(chunks).toString('utf8');
    /** Ends the tree if it still runs (a PID that already exited may be another program's), then answers. */
    const stop = (run: StatusRun) => {
      if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) kill(child.pid);
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(run);
    };
    const timer = setTimeout(() => stop({ code: null, stdout: text(stdout), stderr: text(stderr), timedOut: true }), timeoutMs);
    try {
      child = spawn(file, [...args], { cwd, windowsHide: true, windowsVerbatimArguments: verbatim, env: env && { ...process.env, ...env }, stdio: 'pipe' });
    } catch {
      finish({ code: null, stdout: '', stderr: '', timedOut: false });
      return;
    }
    const take = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > OUTPUT_LIMIT) return stop({ code: null, stdout: '', stderr: '', timedOut: false });
      into.push(chunk);
    };
    child.stdout!.on('data', take(stdout));
    child.stderr!.on('data', take(stderr));
    child.stdin!.on('error', () => undefined);
    child.stdin!.end();
    child.once('error', () => finish({ code: null, stdout: text(stdout), stderr: text(stderr), timedOut: false }));
    child.once('close', (code) => finish({ code, stdout: text(stdout), stderr: text(stderr), timedOut: false }));
  });

export interface AccountsService {
  /** Every account, checked one after another; a call while a check runs shares it. */
  check(): Promise<AccountStatus[]>;
  /** One account now (L4's start check); shares a running full check when there is one. */
  checkOne(id: AccountId): Promise<AccountStatus>;
  /** On PATH now, with its login as last checked (unknown before any check). Runs nothing but the PATH lookup. */
  known(id: AccountId): AccountStatus;
}

export interface AccountsDeps {
  env: Record<string, string | undefined>;
  /** Where every status command runs: the home folder (isolated mode: the data dir). */
  cwd: string;
  exists(path: string): boolean;
  /** Runs the fake status script in isolated mode: Electron itself, in Node mode. */
  execPath: string;
  run?: StatusRunner;
  timeoutMs?: number;
}

export function createAccountsService({ env, cwd, exists, execPath, run = runStatus, timeoutMs = STATUS_TIMEOUT_MS }: AccountsDeps): AccountsService {
  const isolated = Boolean(env.PIXEL_OFFICE_DATA_DIR);
  const fakeStatus = isolated ? env.PIXEL_OFFICE_STATUS_CMD : undefined;
  const last = new Map<AccountId, LoginState>();
  /** One command at a time, whoever asks. */
  let queue: Promise<unknown> = Promise.resolve();
  let full: Promise<AccountStatus[]> | undefined;

  const where = (id: AccountId) => {
    const { path, pathext } = lookupPath(env);
    return findOnPath(ACCOUNTS[id].command, path, pathext, exists);
  };

  /**
   * The status command for the CLI at `file`; null when isolated mode has no fake to run, or when the path of an npm
   * shim holds a character cmd would read (審查第 7 點): then the login reads unknown.
   */
  function statusCall(id: AccountId, file: string): Promise<StatusRun> | null {
    const { command, status } = ACCOUNTS[id];
    if (isolated) return fakeStatus ? run(execPath, [fakeStatus, command, ...status], { timeoutMs, cwd, env: { ELECTRON_RUN_AS_NODE: '1' } }) : null;
    if (!runsThroughCmd(file)) return run(file, status, { timeoutMs, cwd });
    if (CMD_UNSAFE.test(file)) return null;
    // An npm shim (`codex.cmd`) runs only through cmd, as Node's own shell spawn does: `/s` drops the outer quotes and
    // keeps the path's. The arguments are fixed words, never user input.
    return run(systemProgram('cmd', env), ['/d', '/s', '/c', `""${file}" ${status.join(' ')}"`], { timeoutMs, cwd, verbatim: true });
  }

  async function checkNow(id: AccountId): Promise<AccountStatus> {
    const file = where(id);
    if (file === null) {
      last.set(id, 'unknown');
      return { id, installed: false, login: 'unknown' };
    }
    const call = statusCall(id, file);
    const login = call === null ? 'unknown' : ACCOUNTS[id].read(await call);
    last.set(id, login);
    return { id, installed: true, login };
  }

  const queued = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    check() {
      full ??= queued(async () => {
        const out: AccountStatus[] = [];
        for (const id of ACCOUNT_IDS) out.push(await checkNow(id));
        return out;
      }).finally(() => (full = undefined));
      return full;
    },
    checkOne(id) {
      return full ? full.then((all) => all.find((s) => s.id === id)!) : queued(() => checkNow(id));
    },
    known(id) {
      const installed = where(id) !== null;
      return { id, installed, login: installed ? (last.get(id) ?? 'unknown') : 'unknown' };
    },
  };
}
