/**
 * Runs every verify journey (or the ones named), one after another, each with the args it needs, and prints one line
 * per journey and a total; exit 1 if any failed. `scripts/release.ts` runs it before a release, so a journey that went
 * stale fails there instead of waiting for someone to run it by hand (12/10 優化第 2 點).
 *
 *   node .claude/skills/verify-pixel-office/scripts/all.ts [<journey> ...]      (npm run verify:all)
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { JOURNEY_ARGS, type JourneyName } from './journey-args.ts';

const DRIVE = join(import.meta.dirname, 'drive.ts');
/** Far past the slowest journey (about a minute): only a driver that hangs reaches it, so a release never waits forever. */
const JOURNEY_LIMIT_MS = 10 * 60_000;

/** What one driver run printed: the verdict, its evidence dir, and the lines that say why it failed. */
export function readVerdict(code: number | null, output: string): { pass: boolean; evidence: string | null; why: string[] } {
  const lines = output.split(/\r?\n/);
  const pass = code === 0 && lines.includes('RESULT PASS');
  const evidence = lines.find((l) => l.startsWith('evidence: '))?.slice('evidence: '.length) ?? null;
  return { pass, evidence, why: pass ? [] : lines.filter((l) => /^(FAIL|ERROR)\b/.test(l)).slice(0, 5) };
}

function main(names: string[]): number {
  const unknown = names.filter((n) => !Object.hasOwn(JOURNEY_ARGS, n));
  if (unknown.length > 0) return (console.error(`unknown journey: ${unknown.join(', ')} (have: ${Object.keys(JOURNEY_ARGS).join(', ')})`), 2);
  const chosen = (names.length > 0 ? names : Object.keys(JOURNEY_ARGS)) as JourneyName[];
  const failed: string[] = [];
  for (const [i, name] of chosen.entries()) {
    const started = Date.now();
    const r = spawnSync(process.execPath, [DRIVE, 'app', '--journey', name, ...JOURNEY_ARGS[name]], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: JOURNEY_LIMIT_MS });
    const run = readVerdict(r.status, `${r.stdout ?? ''}\n${r.stderr ?? ''}`);
    // A driver stopped at the limit never tore down: `cleanup` ends the app it left and deletes its scratch dir.
    const timedOut = r.signal !== null;
    if (timedOut) spawnSync(process.execPath, [DRIVE, 'cleanup'], { encoding: 'utf8' });
    const seconds = Math.round((Date.now() - started) / 1000);
    console.log(`${run.pass ? 'PASS' : 'FAIL'}  ${i + 1}/${chosen.length} ${name}  ${seconds}s  ${run.evidence ?? '(no evidence dir)'}`);
    for (const line of run.why) console.log(`        ${line}`);
    if (!run.pass) {
      if (timedOut) console.log(`        stopped after ${JOURNEY_LIMIT_MS / 60_000} minutes; its app was cleaned up`);
      else if (run.why.length === 0) console.log(`        exit ${r.status}${r.error ? `: ${r.error.message}` : ''}`);
      failed.push(name);
    }
  }
  console.log(failed.length === 0 ? `all ${chosen.length} journeys passed` : `${failed.length} of ${chosen.length} journeys failed: ${failed.join(', ')}`);
  return failed.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
