/**
 * A small shell-command reader shared by the model detector and prompt redaction, so both resolve
 * the same program for every simple command.
 */

/** One word with quotes removed, and where it sits in the source (`end` is exclusive). */
export interface ShellWord {
  text: string;
  start: number;
  end: number;
}

/**
 * Splits a shell command into simple commands (at `;`, `&`, `|` and newlines), each a list of words with quotes removed.
 * A quoted prompt stays one word, so `agy -p "ask grok -p"` never reads as a grok call. Inside double quotes `\`
 * escapes only `"` and `\`, so a quoted Windows path keeps its separators.
 */
export function simpleCommands(command: string): ShellWord[][] {
  const commands: ShellWord[][] = [[]];
  let text = '';
  let start = -1;
  const endWord = (end: number) => {
    if (start >= 0) commands.at(-1)!.push({ text, start, end });
    text = '';
    start = -1;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (';&|\n'.includes(ch)) {
      endWord(i);
      if (commands.at(-1)!.length) commands.push([]);
      continue;
    }
    if (/\s/.test(ch)) {
      endWord(i);
      continue;
    }
    if (start < 0) start = i;
    if (ch === "'") {
      const close = command.indexOf("'", i + 1);
      const end = close < 0 ? command.length : close;
      text += command.slice(i + 1, end);
      i = end;
    } else if (ch === '"') {
      let j = i + 1;
      for (; j < command.length && command[j] !== '"'; j++) {
        const escapes = command[j] === '\\' && (command[j + 1] === '"' || command[j + 1] === '\\');
        text += escapes ? command[++j] : command[j];
      }
      i = j;
    } else {
      text += ch;
    }
  }
  endWord(command.length);
  return commands.filter((words) => words.length > 0);
}

/** Words that run the next word as the real command. */
const WRAPPERS = new Set(['env', 'npx', 'time', 'nohup', 'exec', 'command', 'sudo', 'call', 'start']);

/** How many words at `i` only lead up to the real command: an env assignment, a wrapper, or `timeout [duration]`. */
function prefixLength(words: readonly ShellWord[], i: number): number {
  const word = words[i].text;
  if (word === 'timeout') return /^\d/.test(words[i + 1]?.text ?? '') ? 2 : 1;
  return /^[A-Za-z_]\w*=/.test(word) || WRAPPERS.has(word) ? 1 : 0;
}

/**
 * The program name (no directory, no `.exe`/`.cmd`/`.ps1`/`.bat`, lower case) and its arguments, past env assignments
 * and wrappers. A prefix with nothing after it is the program itself, so `timeout 5` runs `timeout`.
 */
export function program(words: readonly ShellWord[]): { name: string; args: readonly ShellWord[] } {
  let i = 0;
  for (let skip = prefixLength(words, i); skip > 0 && i + skip < words.length; skip = prefixLength(words, i)) i += skip;
  const name = (words[i].text.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd|ps1|bat)$/, '');
  return { name, args: words.slice(i + 1) };
}

/** `-p`, `--print`, or either with an inline `=value`. */
export const isPrintFlag = (arg: string) => arg === '-p' || arg === '--print' || /^(-p|--print)=/.test(arg);
