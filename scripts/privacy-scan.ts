/**
 * The release privacy scan (M6 D8). Fails (exit 1) on anything personal in what a release would publish:
 * tracked files that must stay local, the home folder or login of whoever runs it, real emails, key shapes,
 * denylisted terms, and commit identities that are not a GitHub noreply address.
 *
 * Nothing personal lives in this file. What to look for comes from the machine at run time: the home folder and
 * login, the global git `user.email` (when it is not a noreply address), `PIXEL_OFFICE_PRIVACY_DENYLIST`
 * (comma separated), and the gitignored `.privacy-denylist.txt` (one term per line, `#` comments).
 * Hits are printed masked, so the report itself leaks nothing.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Paths that must never be tracked: local state, build output, and local secrets. */
const LOCAL_ONLY = [/^\.ai\//, /^test-results\//, /^playwright-report\//, /^release\//, /^dist\//, /^dist-electron\//, /^build-resources\/(?!installer\.nsh$)/, /(^|\/)\.env(\.|$)/, /\.local\./, /(^|\/)\.privacy-denylist\.txt$/];

/** The fake keys the tests feed the redactor; they look like keys on purpose. A hit inside one is no hit. */
export const FAKE_KEYS: readonly string[] = [
  'sk-test-secret-1234567890abcdef',
  'sk-ant-api03-AbCdEfGhIjKlMnOpQrSt',
  'sk-proj-1234567890abcdefXYZ',
  'ghp_ABCDEFGHIJKLMNOPQRSTuvwxyz0123',
  'github_pat_11ABCDEFG0123456789_abcdefghij',
  'AIzaSyA1234567890abcdefghijklmnopqrstu',
  'xai-abcdefghijklmnop1234',
];
/** A key hit must be a fake key exactly; an email hit may be one, as a URL's user part (`<fake>@github.com`). */
const isFakeKey = (value: string) => FAKE_KEYS.includes(value);
const isFakeEmail = (value: string) => FAKE_KEYS.some((k) => value.startsWith(`${k}@`));

const KEY_SHAPES: readonly { rule: string; pattern: RegExp }[] = [
  { rule: 'key:sk', pattern: /\bsk-[A-Za-z0-9_-]{16,}/g },
  { rule: 'key:xai', pattern: /\bxai-[A-Za-z0-9_-]{16,}/g },
  { rule: 'key:github', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g },
  { rule: 'key:aws', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { rule: 'key:google', pattern: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { rule: 'key:slack', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { rule: 'key:private', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** GitHub noreply, Anthropic's noreply, and the reserved example and test domains. */
export const allowedEmail = (email: string): boolean =>
  /@users\.noreply\.github\.com$/i.test(email) || /^noreply@anthropic\.com$/i.test(email) || /@(?:[a-z0-9-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/i.test(email);

/** Third-party metadata: its emails are the package authors' own, published on npm. */
const EMAIL_EXEMPT = new Set(['package-lock.json']);

const BINARY = /\.(?:png|jpe?g|gif|ico|wav|mp3|ogg|woff2?|ttf|zip|7z|exe|dll|asar|blockmap)$/i;

export interface ScanRules {
  /** The home folder of whoever runs the scan, as the OS reports it. */
  homeDir: string;
  /** Their login name: `<drive>:\Users\<login>`, `/Users/<login>` and `/home/<login>` count as theirs. */
  login: string;
  /** Lowercase terms that must appear nowhere: a work email, its account, its domain. */
  terms: readonly string[];
}

export interface Violation {
  rule: string;
  file: string;
  line: number;
  /** The hit, masked. */
  sample: string;
}

/** Enough to find the hit again, not enough to read it. */
export const mask = (value: string): string => `${value.slice(0, 2)}…(${value.length})`;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The home folder with any slash style (`\`, `/`, JSON's `\\`), and the login under any drive or Unix home. */
function personalPaths({ homeDir, login }: ScanRules): RegExp[] {
  const parts = homeDir.split(/[\\/]+/).filter(Boolean).map(escape);
  const sep = '(?:\\\\{1,2}|/)';
  const end = '(?![A-Za-z0-9_.-])';
  const out = parts.length > 1 ? [new RegExp(parts.join(sep) + end, 'gi')] : [];
  if (login) out.push(new RegExp(`(?:[A-Za-z]:${sep}Users|/Users|/home)${sep}${escape(login)}${end}`, 'gi'));
  return out;
}

/** `null`, or why a tracked path must stay local. */
export function forbiddenPath(path: string): string | null {
  const p = path.replace(/\\/g, '/');
  return LOCAL_ONLY.some((r) => r.test(p)) ? 'tracked:local-only' : null;
}

/** Every violation in one text file. */
export function scanText(file: string, text: string, rules: ScanRules): Violation[] {
  const out: Violation[] = [];
  const paths = personalPaths(rules);
  const checkEmails = !EMAIL_EXEMPT.has(file.replace(/\\/g, '/'));
  text.split('\n').forEach((line, i) => {
    const hit = (rule: string, value: string) => out.push({ rule, file, line: i + 1, sample: mask(value) });
    for (const pattern of paths) for (const m of line.matchAll(pattern)) hit('path:home', m[0]);
    if (checkEmails) for (const m of line.matchAll(EMAIL)) if (!allowedEmail(m[0]) && !isFakeEmail(m[0])) hit('email', m[0]);
    for (const { rule, pattern } of KEY_SHAPES) for (const m of line.matchAll(pattern)) if (!isFakeKey(m[0])) hit(rule, m[0]);
    const lower = line.toLowerCase();
    for (const term of rules.terms) if (lower.includes(term)) hit('term', term);
  });
  return out;
}

/** The terms a work email gives away: the address, its account part and its domain. A noreply address gives none. */
export function termsFromEmail(email: string | undefined): string[] {
  const e = email?.trim().toLowerCase();
  if (!e || !e.includes('@') || allowedEmail(e)) return [];
  const [local, domain] = e.split('@');
  return [e, ...(local.length >= 4 ? [local] : []), ...(domain.length >= 4 ? [domain] : [])];
}

/** Terms from the env var and the local file: trimmed, lowercase, at least 3 characters, no comments. */
export function parseTerms(text: string, separator: RegExp): string[] {
  return text
    .split(separator)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 3 && !t.startsWith('#'));
}

export interface Identity {
  what: string;
  email: string;
  /** The name beside the email, when there is one. */
  name?: string;
}

/** Every identity must be a GitHub noreply address, and neither its email nor its name may hold a denylisted term. */
export function checkIdentities(identities: readonly Identity[], terms: readonly string[]): Violation[] {
  const out: Violation[] = [];
  for (const { what, email, name = '' } of identities) {
    const lower = `${email}\n${name}`.toLowerCase();
    if (!/@users\.noreply\.github\.com$/.test(email.toLowerCase())) out.push({ rule: 'identity:not-noreply', file: what, line: 0, sample: mask(email) });
    else if (terms.some((t) => lower.includes(t))) out.push({ rule: 'identity:term', file: what, line: 0, sample: mask(email) });
  }
  return out;
}

/** UTF-8, or UTF-16 with a byte-order mark (what Windows PowerShell 5.1 writes); null for anything else binary. */
export function decodeText(bytes: Buffer): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return bytes.length % 2 === 0 ? Buffer.from(bytes.subarray(2)).swap16().toString('utf16le') : null;
  return bytes.includes(0) ? null : bytes.toString('utf8');
}

/** A git command that must work: a failure stops the scan, which then fails rather than passing on nothing. */
const git = (args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A git setting that may be unset: an unset key reads as empty. */
function gitSetting(args: string[]): string {
  try {
    return git(args);
  } catch {
    return '';
  }
}

/** Built output that a package would ship, when it exists. */
function builtFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((f) => join(dir, f))
    .filter((f) => statSync(f).isFile());
}

function main(): number {
  const localFile = join(ROOT, '.privacy-denylist.txt');
  const terms = [
    ...termsFromEmail(gitSetting(['config', '--global', 'user.email'])),
    ...parseTerms(process.env.PIXEL_OFFICE_PRIVACY_DENYLIST ?? '', /,/),
    ...(existsSync(localFile) ? parseTerms(readFileSync(localFile, 'utf8'), /\r?\n/) : []),
  ];
  const rules: ScanRules = { homeDir: homedir(), login: userInfo().username, terms: [...new Set(terms)] };

  let tracked: string[];
  let identities: Identity[];
  let messages: { hash: string; body: string }[];
  try {
    tracked = git(['ls-files', '-z']).split('\0').filter(Boolean);
    if (tracked.length === 0) throw new Error('git lists no tracked files');
    const parse = (format: string) => git(['log', '--all', `--format=${format}`]).split('\0').filter((r) => r.trim());
    identities = [
      { what: 'git config user', email: gitSetting(['config', 'user.email']).trim(), name: gitSetting(['config', 'user.name']).trim() },
      ...[...new Set(parse('%ae%x01%an%x00%ce%x01%cn%x00'))].map((row) => {
        const [email, name] = row.trim().split('\x01');
        return { what: 'a commit author or committer', email, name };
      }),
    ];
    messages = parse('%h%x01%B%x00').map((row) => {
      const [hash, body] = row.replace(/^\s+/, '').split('\x01');
      return { hash, body };
    });
  } catch (error) {
    console.log(`FAIL  git  ${(error as Error).message.split('\n')[0]}`);
    console.log('privacy scan: could not read the repo with git, so nothing was checked');
    return 1;
  }

  const violations: Violation[] = tracked.flatMap((f) => {
    const why = forbiddenPath(f);
    return why ? [{ rule: why, file: f, line: 0, sample: '' }] : [];
  });
  const files = [...tracked.filter((f) => !forbiddenPath(f)).map((f) => join(ROOT, f)), ...builtFiles(join(ROOT, 'dist')), ...builtFiles(join(ROOT, 'dist-electron'))];
  let scanned = 0;
  for (const file of files) {
    if (BINARY.test(file) || !existsSync(file)) continue;
    const text = decodeText(readFileSync(file));
    if (text === null) continue;
    scanned++;
    violations.push(...scanText(relative(ROOT, file).replace(/\\/g, '/'), text, rules));
  }
  for (const { hash, body } of messages) violations.push(...scanText(`commit ${hash} message`, body, rules));
  violations.push(...checkIdentities(identities, rules.terms));

  for (const v of violations) console.log(`FAIL  ${v.rule}  ${v.file}${v.line ? `:${v.line}` : ''}  ${v.sample}`);
  console.log(`privacy scan: ${scanned} files, ${messages.length} commit messages, ${identities.length} identities, ${rules.terms.length} denylist terms, ${violations.length} violation(s)`);
  return violations.length === 0 ? 0 : 1;
}

if (resolve(process.argv[1] ?? '').toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) process.exitCode = main();
