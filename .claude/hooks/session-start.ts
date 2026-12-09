/**
 * Claude Code SessionStart hook: readies a Claude Code cloud session (Linux, as root, no display) to build, test and
 * drive the office. It does nothing anywhere else, so on the owner's Windows machine it exits at once.
 *
 * Every step is idempotent. Node is downloaded only when its version is missing, and the npm install runs only when
 * .node-version, package.json, package-lock.json or this file changed since the last install that succeeded; that hash
 * sits inside node_modules, so it goes away with the packages.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

if (process.env.CLAUDE_CODE_REMOTE !== 'true') process.exit(0);

const ROOT = resolve(import.meta.dirname, '..', '..');

function fail(message: string): never {
  process.stderr.write(`session-start: ${message}\n`);
  process.exit(1);
}

/** Runs a command in the repo, returns its stdout, and ends the hook with its output when it fails. */
function run(file: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const result = spawnSync(file, args, { cwd: ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.status !== 0) fail(`${file} ${args.join(' ')} failed\n${result.stdout ?? ''}${result.stderr ?? ''}${result.error?.message ?? ''}`);
  return result.stdout.trim();
}

// 1. Commits made here carry the owner's GitHub noreply identity: the release's privacy scan refuses any other
//    (scripts/privacy-scan.ts), and the container's global git identity is not one. Repo-local, so nothing else changes.
run('git', ['config', 'user.name', 'scottskying917-spec']);
run('git', ['config', 'user.email', '237464875+scottskying917-spec@users.noreply.github.com']);

// 2. Node, and with it npm: the version in .node-version, the one the owner runs at home, so npm reads and writes
//    package-lock.json exactly as theirs does. Downloaded once from nodejs.org into ~/.cache and checked against the
//    SHA-256 the release publishes; the image's own Node stays where it is.
const nodeVersion = readFileSync(join(ROOT, '.node-version'), 'utf8').trim();
if (!/^\d+\.\d+\.\d+$/.test(nodeVersion)) fail(`.node-version must hold one version such as 26.12.1, not ${JSON.stringify(nodeVersion)}`);
const dist = `node-v${nodeVersion}-linux-${process.arch}`;
const nodeHome = join(homedir(), '.cache', 'pixel-office-node', dist);
const nodeBin = join(nodeHome, 'bin');
if (!existsSync(join(nodeBin, 'node'))) {
  const base = `https://nodejs.org/dist/v${nodeVersion}`;
  const tmp = mkdtempSync(join(tmpdir(), 'pixel-office-node-'));
  try {
    const tarball = join(tmp, `${dist}.tar.gz`);
    run('curl', ['-fsSL', '--retry', '3', '-o', tarball, `${base}/${dist}.tar.gz`]);
    const sums = run('curl', ['-fsSL', '--retry', '3', `${base}/SHASUMS256.txt`]);
    const expected = sums.split('\n').find((line) => line.endsWith(`  ${dist}.tar.gz`))?.split(' ')[0];
    const actual = createHash('sha256').update(readFileSync(tarball)).digest('hex');
    if (expected !== actual) fail(`${dist}.tar.gz does not match its published SHA-256 (${expected ?? 'none listed'})`);
    mkdirSync(dirname(nodeHome), { recursive: true });
    run('tar', ['-xzf', tarball, '-C', dirname(nodeHome)]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
/** Every command from here on, and the session's own shell (step 5), finds this Node and its npm first. */
const env = { ...process.env, PATH: `${nodeBin}${delimiter}${process.env.PATH ?? ''}` };
const npm = join(nodeBin, 'npm');
const npmVersion = run(npm, ['-v'], env);

// 3. Dependencies. `npm ci` installs exactly the lockfile and never rewrites it.
const hashFile = join(ROOT, 'node_modules', '.session-start.sha256');
const inputs = ['.node-version', 'package.json', 'package-lock.json', '.claude/hooks/session-start.ts'];
const digest = createHash('sha256');
for (const file of inputs) digest.update(`${file}\0`).update(readFileSync(join(ROOT, file)));
const want = digest.digest('hex');
if (!existsSync(hashFile) || readFileSync(hashFile, 'utf8').trim() !== want) {
  rmSync(hashFile, { force: true });
  run(npm, ['ci', '--no-audit', '--no-fund'], env);
  writeFileSync(hashFile, `${want}\n`);
}

// 4. Electron 45 downloads its binary on the first require('electron'); do it now, not in the middle of the first test.
createRequire(join(ROOT, 'package.json'))('electron');

// 5. The session's shell: this Node first on PATH, and, as root, no Chromium sandbox, which Chromium otherwise refuses.
const envFile = process.env.CLAUDE_ENV_FILE;
if (envFile) {
  const lines = [`export PATH="${nodeBin}:$PATH"`, ...(process.getuid?.() === 0 ? ['export ELECTRON_DISABLE_SANDBOX=1'] : [])];
  const written = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
  const missing = lines.filter((line) => !written.split('\n').includes(line));
  if (missing.length > 0) appendFileSync(envFile, `${missing.join('\n')}\n`);
}

// Stdout reaches the session's context.
console.log(
  `Pixel Office cloud session ready: Node ${nodeVersion} and npm ${npmVersion} (from .node-version, as on the owner's Windows), ` +
    'dependencies installed, commits use the GitHub noreply identity. ' +
    'There is no display: run anything that opens Electron (npm run e2e, npx playwright test, the verify driver) under `xvfb-run -a`.',
);
