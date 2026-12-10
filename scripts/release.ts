/**
 * Publishes the installer to GitHub Releases, where the installed app looks for updates (`publish` in
 * electron-builder.yml). Without `--confirm` it is a dry run: every check, and the build, but no upload.
 *
 *   node scripts/release.ts             checks, builds, says what it would upload
 *   node scripts/release.ts --confirm   the same, then `gh release create v<version>` with the three files
 *
 * Checks: a plain `x.y.z` version (a prerelease would go out as a full release), a clean work tree whose HEAD is
 * origin/main, `gh` logged in as the publish owner (the caller picks the account with GH_CONFIG_DIR), a version above
 * the newest release (none is fine), `npm run dist` (which runs the privacy scan), every verify journey on that build
 * (`npm run verify:all`), then latest.yml, the installer, its blockmap and app-update.yml. The tag goes on the HEAD
 * those checks saw. With `--confirm` the first failed check stops the run; a dry run goes on and reports every one. A
 * failed command's stderr is shown. Nothing personal lives here.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'usage: node scripts/release.ts [--confirm]';

export type Run = (file: string, args: readonly string[]) => { status: number | null; stdout: string; stderr?: string };

export interface ReleaseDeps {
  run: Run;
  /** A file under the repo root as text, or null when it is missing. */
  readText(path: string): string | null;
  exists(path: string): boolean;
  log(line: string): void;
}

/** `key: value` lines at the top level of a small YAML file, quotes taken off; nested and empty values are skipped. */
export function parseTopLevel(yml: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, key, raw] of yml.matchAll(/^([A-Za-z][\w-]*):[ \t]*(.*)$/gm)) {
    const value = raw.trim().replace(/^'(.*)'$|^"(.*)"$/, '$1$2');
    if (value !== '') out[key] = value;
  }
  return out;
}

/** electron-builder.yml's `publish` block, or null without a complete one. */
export function parsePublish(yml: string): { provider: string; owner: string; repo: string } | null {
  const block = /^publish:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(yml)?.[1];
  if (!block) return null;
  const { provider, owner, repo } = parseTopLevel(block.replace(/^[ \t]+/gm, ''));
  return provider && owner && repo ? { provider, owner, repo } : null;
}

/** Negative, zero or positive as `a` is below, equal to or above `b`, both `x.y.z`. */
export function compareVersions(a: string, b: string): number {
  const [pa, pb] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** The highest `v<x.y.z>` tag's version, or null when there is none. */
export function newestRelease(tags: readonly string[]): string | null {
  const versions = tags.flatMap((tag) => /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1] ?? []);
  return versions.reduce<string | null>((best, v) => (best === null || compareVersions(v, best) > 0 ? v : best), null);
}

/** Runs the release; returns the exit code (0 done or dry run passed, 1 a check failed, 2 usage). */
export function release(argv: readonly string[], { run, readText, exists, log }: ReleaseDeps): number {
  if (argv.some((arg) => arg !== '--confirm')) return (log(USAGE), 2);
  const confirm = argv.includes('--confirm');
  let failures = 0;
  const check = (name: string, ok: boolean, detail = '') => {
    log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail && !ok ? ` (${detail})` : ''}`);
    if (!ok) failures++;
  };
  /** A failed check ends a real release at once; a dry run reports them all. */
  const halted = () => confirm && failures > 0;
  const out = (file: string, ...args: string[]) => {
    const r = run(file, args);
    if (r.status === 0) return r.stdout.trim();
    const said = (r.stderr ?? '').trim().split(/\r?\n/).slice(0, 3);
    for (const line of said) if (line) log(`      ${file}: ${line}`);
    return null;
  };

  const version = (JSON.parse(readText('package.json') ?? '{}') as { version?: string }).version ?? '';
  const publish = parsePublish(readText('electron-builder.yml') ?? '');
  check('electron-builder.yml publishes to GitHub', publish?.provider === 'github', JSON.stringify(publish));
  if (!publish || failures > 0) return 1;
  check(`package.json version ${version || '(none)'} is x.y.z`, /^\d+\.\d+\.\d+$/.test(version), 'a prerelease or missing version');
  if (halted()) return 1;
  const repo = `${publish.owner}/${publish.repo}`;
  const installer = `release/Pixel-Office-Setup-${version}.exe`;
  const files = [installer, `${installer}.blockmap`, 'release/latest.yml'];

  const status = out('git', 'status', '--porcelain');
  check('git: the work tree is clean', status === '', status === null ? 'git failed' : `${status.split(/\r?\n/).length} changed file(s); commit first`);
  if (halted()) return 1;
  const head = out('git', 'rev-parse', 'HEAD');
  const remote = out('git', 'ls-remote', 'origin', 'refs/heads/main')?.split(/\s/)[0];
  check('git: HEAD is origin/main (commit and push first)', head !== null && head === remote, `HEAD ${head}, origin/main ${remote}`);
  if (halted()) return 1;
  const login = out('gh', 'api', 'user', '--jq', '.login');
  check(`gh: logged in as ${publish.owner} (GH_CONFIG_DIR picks the account)`, login === publish.owner, login ?? 'not logged in');
  if (halted()) return 1;
  const listed = out('gh', 'release', 'list', '--repo', repo, '--json', 'tagName', '--limit', '100');
  /** undefined: the list could not be read, so nothing is known about the newest release. */
  let newest: string | null | undefined;
  try {
    newest = listed === null ? undefined : newestRelease((JSON.parse(listed) as { tagName: string }[]).map((r) => r.tagName));
  } catch {
    newest = undefined;
  }
  const unread = listed === null ? 'gh release list failed' : 'gh release list did not return JSON';
  check(`version ${version} is above the newest release (${newest === undefined ? 'unknown' : (newest ?? 'none')})`, newest !== undefined && (newest === null || compareVersions(version, newest) > 0), newest === undefined ? unread : '');
  if (halted()) return 1;

  check('npm run dist (privacy scan included) succeeds', run('npm', ['run', 'dist']).status === 0);
  if (halted()) return 1;
  // The build dist just made drives every verify journey: a journey gone stale fails here (12/10 優化第 2 點).
  check('npm run verify:all: every verify journey passes', run('npm', ['run', 'verify:all']).status === 0);
  if (halted()) return 1;
  const latest = parseTopLevel(readText('release/latest.yml') ?? '');
  check(`release/latest.yml is version ${version}`, latest.version === version && latest.path === installer.slice('release/'.length), JSON.stringify(latest));
  for (const file of files) check(`${file} exists`, exists(file));
  const appUpdateText = readText('release/win-unpacked/resources/app-update.yml');
  const appUpdate = parseTopLevel(appUpdateText ?? '');
  check(`app-update.yml points the installed app at GitHub ${repo}`, appUpdate.provider === 'github' && appUpdate.owner === publish.owner && appUpdate.repo === publish.repo, JSON.stringify(appUpdate));
  check('app-update.yml has no publisherName (unsigned: updates are checked by sha512)', appUpdateText !== null && !/^publisherName:/m.test(appUpdateText));
  if (failures > 0) return (log(`${failures} check(s) failed: nothing uploaded`), 1);

  // Every check passed, so HEAD was read and equals origin/main: the tag goes there, whatever main is by now.
  const create = ['release', 'create', `v${version}`, ...files, '--repo', repo, '--target', head ?? '', '--title', `Pixel Office ${version}`, '--notes', `Pixel Office ${version}`];
  if (!confirm) return (log(`dry run: every check passed; --confirm would run: gh ${create.join(' ')}`), 0);
  const uploaded = out('gh', ...create);
  check(`uploaded v${version}`, uploaded !== null, 'gh release create failed');
  if (uploaded) log(uploaded);
  return failures > 0 ? 1 : 0;
}

/** git and gh run directly; `npm run dist` goes through the shell (npm is a .cmd) and prints as it builds. */
const realRun: Run = (file, args) => {
  const r = file === 'npm' ? spawnSync([file, ...args].join(' '), { cwd: ROOT, shell: true, stdio: 'inherit' }) : spawnSync(file, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status, stdout: typeof r.stdout === 'string' ? r.stdout : '', stderr: typeof r.stderr === 'string' ? r.stderr : '' };
};

if (resolve(process.argv[1] ?? '').toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exitCode = release(process.argv.slice(2), {
    run: realRun,
    readText: (path) => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), 'utf8') : null),
    exists: (path) => existsSync(join(ROOT, path)),
    log: (line) => console.log(line),
  });
}
