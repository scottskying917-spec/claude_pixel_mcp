/**
 * Text that leaves the user's terminal for the office (events.jsonl, the screen, screenshots) passes through here.
 * Pure string work, so the hook script, the main process and the renderer share it.
 */
import { isPrintFlag, program, simpleCommands } from './shell.ts';

export const PREVIEW_MAX_CHARS = 120;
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

/** One line, secrets and the home dir hidden, at most 120 characters. */
export function redactText(text: string, homeDir: string): string {
  const oneLine = redactHome(redactSecrets(text), homeDir).replace(/\s+/g, ' ').trim();
  const chars = [...oneLine];
  return chars.length <= PREVIEW_MAX_CHARS ? oneLine : `${chars.slice(0, PREVIEW_MAX_CHARS - 3).join('')}...`;
}

const PROMPT_CLIS: ReadonlySet<string> = new Set(['agy', 'grok', 'claude']);

/** Source spans of the prompts given to `agy -p`, `grok -p` and `claude -p`: `-p <word>` or the value of `--print=<value>`. */
function promptSpans(command: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  for (const words of simpleCommands(command)) {
    const { name, args } = program(words);
    if (!PROMPT_CLIS.has(name)) continue;
    const quoted = (start: number) => `"'`.includes(command[start]);
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      // A quoted word is a value (a prompt that merely reads like `-p`), never a flag.
      if (quoted(arg.start) || !isPrintFlag(arg.text)) continue;
      if (arg.text.includes('=')) {
        spans.push({ start: command.indexOf('=', arg.start) + 1, end: arg.end });
        continue;
      }
      const next = args[i + 1];
      // A bare word starting with `-` is the next flag, not the prompt.
      if (next === undefined || (next.text.startsWith('-') && !quoted(next.start))) continue;
      spans.push(next);
      i++; // the prompt is consumed here, so it is never read as a flag itself
    }
  }
  return spans;
}

/**
 * A command for display: the prompt of every `agy -p`, `grok -p` or `claude -p` call becomes `[prompt]`, then
 * `redactText`. The program is resolved per simple command, as the model detector does, so a full path or a
 * `.ps1` shim is caught and `mkdir -p out` beside it is left alone.
 */
export function redactCommand(command: string, homeDir: string): string {
  let out = command;
  for (const { start, end } of promptSpans(command).sort((a, b) => b.start - a.start)) out = `${out.slice(0, start)}[prompt]${out.slice(end)}`;
  return redactText(out, homeDir);
}
