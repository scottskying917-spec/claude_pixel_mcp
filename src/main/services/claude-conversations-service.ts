/**
 * This project's Claude Code conversations for the switch menu's second step (12/8 v2), read from Claude Code's own
 * records (`<projects>/<key>/<id>.jsonl`, the key being the folder it started in). A conversation belongs to the
 * project when it started there or works there now: each line carries the `cwd` of its moment, so the record's head
 * names where it started (where `claude --resume` must run) and its tail where it is now. Records reach tens of MB,
 * so only both ends are read. Claude Code's private format, measured, not published: anything odd gives fewer rows
 * or a warning, never a menu that cannot open. Only the cleaned title and snippet and the start folder leave this
 * module.
 */
import { closeSync, existsSync, fstatSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { isWithin } from '../../shared/cabinet.ts';
import { NO_MESSAGE, conversationSnippet } from '../../shared/conversations.ts';
import type { ConversationEntry } from '../../shared/types.ts';
import type { ConversationSource } from './agy-conversations-service.ts';

/** The newest and four more: `claudeConversationRows` shows no others. */
const ROWS = 5;
/** Records of other folders read at most, newest first, to find one that moved into the project. */
const OTHER_RECORDS = 60;
/** Touched this recently, a conversation is probably still open. */
const ACTIVE_MS = 10 * 60_000;
const HEAD_BYTES = 64 * 1024;
/** Each a fresh read from the end: a huge tool result can sit between the last prompt and the end. */
const TAIL_BYTES = [64 * 1024, 512 * 1024, 4 * 1024 * 1024];
const RECORD = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
/** What Claude Code writes as the user's turn but the user never typed: commands, their output, injected notes. */
const NOT_TYPED =
  /^(?:<(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder|task-notification|user-prompt-submit-hook|bash-input|bash-stdout|bash-stderr)\b|\[Request interrupted by user)/;
const UNREADABLE = '讀不到 Claude Code 的對話紀錄';

/** Claude Code's folder name for a start folder: every character but a letter or digit becomes `-`. */
export const claudeProjectKey = (dir: string): string => resolve(dir).replace(/[^A-Za-z0-9]/g, '-');

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function parseLine(line: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return null;
  }
}

/** One piece of text the user typed: not blank, not a command, its output or an injected note. */
const typed = (text: unknown): string | null => {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  return trimmed === '' || NOT_TYPED.test(trimmed) ? null : trimmed;
};

/**
 * What the user typed, if this record line holds it: Claude Code's `last-prompt` line, or a user turn that is not
 * a tool result, a meta or side-chain line or a compact summary. A turn's text blocks are judged one by one, since
 * Claude Code puts injected notes beside what was typed. Null otherwise.
 */
export function claudeUserText(line: Record<string, unknown>): string | null {
  if (line.type === 'last-prompt') return typed(line.lastPrompt);
  if (line.type !== 'user' || line.isMeta === true || line.isSidechain === true || line.isCompactSummary === true) return null;
  const origin = asRecord(line.origin);
  if (origin !== null && typeof origin.kind === 'string' && origin.kind !== 'human') return null;
  const content = asRecord(line.message)?.content;
  if (!Array.isArray(content)) return typed(content);
  const parts = content.flatMap((block) => {
    const b = asRecord(block);
    const text = b?.type === 'text' ? typed(b.text) : null;
    return text === null ? [] : [text];
  });
  return parts.length > 0 ? parts.join(' ') : null;
}

function readBytes(fd: number, start: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  const read = readSync(fd, buffer, 0, length, start);
  return buffer.subarray(0, read);
}

/** Whole lines only: a read that starts mid-file drops its first, partial line, so no character is cut in half. */
function wholeLines(bytes: Buffer, startsMidFile: boolean, endsMidFile: boolean): string[] {
  let body = bytes;
  if (startsMidFile) {
    const first = body.indexOf(0x0a);
    body = first === -1 ? Buffer.alloc(0) : body.subarray(first + 1);
  }
  if (endsMidFile) {
    const last = body.lastIndexOf(0x0a);
    body = last === -1 ? Buffer.alloc(0) : body.subarray(0, last);
  }
  return body.toString('utf8').split('\n');
}

const absoluteCwd = (line: Record<string, unknown> | null): string | null => (typeof line?.cwd === 'string' && isAbsolute(line.cwd) ? line.cwd : null);

/**
 * The conversation's name, if this line sets one: `custom-title` (`/rename`, `--name`) or `ai-title` (the one Claude
 * Code generates, which its terminal tab shows). Claude Code writes them again each turn, so they sit near the end.
 */
function titleOf(line: Record<string, unknown>): { custom: boolean; text: string } | null {
  const text = line.type === 'custom-title' ? line.customTitle : line.type === 'ai-title' ? line.aiTitle : null;
  return typeof text === 'string' && text.trim() !== '' ? { custom: line.type === 'custom-title', text: text.trim() } : null;
}

export interface ClaudeRecord {
  /** The folder it started in: its first line with a `cwd`. */
  startCwd: string | null;
  /** The folder of its last line with a `cwd`. */
  lastCwd: string | null;
  /** What the user last said, cleaned; `NO_MESSAGE` when nothing was found. */
  snippet: string;
  /**
   * Its name as Claude Code shows it, cleaned: the last `custom-title`, else the last `ai-title`, among the lines read
   * for the rest (never a read of its own, and past what the rest needs only a line that names one is parsed); null
   * when they hold neither.
   */
  title: string | null;
  /** Read to its start: nothing found then means nothing was ever typed in it. */
  readWhole: boolean;
}

/** Both ends of one record, never the whole of it. Throws only when the file cannot be opened. */
export function readClaudeRecord(file: string, homeDir: string): ClaudeRecord {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const head = wholeLines(readBytes(fd, 0, Math.min(size, HEAD_BYTES)), false, size > HEAD_BYTES);
    const startCwd = head.map(parseLine).map(absoluteCwd).find((cwd) => cwd !== null) ?? null;
    let lastCwd: string | null = null;
    let snippet: string | null = null;
    let readWhole = false;
    let custom: string | null = null;
    let generated: string | null = null;
    for (const span of TAIL_BYTES) {
      const start = Math.max(0, size - span);
      const lines = wholeLines(readBytes(fd, start, size - start), start > 0, false);
      // Each span starts again from the end: the titles too, so a later span never mixes with an earlier one's.
      custom = null;
      generated = null;
      for (let i = lines.length - 1; i >= 0 && (lastCwd === null || snippet === null || custom === null); i--) {
        // Once the rest is found, only the titles are left: a line that cannot name one is not worth parsing.
        if (lastCwd !== null && snippet !== null && !lines[i].includes('-title"')) continue;
        const line = parseLine(lines[i]);
        if (line === null) continue;
        lastCwd ??= absoluteCwd(line);
        const named = titleOf(line);
        if (named?.custom) custom ??= named.text;
        else if (named) generated ??= named.text;
        const text: string | null = snippet === null ? claudeUserText(line) : null;
        const shown: string = text === null ? NO_MESSAGE : conversationSnippet(text, homeDir);
        if (shown !== NO_MESSAGE) snippet = shown;
      }
      readWhole = start === 0;
      if ((lastCwd !== null && snippet !== null) || readWhole) break;
    }
    const name = custom ?? generated;
    const title = name === null ? null : conversationSnippet(name, homeDir);
    return { startCwd, lastCwd, snippet: snippet ?? NO_MESSAGE, title: title === NO_MESSAGE ? null : title, readWhole };
  } finally {
    closeSync(fd);
  }
}

interface RecordFile {
  id: string;
  file: string;
  /** The key folder, lowercased: Windows drive letters come either way. */
  key: string;
  mtimeMs: number;
}

/** Every top-level `<uuid>.jsonl` under each key folder (subagents' records sit deeper), newest first, one per id. */
function recordFiles(projectsDir: string): RecordFile[] {
  const found: RecordFile[] = [];
  for (const folder of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    let entries;
    try {
      entries = readdirSync(join(projectsDir, folder.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const match = entry.isFile() ? RECORD.exec(entry.name) : null;
      if (match === null) continue;
      const file = join(projectsDir, folder.name, entry.name);
      try {
        found.push({ id: match[1], file, key: folder.name.toLowerCase(), mtimeMs: statSync(file).mtimeMs });
      } catch {
        // Gone between the listing and now.
      }
    }
  }
  const seen = new Set<string>();
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).filter((r) => !seen.has(r.id) && Boolean(seen.add(r.id)));
}

export function createClaudeConversationsService({ projectsDir, homeDir, now = Date.now }: { projectsDir: string; homeDir: string; now?: () => number }): ConversationSource {
  return {
    load(projectDir) {
      // No records: Claude Code was never used here, which is no fault.
      if (!existsSync(projectsDir)) return { conversations: [], warning: null };
      let records: RecordFile[];
      try {
        records = recordFiles(projectsDir);
      } catch {
        return { conversations: [], warning: UNREADABLE };
      }
      const ownKey = claudeProjectKey(projectDir).toLowerCase();
      const inProject = (cwd: string | null) => cwd !== null && isWithin(projectDir, cwd);
      // The key folder only reads the project for a record with no folder in it: the key loses every character but
      // letters and digits, so `my_project` and `my-project` (or two Chinese names of one length) share it.
      const belongs = (record: ClaudeRecord, own: boolean) =>
        record.startCwd === null && record.lastCwd === null ? own : inProject(record.startCwd) || inProject(record.lastCwd);
      const conversations: ConversationEntry[] = [];
      let others = 0;
      for (const r of records) {
        if (conversations.length >= ROWS) break;
        const own = r.key === ownKey;
        if (!own && others++ >= OTHER_RECORDS) continue;
        let record: ClaudeRecord;
        try {
          record = readClaudeRecord(r.file, homeDir);
        } catch {
          continue;
        }
        if (!belongs(record, own)) continue;
        // Opened and closed with nothing typed: nothing to go back to. A huge record read only in part stays.
        if (record.snippet === NO_MESSAGE && record.readWhole) continue;
        conversations.push({ id: r.id, modifiedMs: r.mtimeMs, active: now() - r.mtimeMs < ACTIVE_MS, snippet: record.snippet, title: record.title, launchCwd: record.startCwd });
      }
      return { conversations, warning: null };
    },
  };
}
