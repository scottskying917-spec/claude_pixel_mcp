/**
 * Claude Code SessionStart hook: readies a Claude Code cloud session (Linux, as root, no display) to build, test and
 * drive the office. It does nothing anywhere else, so on the owner's Windows machine it exits at once.
 *
 * Every step is idempotent. The install runs only when package.json, package-lock.json or this file changed since the
 * last install that succeeded; the hash sits inside node_modules, so it goes away with the packages.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

if (process.env.CLAUDE_CODE_REMOTE !== 'true') process.exit(0);

const ROOT = resolve(import.meta.dirname, '..', '..');

/** Runs a command in the repo and ends the hook with its output when it fails. */
function run(file: string, args: string[]): void {
  const result = spawnSync(file, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.status !== 0) {
    process.stderr.write(`session-start: ${file} ${args.join(' ')} failed\n${result.stdout ?? ''}${result.stderr ?? ''}${result.error?.message ?? ''}\n`);
    process.exit(1);
  }
}

// 1. Commits made here carry the owner's GitHub noreply identity: the release's privacy scan refuses any other
//    (scripts/privacy-scan.ts), and the container's global git identity is not one. Repo-local, so nothing else changes.
run('git', ['config', 'user.name', 'scottskying917-spec']);
run('git', ['config', 'user.email', '237464875+scottskying917-spec@users.noreply.github.com']);

// 2. Dependencies. `npm ci` installs exactly the lockfile and never rewrites it: the cloud's npm is older than the
//    owner's, and `npm install` would leave a reformatted package-lock.json behind.
const hashFile = join(ROOT, 'node_modules', '.session-start.sha256');
const inputs = ['package.json', 'package-lock.json', '.claude/hooks/session-start.ts'];
const digest = createHash('sha256');
for (const file of inputs) digest.update(`${file}\0`).update(readFileSync(join(ROOT, file)));
const want = digest.digest('hex');
if (!existsSync(hashFile) || readFileSync(hashFile, 'utf8').trim() !== want) {
  rmSync(hashFile, { force: true });
  run('npm', ['ci', '--no-audit', '--no-fund']);
  writeFileSync(hashFile, `${want}\n`);
}

// 3. Electron 45 downloads its binary on the first require('electron'); do it now, not in the middle of the first test.
createRequire(join(ROOT, 'package.json'))('electron');

// 4. Chromium refuses to start as root unless its sandbox is off.
if (process.getuid?.() === 0 && process.env.CLAUDE_ENV_FILE) appendFileSync(process.env.CLAUDE_ENV_FILE, 'export ELECTRON_DISABLE_SANDBOX=1\n');

// Stdout reaches the session's context.
console.log(
  'Pixel Office cloud session ready: dependencies installed, commits use the GitHub noreply identity. ' +
    'There is no display: run anything that opens Electron (npm run e2e, npx playwright test, the verify driver) under `xvfb-run -a`.',
);
