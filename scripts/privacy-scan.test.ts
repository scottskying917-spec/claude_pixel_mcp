import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { allowedEmail, checkIdentities, decodeText, FAKE_KEYS, forbiddenPath, mask, parseTerms, scanText, termsFromEmail, type ScanRules } from './privacy-scan.ts';

// Built at run time, so the repo's own scan never sees a real-looking address or key in this file.
const at = (local: string, domain: string) => `${local}@${domain}`;
const WORK = at('jdoe42', 'corp-widgets.com');
const RULES: ScanRules = { homeDir: 'C:\\Users\\demo-user', login: 'demo-user', terms: termsFromEmail(WORK) };
const rulesHit = (text: string, file = 'notes.md') => scanText(file, text, RULES).map((v) => v.rule);

describe('scanText', () => {
  it('finds the home folder in any slash style, and the login under any drive or Unix home', () => {
    for (const text of ['C:\\Users\\demo-user\\x', 'c:/users/DEMO-USER/x', '"C:\\\\Users\\\\demo-user\\\\x"', 'D:\\Users\\demo-user', '/home/demo-user/x', '/Users/demo-user']) expect(rulesHit(text)).toContain('path:home');
    expect(rulesHit('C:\\Users\\demo\\x and C:\\Users\\demo-user2')).toEqual([]);
  });

  it('flags real emails, and allows GitHub and Anthropic noreply and the reserved example domains', () => {
    expect(rulesHit(`mail ${at('jane', 'gmail.com')}`)).toEqual(['email']);
    for (const ok of [at('237464875+someone', 'users.noreply.github.com'), at('noreply', 'anthropic.com'), at('demo-user', 'example.com'), at('a', 'b.test')]) expect(rulesHit(ok)).toEqual([]);
    expect(scanText('package-lock.json', at('author', 'npm-person.me'), RULES)).toEqual([]);
  });

  it('flags key shapes, but not the fake keys the tests use', () => {
    const shapes = { 'key:sk': `sk-${'a1'.repeat(12)}`, 'key:github': `gh${'p_'}${'Z'.repeat(30)}`, 'key:aws': `AK${'IA'}${'Q'.repeat(16)}`, 'key:google': `AI${'za'}${'x'.repeat(33)}`, 'key:slack': `xo${'xb'}-${'1'.repeat(12)}`, 'key:private': `-----BEGIN RSA PRI${'VATE'} KEY-----` };
    for (const [rule, value] of Object.entries(shapes)) expect(rulesHit(`x ${value} y`)).toEqual([rule]);
    for (const fake of FAKE_KEYS) expect(rulesHit(`x ${fake} y`)).toEqual([]);
  });

  it('flags denylisted terms in any case, with the line number and a masked sample', () => {
    const [v] = scanText('docs/a.md', `ok\nsee JDOE42 here`, RULES);
    expect(v).toEqual({ rule: 'term', file: 'docs/a.md', line: 2, sample: mask('jdoe42') });
    expect(v.sample).not.toContain('jdoe42');
  });
});

describe('the rules', () => {
  it('keeps local state, build output and local secrets out of the tracked files', () => {
    for (const p of ['.ai/STATE.md', 'test-results/x.png', 'release/a.exe', 'dist/index.html', 'dist-electron/main/index.js', 'build-resources/icon.png', '.env', 'config/.env.local', '.claude/settings.local.json', '.privacy-denylist.txt']) expect(forbiddenPath(p)).toBe('tracked:local-only');
    // The NSIS include is source (electron-builder.yml `nsis.include`); the rest of build-resources is generated.
    for (const p of ['src/main/index.ts', 'assets/LICENSE', 'README.md', 'scripts/privacy-scan.ts', 'build-resources/installer.nsh']) expect(forbiddenPath(p)).toBeNull();
  });

  it('takes the address, its account and its domain from a work email, and nothing from a noreply one', () => {
    expect(termsFromEmail(` ${WORK.toUpperCase()}\n`)).toEqual([WORK, 'jdoe42', 'corp-widgets.com']);
    expect(termsFromEmail(at('1+me', 'users.noreply.github.com'))).toEqual([]);
    expect(termsFromEmail('')).toEqual([]);
    expect(termsFromEmail(undefined)).toEqual([]);
  });

  it('reads terms trimmed and lowercase, skipping comments and anything under 3 characters', () => {
    expect(parseTerms('# local terms\r\nWork-Account\r\n\r\nab\r\n other ', /\r?\n/)).toEqual(['work-account', 'other']);
    expect(parseTerms('a1b2, X ,Corp', /,/)).toEqual(['a1b2', 'corp']);
  });

  it('accepts only GitHub noreply identities that hold no term', () => {
    const noreply = at('1+demo-user', 'users.noreply.github.com');
    expect(checkIdentities([{ what: 'repo', email: noreply }], RULES.terms)).toEqual([]);
    expect(checkIdentities([{ what: 'a commit', email: WORK }], RULES.terms).map((v) => v.rule)).toEqual(['identity:not-noreply']);
    expect(checkIdentities([{ what: 'a commit', email: at('1+jdoe42', 'users.noreply.github.com') }], RULES.terms).map((v) => v.rule)).toEqual(['identity:term']);
    expect(checkIdentities([{ what: 'repo', email: '' }], []).map((v) => v.rule)).toEqual(['identity:not-noreply']);
  });

  it('allowedEmail and mask', () => {
    expect(allowedEmail(at('x', 'sub.example.org'))).toBe(true);
    expect(allowedEmail(at('x', 'example.com.evil.io'))).toBe(false);
    expect(mask('secret-value')).toBe('se…(12)');
  });
});

describe('review fixes (M6, Carbon)', () => {
  it('flags an xAI key shape, and a real key that only starts like a fake one', () => {
    expect(rulesHit(`x xa${'i-'}${'k'.repeat(20)} y`)).toEqual(['key:xai']);
    expect(rulesHit(`x ${FAKE_KEYS[1]}${'Zz9'.repeat(4)} y`)).toEqual(['key:sk']);
    expect(rulesHit(`push https://${FAKE_KEYS.find((k) => k.startsWith('ghp'))}@github.com/x`)).toEqual([]);
  });

  it('checks commit names for denylisted terms too', () => {
    const noreply = at('1+demo-user', 'users.noreply.github.com');
    expect(checkIdentities([{ what: 'a commit', email: noreply, name: 'JDoe42 at work' }], RULES.terms).map((v) => v.rule)).toEqual(['identity:term']);
    expect(checkIdentities([{ what: 'a commit', email: noreply, name: 'demo-user' }], RULES.terms)).toEqual([]);
  });

  it('decodes UTF-8 and UTF-16 text with a byte-order mark, and skips other binaries', () => {
    expect(decodeText(Buffer.from('plain text'))).toBe('plain text');
    expect(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('jdoe42 here', 'utf16le')]))).toBe('jdoe42 here');
    const be = Buffer.from('jdoe42', 'utf16le').swap16();
    expect(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe('jdoe42');
    expect(decodeText(Buffer.from([0x89, 0x50, 0x00, 0x01]))).toBeNull();
  });

  it('fails, instead of passing with nothing scanned, when git cannot list the files', () => {
    const empty = mkdtempSync(join(tmpdir(), 'privacy-scan-'));
    try {
      const r = spawnSync(process.execPath, [resolve(import.meta.dirname, 'privacy-scan.ts')], { env: { ...process.env, GIT_DIR: join(empty, 'no-repo') }, encoding: 'utf8' });
      expect(r.status).toBe(1);
      expect(r.stdout).toContain('FAIL  git');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
