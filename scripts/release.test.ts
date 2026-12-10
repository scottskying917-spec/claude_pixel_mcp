import { describe, expect, it } from 'vitest';
import { compareVersions, newestRelease, parsePublish, parseTopLevel, release, type Run } from './release.ts';

const BUILDER_YML = `appId: com.claude-pixel-office.app
publish:
  provider: github
  owner: demo-owner
  repo: demo_repo
win:
  icon: build-resources/icon.png
`;
const latestYml = (version: string) => `version: ${version}
files:
  - url: Pixel-Office-Setup-${version}.exe
    sha512: abc
    size: 1
path: Pixel-Office-Setup-${version}.exe
sha512: abc
releaseDate: '2026-12-08T00:00:00.000Z'
`;
const APP_UPDATE_YML = `owner: demo-owner
repo: demo_repo
provider: github
updaterCacheDirName: claude-pixel-office-updater
`;

describe('the pure parts', () => {
  it('reads publish from electron-builder.yml', () => {
    expect(parsePublish(BUILDER_YML)).toEqual({ provider: 'github', owner: 'demo-owner', repo: 'demo_repo' });
    expect(parsePublish('appId: x\n')).toBeNull();
  });

  it('reads top-level keys of latest.yml and app-update.yml, quotes off', () => {
    expect(parseTopLevel(latestYml('0.2.0'))).toMatchObject({ version: '0.2.0', path: 'Pixel-Office-Setup-0.2.0.exe', releaseDate: '2026-12-08T00:00:00.000Z' });
    expect(parseTopLevel(APP_UPDATE_YML)).toEqual({ owner: 'demo-owner', repo: 'demo_repo', provider: 'github', updaterCacheDirName: 'claude-pixel-office-updater' });
  });

  it('compares versions by number, not text', () => {
    expect(compareVersions('0.2.0', '0.1.0')).toBeGreaterThan(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.2.0', '0.2.1')).toBeLessThan(0);
  });

  it('the newest release is the highest v<x.y.z> tag; none is null', () => {
    expect(newestRelease(['v0.2.0', 'v0.10.1', 'v0.9.0', 'notes'])).toBe('0.10.1');
    expect(newestRelease([])).toBeNull();
  });
});

/** A machine where every check passes unless `over` says otherwise; records every command run. */
function machine(over: { version?: string; status?: string; remoteHead?: string; login?: string; loginError?: string; tags?: string[]; releaseList?: string; latest?: string; appUpdate?: string; missing?: string[]; distFails?: boolean; verifyFails?: boolean } = {}) {
  const ran: string[][] = [];
  const run: Run = (file, args) => {
    ran.push([file, ...args]);
    const cmd = [file, ...args].join(' ');
    if (cmd === 'git status --porcelain') return { status: 0, stdout: over.status ?? '' };
    if (cmd === 'git rev-parse HEAD') return { status: 0, stdout: 'aaa111\n' };
    if (cmd === 'git ls-remote origin refs/heads/main') return { status: 0, stdout: `${over.remoteHead ?? 'aaa111'}\trefs/heads/main\n` };
    if (cmd === 'gh api user --jq .login') return over.loginError ? { status: 1, stdout: '', stderr: over.loginError } : { status: 0, stdout: `${over.login ?? 'demo-owner'}\n` };
    if (cmd.startsWith('gh release list')) return { status: 0, stdout: over.releaseList ?? JSON.stringify((over.tags ?? ['v0.1.0']).map((tagName) => ({ tagName }))) };
    if (cmd === 'npm run dist') return { status: over.distFails ? 1 : 0, stdout: '' };
    if (cmd === 'npm run verify:all') return { status: over.verifyFails ? 1 : 0, stdout: '' };
    if (cmd.startsWith('gh release create')) return { status: 0, stdout: 'https://github.com/demo-owner/demo_repo/releases/tag/v0.2.0\n' };
    throw new Error(`unexpected command: ${cmd}`);
  };
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ version: over.version ?? '0.2.0' }),
    'electron-builder.yml': BUILDER_YML,
    'release/latest.yml': over.latest ?? latestYml('0.2.0'),
    'release/win-unpacked/resources/app-update.yml': over.appUpdate ?? APP_UPDATE_YML,
    'release/Pixel-Office-Setup-0.2.0.exe': '',
    'release/Pixel-Office-Setup-0.2.0.exe.blockmap': '',
  };
  for (const name of over.missing ?? []) delete files[name];
  const lines: string[] = [];
  const deps = { run, readText: (path: string) => files[path] ?? null, exists: (path: string) => path in files, log: (line: string) => void lines.push(line) };
  const uploads = () => ran.filter((c) => c[0] === 'gh' && c[1] === 'release' && c[2] === 'create');
  return { deps, ran, lines, uploads };
}

describe('release', () => {
  it('a dry run checks everything, builds, and never uploads', () => {
    const m = machine();
    expect(release([], m.deps)).toBe(0);
    expect(m.ran).toContainEqual(['npm', 'run', 'dist']);
    // Every verify journey runs on the build dist made (12/10 優化第 2 點).
    expect(m.ran.findIndex((c) => c.join(' ') === 'npm run verify:all')).toBeGreaterThan(m.ran.findIndex((c) => c.join(' ') === 'npm run dist'));
    expect(m.uploads()).toEqual([]);
    expect(m.lines.join('\n')).toContain('dry run');
    expect(m.lines.join('\n')).toContain('gh release create v0.2.0');
  });

  it('--confirm with every check passing uploads the installer, its blockmap and latest.yml as v<version>', () => {
    const m = machine();
    expect(release(['--confirm'], m.deps)).toBe(0);
    const [upload] = m.uploads();
    expect(upload.slice(0, 4)).toEqual(['gh', 'release', 'create', 'v0.2.0']);
    expect(upload).toEqual(expect.arrayContaining(['release/Pixel-Office-Setup-0.2.0.exe', 'release/Pixel-Office-Setup-0.2.0.exe.blockmap', 'release/latest.yml', '--repo', 'demo-owner/demo_repo']));
    // The tag lands on the commit the checks saw as origin/main, not on whatever main is by then (Neon review).
    expect(upload.slice(upload.indexOf('--target'), upload.indexOf('--target') + 2)).toEqual(['--target', 'aaa111']);
  });

  it('a failed command shows what it said on stderr (Neon review)', () => {
    const m = machine({ loginError: 'HTTP 401: Bad credentials (https://api.github.com/user)' });
    expect(release([], m.deps)).toBe(1);
    expect(m.lines.join('\n')).toContain('HTTP 401: Bad credentials');
  });

  it('a first release is fine: no release on GitHub yet', () => {
    const m = machine({ tags: [] });
    expect(release(['--confirm'], m.deps)).toBe(0);
    expect(m.uploads()).toHaveLength(1);
  });

  it.each([
    ['a dirty work tree', { status: ' M src/main/index.ts\n' }, 'git'],
    ['HEAD not pushed to origin/main', { remoteHead: 'bbb222' }, 'origin/main'],
    ['another gh account', { login: 'someone-else' }, 'gh'],
    ['a version not above the newest release', { tags: ['v0.2.0'] }, 'newest'],
    ['a failed build', { distFails: true }, 'npm run dist'],
    ['a verify journey that fails (12/10 優化第 2 點)', { verifyFails: true }, 'verify:all'],
    ['an empty version (Neon review)', { version: '' }, 'x.y.z'],
    ['a prerelease version, which would go out as a full release (Neon review)', { version: '0.3.0-beta.1' }, 'x.y.z'],
    ['gh release list that is not JSON (Neon review)', { releaseList: 'not json' }, 'newest'],
    ['latest.yml for another version', { latest: latestYml('0.1.0') }, 'latest.yml'],
    ['a missing blockmap', { missing: ['release/Pixel-Office-Setup-0.2.0.exe.blockmap'] }, 'blockmap'],
    ['app-update.yml with a publisherName', { appUpdate: `${APP_UPDATE_YML}publisherName:\n  - Someone\n` }, 'publisherName'],
    ['app-update.yml for another repo', { appUpdate: APP_UPDATE_YML.replace('demo_repo', 'other') }, 'app-update.yml'],
  ])('%s fails the run, and --confirm then uploads nothing', (_, over, words) => {
    const dry = machine(over);
    expect(release([], dry.deps)).toBe(1);
    expect(dry.lines.filter((l) => l.startsWith('FAIL')).join('\n')).toContain(words);
    const real = machine(over);
    expect(release(['--confirm'], real.deps)).toBe(1);
    expect(real.uploads()).toEqual([]);
  });

  it('--confirm stops before the build once a check failed', () => {
    const m = machine({ status: ' M x\n' });
    release(['--confirm'], m.deps);
    expect(m.ran).not.toContainEqual(['npm', 'run', 'dist']);
  });

  it('refuses an unknown argument', () => {
    const m = machine();
    expect(release(['--yes'], m.deps)).toBe(2);
    expect(m.ran).toEqual([]);
  });
});
