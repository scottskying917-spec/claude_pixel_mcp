import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_AGY, DEMO_SNIPPETS, seedAgyConversations, seedDemoConversations } from '../../../fixtures/conversation-fixtures.ts';
import { HANDOFF_PROMPT } from '../../shared/model-switch.ts';
import { agyTimeMs, createAgyConversationsService, workspaceFolders } from './agy-conversations-service.ts';

const HOME = 'C:\\Users\\demo-user';
const id = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let dir: string;
let agyDir: string;
let project: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-agy-conversations-'));
  agyDir = join(dir, 'data', 'agy');
  project = join(dir, 'switch project; 中文 demo');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const load = () => createAgyConversationsService({ agyDir, homeDir: HOME }).load(project);
const files = (folder: string) => readdirSync(folder).sort();

describe('createAgyConversationsService', () => {
  it('lists only this project and its subfolders, newest first, with what the user last said', () => {
    seedDemoConversations({ dataDir: join(dir, 'data'), projectDir: project, startDir: join(dir, 'start'), otherDir: join(dir, 'other project') });
    const { conversations, warning } = load();
    expect(warning).toBeNull();
    expect(conversations.map((c) => c.id)).toEqual([DEMO_AGY.recent, DEMO_AGY.handoff, DEMO_AGY.subfolder]);
    expect(conversations.map((c) => c.snippet)).toEqual([DEMO_AGY.recent, DEMO_AGY.handoff, DEMO_AGY.subfolder].map((k) => DEMO_SNIPPETS[k]));
    expect(conversations.map((c) => c.active)).toEqual([true, false, false]);
    expect(conversations.every((c) => c.launchCwd === null)).toBe(true);
    expect(conversations[0].modifiedMs).toBeGreaterThan(conversations[1].modifiedMs);
  });

  it('keeps the six newest, so the menu shows the newest and five more', () => {
    const now = Date.now();
    seedAgyConversations(agyDir, [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: id(n), workspace: project, modified: new Date(now - n * 60_000), messages: [`訊息${n}`] })));
    expect(load().conversations.map((c) => c.snippet)).toEqual(['訊息1', '訊息2', '訊息3', '訊息4', '訊息5', '訊息6']);
  });

  it('matches the folder whatever the case or slashes, but never a parent or a look-alike sibling', () => {
    const now = new Date();
    seedAgyConversations(agyDir, [
      { id: id(1), workspace: project.toUpperCase(), modified: now, messages: ['大寫路徑'] },
      { id: id(2), workspace: dir, modified: now, messages: ['上層資料夾'] },
      { id: id(3), workspace: `${project}x`, modified: now, messages: ['相似名稱'] },
      { id: id(4), workspace: null, modified: now, messages: ['沒有資料夾'] },
    ]);
    expect(load().conversations.map((c) => c.snippet)).toEqual(['大寫路徑']);
  });

  it('shows no message, not a model reply, for a conversation whose user steps hold no text', () => {
    seedAgyConversations(agyDir, [{ id: id(1), workspace: project, modified: new Date(), messages: ['[Image #1]', '[Image #2]'] }]);
    expect(load().conversations.map((c) => c.snippet)).toEqual(['（沒有訊息）']);
  });

  it('leaves out a conversation nobody typed in: an empty one, or a run agy started itself', () => {
    const now = Date.now();
    seedAgyConversations(agyDir, [
      { id: id(1), workspace: project, modified: new Date(now), messages: [] },
      { id: id(2), workspace: project, modified: new Date(now - 60_000), messages: ['有打字的'] },
    ]);
    expect(load().conversations.map((c) => c.snippet)).toEqual(['有打字的']);
  });

  it('leaves out a /plan run even after agy rewrote its preview into a title (Neon review v2)', () => {
    const now = Date.now();
    seedAgyConversations(agyDir, [
      { id: id(1), workspace: project, modified: new Date(now), preview: 'Review A Small Change', messages: ['/plan Review a small demo change.', '/plan Check the fix.'] },
      { id: id(2), workspace: project, modified: new Date(now - 60_000), preview: '', messages: ['/plan Research a demo topic.'] },
      { id: id(3), workspace: project, modified: new Date(now - 120_000), messages: ['先修 bug', '/plan 之後再規劃'] },
    ]);
    expect(load().conversations.map((c) => c.id)).toEqual([id(3)]);
  });

  it('takes the conversation file time when agy wrote year 1', () => {
    seedAgyConversations(agyDir, [
      { id: id(1), workspace: project, modified: new Date('0001-01-01T00:00:00Z'), messages: ['沒有時間的'] },
      { id: id(2), workspace: project, modified: new Date(Date.now() - 3_600_000), messages: ['一小時前'] },
    ]);
    const [first, second] = load().conversations;
    expect([first.snippet, second.snippet]).toEqual(['沒有時間的', '一小時前']);
    expect(Math.abs(first.modifiedMs - Date.now())).toBeLessThan(60_000);
  });

  it('names the office hand-off prompt', () => {
    seedAgyConversations(agyDir, [{ id: id(1), workspace: project, modified: new Date(), messages: [HANDOFF_PROMPT] }]);
    expect(load().conversations[0].snippet).toBe('接手未完成的工作');
  });

  it('has no conversation and no warning when agy CLI was never used', () => {
    expect(load()).toEqual({ conversations: [], warning: null });
  });

  it('warns and offers nothing when the index cannot be read', () => {
    mkdirSync(agyDir, { recursive: true });
    writeFileSync(join(agyDir, 'conversation_summaries.db'), 'not a database at all, just text');
    expect(load()).toEqual({ conversations: [], warning: '讀不到 agy 的對話清單，只能開新對話' });
  });

  it('a torn conversation file costs only its own row its message', () => {
    const now = Date.now();
    seedAgyConversations(agyDir, [
      { id: id(1), workspace: project, modified: new Date(now), messages: ['壞掉的'] },
      { id: id(2), workspace: project, modified: new Date(now - 60_000), messages: ['好的'] },
    ]);
    writeFileSync(join(agyDir, 'conversations', `${id(1)}.db`), 'torn');
    expect(load().conversations.map((c) => c.snippet)).toEqual(['（沒有訊息）', '好的']);
  });

  it('leaves no file behind and holds no lock once it has read', () => {
    seedDemoConversations({ dataDir: join(dir, 'data'), projectDir: project, startDir: join(dir, 'start'), otherDir: join(dir, 'other project') });
    const before = [files(agyDir), files(join(agyDir, 'conversations'))];
    load();
    expect([files(agyDir), files(join(agyDir, 'conversations'))]).toEqual(before);
    // Windows refuses to delete a file a connection still holds.
    rmSync(agyDir, { recursive: true });
  });

  it('sees rows agy is writing right now, before they reach the main file', () => {
    const now = Date.now();
    seedAgyConversations(agyDir, [
      { id: id(1), workspace: project, modified: new Date(now - 60_000), messages: ['舊的'] },
      { id: id(2), workspace: project, modified: new Date(now), messages: ['剛寫的'] },
    ]);
    const index = join(agyDir, 'conversation_summaries.db');
    const take = new DatabaseSync(index);
    const row = take.prepare('SELECT * FROM conversation_summaries WHERE conversation_id = ?').get(id(2))!;
    take.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(id(2));
    take.close();
    // agy's open connection: the row goes back only into the -wal, never checkpointed while it is open.
    const live = new DatabaseSync(index);
    try {
      live.exec('PRAGMA wal_autocheckpoint=0;');
      live.prepare('INSERT INTO conversation_summaries (conversation_id, preview, last_modified_time, workspace_uris, status) VALUES (?, ?, ?, ?, ?)')
        .run(row.conversation_id, row.preview, row.last_modified_time, row.workspace_uris, 'CASCADE_RUN_STATUS_RUNNING');
      expect(files(agyDir)).toContain('conversation_summaries.db-wal');
      expect(load().conversations.map((c) => [c.snippet, c.active])).toEqual([
        ['剛寫的', true],
        ['舊的', false],
      ]);
    } finally {
      live.close();
    }
  });
});

describe('agyTimeMs', () => {
  it('reads agy UTC time with seven fraction digits, and plain forms', () => {
    expect(agyTimeMs('2026-12-08 12:57:21.4538998+00:00')).toBe(Date.UTC(2026, 11, 8, 12, 57, 21, 453));
    expect(agyTimeMs('2026-12-08 12:57:21+00:00')).toBe(Date.UTC(2026, 11, 8, 12, 57, 21));
    expect(agyTimeMs('2026-12-08T12:57:21Z')).toBe(Date.UTC(2026, 11, 8, 12, 57, 21));
  });

  it('is null for anything else', () => {
    for (const raw of ['', 'yesterday', '12/08 12:57', null, 5, undefined]) expect(agyTimeMs(raw), String(raw)).toBeNull();
  });
});

describe('workspaceFolders', () => {
  // A file URL decodes to this platform's own path: a drive path on Windows, a `/` path elsewhere.
  const windows = sep === '\\';
  const root = windows ? 'C:\\' : '/';
  const fileUrl = (path: string) => `file://${windows ? '/C:' : ''}${path}`;

  it('decodes percent-encoded file URLs', () => {
    const folder = windows ? 'C:\\Users\\demo\\switch project; 中文' : '/home/demo/switch project; 中文';
    expect(workspaceFolders(JSON.stringify([pathToFileURL(folder).href]))).toEqual([folder]);
    expect(workspaceFolders(JSON.stringify([fileUrl('/a%20b/c%3B%20d')]))).toEqual([join(root, 'a b', 'c; d')]);
  });

  it('gives none for an empty, broken or odd value, and skips a bad entry', () => {
    for (const raw of ['', 'not json', '{}', '[1]', null, 7]) expect(workspaceFolders(raw), String(raw)).toEqual([]);
    expect(workspaceFolders(JSON.stringify(['https://example.com/x', fileUrl('/ok')]))).toEqual([join(root, 'ok')]);
  });
});
