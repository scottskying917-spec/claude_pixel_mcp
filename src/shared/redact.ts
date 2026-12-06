/**
 * Text that leaves the user's terminal for the office (events.jsonl, the screen, screenshots) passes through here.
 * Pure string work, so the hook script, the main process and the renderer share it.
 */
/** The card's task line: about two lines of a 300px card. */
export const SUMMARY_MAX_CHARS = 40;
export const REDACTED = '[REDACTED]';

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replaces the home dir anywhere in free text (error messages, summaries) with `~`.
 * On Windows it ignores case, accepts either separator, and also catches the Git Bash, Cygwin and WSL spellings
 * (`/c/Users/me`, `/cygdrive/c/...`, `/mnt/c/...`) that Bash commands use. It never cuts a longer name
 * (home `C:\Users\me` leaves `C:\Users\meg` alone).
 */
export function redactHome(text: string, homeDir: string): string {
  const home = homeDir.replace(/[\\/]+$/, '');
  if (home === '') return text;
  const [first, ...rest] = home.split(/[\\/]+/);
  const drive = /^([a-z]):$/i.exec(first)?.[1];
  const root = drive ? `(?:${drive}:|(?<![\\w.-])/(?:cygdrive/|mnt/)?${drive})` : escapeRegExp(first);
  const pattern = [root, ...rest.map(escapeRegExp)].join('[\\\\/]+');
  return text.replace(new RegExp(`${pattern}(?![\\w.-])`, drive ? 'gi' : 'g'), '~');
}

/** Token shapes that are secret wherever they appear. */
const SECRET_TOKENS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bxai-[A-Za-z0-9_-]{16,}/g,
];
const AUTH_SCHEMES = '(?:Bearer|Basic|Token|ApiKey|Digest)';
/** `Bearer x`, `Basic x`, `Token x` outside an Authorization header. */
const AUTH_CREDENTIAL = new RegExp(`\\b(${AUTH_SCHEMES}\\s+)(?!\\[REDACTED\\])[^\\s"',;&|]+`, 'gi');
/**
 * An `Authorization:` header name, the quote it sits in (curl's `-H "..."`), and a quote that opens its value (JSON).
 * The value runs to the closing quote, or to the end of the line when there is none.
 */
const AUTH_HEADER = /(["']?)\b(?:[\w-]*-)?Authorization["']?\s*:\s*(["']?)/gi;
const LEADING_SCHEME = new RegExp(`^${AUTH_SCHEMES}\\s+`, 'i');
const SECRET_NAME = '(?:api[_-]?key|token|secret|password|passwd|credentials?|authorization)';
const SECRET_VALUE = `(?!["']?(?:\\[REDACTED\\]|${AUTH_SCHEMES}\\s))(?:"[^"]*"|'[^']*'|[^\\s"',;&|]+)`;
/** `GITHUB_TOKEN=x`, `api_key: "x"`, `"password": "x"`: the name stays, the value goes. */
const KEY_VALUE = new RegExp(`(\\b[\\w.-]*${SECRET_NAME}["']?\\s*[=:]\\s*)${SECRET_VALUE}`, 'gi');
/** `--token x`, `--api-key x`. */
const FLAG_VALUE = new RegExp(`(\\s--?(?:[\\w-]*-)?${SECRET_NAME}\\s+)(?!-)${SECRET_VALUE}`, 'gi');
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/** The whole credential of every Authorization header, keeping its scheme name and closing quote. */
function redactAuthorization(text: string): string {
  let out = '';
  let from = 0;
  for (const m of text.matchAll(AUTH_HEADER)) {
    if (m.index < from) continue;
    const valueStart = m.index + m[0].length;
    const closer = m[2] || m[1] || '\n';
    let end = valueStart;
    while (end < text.length && text[end] !== closer && text[end] !== '\n') end += closer === '"' && text[end] === '\\' ? 2 : 1;
    end = Math.min(end, text.length);
    const scheme = LEADING_SCHEME.exec(text.slice(valueStart, end))?.[0] ?? '';
    out += text.slice(from, valueStart) + scheme + REDACTED;
    from = end;
  }
  return out + text.slice(from);
}

/** Replaces API keys, Authorization credentials, `key=value` secrets and email addresses. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_TOKENS) out = out.replace(pattern, REDACTED);
  return redactAuthorization(out)
    .replace(AUTH_CREDENTIAL, `$1${REDACTED}`)
    .replace(KEY_VALUE, `$1${REDACTED}`)
    .replace(FLAG_VALUE, `$1${REDACTED}`)
    .replace(EMAIL, '[EMAIL]');
}

/** Control and format characters (bidi overrides, zero-width marks): blanks among them turn into a space. */
const CONTROL = /[\p{Cc}\p{Cf}]/gu;

/**
 * Hidden characters gone; secrets, then the home dir, hidden; one line; at most `maxChars` characters (code points),
 * the last one an ellipsis when cut. Empty when nothing visible is left.
 */
export function redactText(text: string, homeDir: string, maxChars = SUMMARY_MAX_CHARS): string {
  // Hidden characters go first: one inside a key or the home path would hide it from the patterns, then vanish and
  // join it back together. Whitespace stays until the end, because a header value ends at its newline.
  const plain = text.replace(CONTROL, (c) => (/\s/.test(c) ? c : ''));
  const chars = [...redactHome(redactSecrets(plain), homeDir).replace(/\s+/g, ' ').trim()];
  return chars.length <= maxChars ? chars.join('') : `${chars.slice(0, maxChars - 1).join('')}…`;
}

/**
 * A folder name only: the last part of a path, read after folding the home dir (so the home folder itself is `~`,
 * never its account name), and masked like any shown text. Null when nothing visible is left.
 */
export const folderName = (path: string, homeDir: string): string | null =>
  redactText(redactHome(path, homeDir).split(/[\\/]/).filter(Boolean).at(-1) ?? '', homeDir) || null;
