/** Default mode only: polls `agy usage --json` (plan 3.2). Isolated mode never constructs this, so tests never run agy. */
import { execFile } from 'node:child_process';
import { exeOnPath, linkExists } from '../../shared/system-exe.ts';

/** Resolves with agy's stdout. Injectable so tests can count calls without a real agy. */
export type AgyRunner = () => Promise<string>;

export const AGY_POLL_MS = 60_000;
const AGY_TIMEOUT_MS = 10_000;

/** agy by its full path on PATH, never a bare name the office's folder could answer (審查第 1 點). */
export const runAgyUsage = (env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = linkExists): Promise<string> =>
  new Promise((done, fail) => {
    const agy = exeOnPath('agy', env, exists);
    if (agy === null) return fail(new Error('agy is not on PATH'));
    execFile(agy, ['usage', '--json'], { timeout: AGY_TIMEOUT_MS, windowsHide: true }, (error, stdout) => (error ? fail(error) : done(stdout)));
  });

/** Runs `run` now and every `intervalMs`, skipping a turn while the last run is still going. Failures wait for the next turn. */
export function pollAgy(run: AgyRunner, intervalMs: number, onOutput: (stdout: string) => void | Promise<void>): { close(): void } {
  let running = false;
  let closed = false;
  const once = async () => {
    if (running || closed) return;
    running = true;
    try {
      const stdout = await run();
      if (!closed) await onOutput(stdout);
    } catch {
      // agy missing, slow or failing: the quota goes gray once the last reading is older than AGY_STALE_MS.
    } finally {
      running = false;
    }
  };
  void once();
  const timer = setInterval(once, intervalMs);
  return {
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}
