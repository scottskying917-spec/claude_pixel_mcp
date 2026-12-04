/** Default mode only: polls `agy usage --json` (plan 3.2). Isolated mode never constructs this, so tests never run agy. */
import { execFile } from 'node:child_process';

/** Resolves with agy's stdout. Injectable so tests can count calls without a real agy. */
export type AgyRunner = () => Promise<string>;

export const AGY_POLL_MS = 60_000;
const AGY_TIMEOUT_MS = 10_000;

export const runAgyUsage: AgyRunner = () =>
  new Promise((done, fail) => {
    execFile('agy', ['usage', '--json'], { timeout: AGY_TIMEOUT_MS, windowsHide: true }, (error, stdout) => (error ? fail(error) : done(stdout)));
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
