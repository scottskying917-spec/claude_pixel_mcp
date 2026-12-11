/**
 * This project's agy conversations for the switch menu's second step (12/8 v2), read from agy CLI's own files and
 * nothing else: `conversation_summaries.db` says which folder each ran in, and `conversations/<id>.db` holds what
 * the user typed. Both are agy's private format, measured, not published: anything that fails to read gives fewer
 * rows or a warning, never a menu that cannot open. Read only and leaving no file behind (`openReadOnly`); only the
 * cleaned snippet leaves this module, and nothing is cached.
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { agyUserText } from '../../shared/agy-protobuf.ts';
import { isWithin } from '../../shared/cabinet.ts';
import { NO_MESSAGE, conversationSnippet, isPlanText, isValidConversationId } from '../../shared/conversations.ts';
import type { ConversationEntry } from '../../shared/types.ts';

/** The second step's conversations for one controller, newest first, and a note when they could not be read. */
export interface ConversationList {
  conversations: ConversationEntry[];
  warning: string | null;
}

export interface ConversationSource {
  /** Never throws: a source it cannot read gives no conversations and a warning. */
  load(projectDir: string): ConversationList;
}

/** The newest and five more: `agyConversationRows` shows no others. */
const ROWS = 6;
/** Conversation files opened at most per load, newest first, to find six the user typed in. */
const FILES_READ = 30;
/** agy writes year 1 for a conversation it never summed up; its file's own time stands in. */
const EARLIEST_MS = Date.UTC(2000, 0, 1);
/** How many of the user's last steps to try before a conversation reads as having no message. */
const USER_STEPS = 10;
/** agy marks a finished run IDLE; a running one has not been seen yet, so only these words count. */
const RUNNING = /RUNNING|ACTIVE|IN_PROGRESS|BUSY/i;
const UNREADABLE = '讀不到 agy 的對話清單，只能開新對話';

/**
 * agy's SQLite file, read only, leaving nothing behind (measured 12/8 on Node 24 and 26). While agy has it open its
 * `-wal` exists, and a plain read-only connection sees agy's latest rows. Without one the file is whole, and
 * `immutable` keeps SQLite from creating the `-wal` and `-shm` a read-only connection would otherwise leave.
 */
export function openReadOnly(file: string): DatabaseSync {
  if (existsSync(`${file}-wal`)) return new DatabaseSync(file, { readOnly: true, timeout: 500 });
  const url = pathToFileURL(file);
  url.searchParams.set('immutable', '1');
  return new DatabaseSync(url, { readOnly: true });
}

function withDatabase<T>(file: string, read: (db: DatabaseSync) => T): T {
  const db = openReadOnly(file);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** agy's `2026-12-08 12:57:21.4538998+00:00` (UTC, seven fraction digits) as epoch ms; null for anything else. */
export function agyTimeMs(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const iso = raw.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(iso) ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** The folders in agy's `workspace_uris` (a JSON list of `file:` URLs, percent-encoded); none for anything odd. */
export function workspaceFolders(raw: unknown): string[] {
  try {
    const uris: unknown = JSON.parse(typeof raw === 'string' ? raw : '');
    if (!Array.isArray(uris)) return [];
    return uris.flatMap((uri) => {
      try {
        return typeof uri === 'string' ? [fileURLToPath(uri)] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

const userText = (payload: unknown): string | null => (payload instanceof Uint8Array ? agyUserText(payload) : null);

/**
 * What the user last said in one conversation file, cleaned; a step holding only a picture gives way to the one
 * before. Null when there is nothing to go back to: the user never typed in it (an empty one, or a run agy started
 * itself), or it began as a `/plan` run, whatever agy's preview has become since. A file that cannot be read, or
 * user steps it cannot decode, read as `NO_MESSAGE`, so a new agy format keeps the rows.
 */
function lastSnippet(file: string, homeDir: string): string | null {
  try {
    const { first, payloads } = withDatabase(file, (db) => ({
      first: db.prepare('SELECT step_payload FROM steps WHERE step_type = 14 ORDER BY idx LIMIT 1').get(),
      payloads: db.prepare('SELECT step_payload FROM steps WHERE step_type = 14 ORDER BY idx DESC LIMIT ?').all(USER_STEPS),
    }));
    const opening = userText(first?.step_payload);
    if (payloads.length === 0 || (opening !== null && isPlanText(opening))) return null;
    for (const { step_payload: payload } of payloads) {
      const snippet = conversationSnippet(userText(payload), homeDir);
      if (snippet !== NO_MESSAGE) return snippet;
    }
  } catch {
    // Locked, torn or reshaped by a new agy: this row only reads as having no message.
  }
  return NO_MESSAGE;
}

/** agy's time when it is real, else the conversation file's. */
function modifiedMs(raw: unknown, file: string): number | null {
  const ms = agyTimeMs(raw);
  if (ms !== null && ms >= EARLIEST_MS) return ms;
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

export function createAgyConversationsService({ agyDir, homeDir }: { agyDir: string; homeDir: string }): ConversationSource {
  return {
    load(projectDir) {
      const index = join(agyDir, 'conversation_summaries.db');
      // No index: agy CLI was never used here, which is no fault.
      if (!existsSync(index)) return { conversations: [], warning: null };
      let rows: Record<string, unknown>[];
      try {
        rows = withDatabase(index, (db) => db.prepare('SELECT conversation_id, preview, workspace_uris, status, last_modified_time FROM conversation_summaries').all());
      } catch {
        return { conversations: [], warning: UNREADABLE };
      }
      const file = (id: string) => join(agyDir, 'conversations', `${id}.db`);
      const found = rows.flatMap((row) => {
        const id = row.conversation_id;
        if (typeof id !== 'string' || !isValidConversationId(id)) return [];
        if (typeof row.preview === 'string' && isPlanText(row.preview)) return [];
        if (!workspaceFolders(row.workspace_uris).some((folder) => isWithin(projectDir, folder))) return [];
        // agy's index outlives conversations it has cleaned up; only one with its file can be resumed.
        if (!existsSync(file(id))) return [];
        const ms = modifiedMs(row.last_modified_time, file(id));
        return ms === null ? [] : [{ id, modifiedMs: ms, active: typeof row.status === 'string' && RUNNING.test(row.status) }];
      });
      const conversations: ConversationEntry[] = [];
      for (const c of found.sort((a, b) => b.modifiedMs - a.modifiedMs).slice(0, FILES_READ)) {
        const snippet = lastSnippet(file(c.id), homeDir);
        if (snippet !== null) conversations.push({ ...c, snippet, title: null, launchCwd: null });
        if (conversations.length >= ROWS) break;
      }
      return { conversations, warning: null };
    },
  };
}
