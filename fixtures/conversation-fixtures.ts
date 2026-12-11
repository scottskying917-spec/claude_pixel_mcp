/**
 * Made-up agy and Claude Code conversations (12/8 v2) for unit tests, e2e, the verify journey and demos, written in
 * the shapes the switch menu reads: agy CLI's SQLite files and Claude Code's `.jsonl` records. Every text is demo
 * text. Built at run time, because the folders they name must be each run's own temp project.
 */
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { claudeProjectKey } from '../src/main/services/claude-conversations-service.ts';
import { concatBytes, encodeAgyUserStep, protoField, protoVarint } from '../src/shared/agy-protobuf.ts';
import { HANDOFF_PROMPT } from '../src/shared/model-switch.ts';

export interface SeedAgy {
  id: string;
  /** The folder agy ran in; null leaves the workspace empty, as some of agy's own rows are. */
  workspace: string | null;
  modified: Date;
  /** agy's run status; idle by default. */
  status?: string;
  /** agy's first-message preview; the first message by default. */
  preview?: string;
  /** What the user typed, oldest first; null writes no `conversations/<id>.db`. */
  messages: string[] | null;
}

/** agy's timestamp: UTC, a space, seven fraction digits. */
const agyTime = (at: Date) => `${at.toISOString().slice(0, 19).replace('T', ' ')}.${at.toISOString().slice(20, 23)}0000+00:00`;

/** `conversation_summaries.db` and one SQLite file per conversation, in WAL mode like agy's, closed again. */
export function seedAgyConversations(agyDir: string, conversations: readonly SeedAgy[]): void {
  mkdirSync(join(agyDir, 'conversations'), { recursive: true });
  const index = new DatabaseSync(join(agyDir, 'conversation_summaries.db'));
  try {
    index.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER,
        last_modified_time datetime, workspace_uris TEXT, status TEXT, source TEXT, project_id TEXT, raw_summary BLOB)`);
    const insert = index.prepare('INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const c of conversations) {
      const workspace = c.workspace === null ? '' : JSON.stringify([pathToFileURL(c.workspace).href]);
      insert.run(c.id, '', c.preview ?? c.messages?.[0] ?? '', (c.messages?.length ?? 0) * 2, agyTime(c.modified), workspace, c.status ?? 'CASCADE_RUN_STATUS_IDLE', '', '', null);
      if (c.messages === null) continue;
      const file = new DatabaseSync(join(agyDir, 'conversations', `${c.id}.db`));
      try {
        file.exec(`PRAGMA journal_mode=WAL;
          CREATE TABLE trajectory_meta (trajectory_id TEXT, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);
          CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, has_subtrajectory numeric, metadata BLOB,
            error_details BLOB, permissions BLOB, task_details BLOB, render_info BLOB, step_payload BLOB, step_format INTEGER)`);
        const step = file.prepare('INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?, ?, 3, ?)');
        c.messages.forEach((message, n) => {
          step.run(n * 2, 14, encodeAgyUserStep(message));
          // A model step between the user's: its text must never be taken for what the user said.
          step.run(n * 2 + 1, 15, concatBytes(protoVarint(1, 15), protoField(19, protoField(2, new TextEncoder().encode('Done.')))));
        });
      } finally {
        file.close();
      }
    }
  } finally {
    index.close();
  }
}

export interface SeedClaude {
  id: string;
  /** Where Claude Code started: it names the record's folder and the first `cwd`. */
  startDir: string;
  /** The folder it works in by the end; `startDir` by default. */
  lastCwd?: string;
  /** What the user typed, oldest first. */
  prompts: string[];
  /** Writes `last-prompt` lines as Claude Code does; true by default. */
  lastPromptLines?: boolean;
  modified: Date;
  /** A tool result this big after the last prompt, to push it far from the end. */
  tailNoiseBytes?: number;
  /** The title Claude Code generates (`ai-title`), written after every prompt as Claude Code does. */
  aiTitle?: string;
  /** The name given with `/rename` (`custom-title`), written after every prompt as Claude Code does. */
  customTitle?: string;
}

/** One `.jsonl` record per conversation under `projectsDir/<key of startDir>/`, with the noise a real one carries. */
export function seedClaudeConversations(projectsDir: string, conversations: readonly SeedClaude[]): void {
  for (const c of conversations) {
    const dir = join(projectsDir, claudeProjectKey(c.startDir));
    mkdirSync(dir, { recursive: true });
    const sessionId = c.id;
    const lines: object[] = [{ type: 'mode', mode: 'normal', sessionId }, { type: 'system', subtype: 'init', cwd: c.startDir, sessionId }];
    c.prompts.forEach((prompt, n) => {
      const cwd = n === c.prompts.length - 1 ? (c.lastCwd ?? c.startDir) : c.startDir;
      lines.push(
        { type: 'user', message: { role: 'user', content: n % 2 === 0 ? prompt : [{ type: 'text', text: prompt }] }, cwd, sessionId, origin: { kind: 'human' } },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }, cwd, sessionId },
        { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_demo', content: 'ok' }] }, cwd, sessionId },
        { type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-caveat>Caveat: demo</local-command-caveat>' }, cwd, sessionId },
        { type: 'user', message: { role: 'user', content: '<command-name>/demo</command-name>' }, cwd, sessionId },
      );
      if (c.lastPromptLines !== false) lines.push({ type: 'last-prompt', lastPrompt: prompt.replace(/\s*\n\s*/g, ' '), sessionId });
      if (c.customTitle !== undefined) lines.push({ type: 'custom-title', customTitle: c.customTitle, sessionId }, { type: 'agent-name', agentName: c.customTitle, sessionId });
      if (c.aiTitle !== undefined) lines.push({ type: 'ai-title', aiTitle: c.aiTitle, sessionId });
    });
    if (c.tailNoiseBytes) {
      lines.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_big', content: '資'.repeat(Math.ceil(c.tailNoiseBytes / 3)) }] }, cwd: c.lastCwd ?? c.startDir, sessionId });
    }
    const file = join(dir, `${c.id}.jsonl`);
    writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
    utimesSync(file, c.modified, c.modified);
  }
}

// ---- The standard demo set: e2e, the verify journey and demos ----

const agyId = (n: number) => `a1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const claudeId = (n: number) => `c1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const DEMO_AGY = {
  /** The newest, running: the user's last message after the hand-off. */
  recent: agyId(1),
  /** Only the hand-off prompt: shown as 接手未完成的工作. */
  handoff: agyId(2),
  /** Run in a subfolder of the project; its last message is only a picture, so the one before it shows. */
  subfolder: agyId(3),
  /** Never offered: a `/plan` run, another project, a row without its conversation file. */
  plan: agyId(4),
  otherProject: agyId(5),
  orphan: agyId(6),
} as const;

export const DEMO_CLAUDE = {
  /** The conversation in use: started in another folder, working in the project, touched a minute ago. */
  current: claudeId(1),
  /** Started in the project three hours ago, before Claude Code wrote `last-prompt` lines. */
  older: claudeId(2),
  /** Never offered: newer than `older`, but another project's. */
  otherProject: claudeId(3),
} as const;

/** What the user last said in each offered conversation, by id. */
export const DEMO_SNIPPETS: Readonly<Record<string, string>> = {
  [DEMO_AGY.recent]: '測試失敗的那三個先修好再跑一次',
  [DEMO_AGY.handoff]: '接手未完成的工作',
  [DEMO_AGY.subfolder]: 'README 的安裝說明幫我改短一點',
  [DEMO_CLAUDE.current]: '切換時要顯示現在的對話紀錄',
  [DEMO_CLAUDE.older]: '先把 README 的狀態更新',
};

/** The title Claude Code generated for the conversation in use (12/10 對話標題); `older` predates titles. */
export const DEMO_CLAUDE_TITLE = '切換選單顯示對話標題';

/** What each offered conversation's row starts with, by id: its title when it has one, else what the user last said. */
export const DEMO_ROWS: Readonly<Record<string, string>> = { ...DEMO_SNIPPETS, [DEMO_CLAUDE.current]: DEMO_CLAUDE_TITLE };

/**
 * The standard set in an isolated data dir: agy's in `agy/`, Claude Code's in `claude-projects/`. `startDir` is the
 * folder the conversation in use started in, outside the project; it is created, so a resume can run there.
 */
export function seedDemoConversations({ dataDir, projectDir, startDir, otherDir, now = new Date() }: {
  dataDir: string;
  projectDir: string;
  startDir: string;
  /** Another project's folder; never offered. */
  otherDir: string;
  now?: Date;
}): void {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  mkdirSync(startDir, { recursive: true });
  seedAgyConversations(join(dataDir, 'agy'), [
    { id: DEMO_AGY.recent, workspace: projectDir, modified: ago(3), status: 'CASCADE_RUN_STATUS_RUNNING', messages: [HANDOFF_PROMPT, DEMO_SNIPPETS[DEMO_AGY.recent]] },
    { id: DEMO_AGY.handoff, workspace: projectDir, modified: ago(24 * 60), messages: [HANDOFF_PROMPT] },
    { id: DEMO_AGY.subfolder, workspace: join(projectDir, 'docs'), modified: ago(2 * 24 * 60), messages: [DEMO_SNIPPETS[DEMO_AGY.subfolder], '[Image #1]'] },
    { id: DEMO_AGY.plan, workspace: projectDir, modified: ago(1), messages: ['/plan Review a small demo change. Read only.'] },
    { id: DEMO_AGY.otherProject, workspace: otherDir, modified: ago(2), messages: ['別的專案的對話'] },
    { id: DEMO_AGY.orphan, workspace: projectDir, modified: ago(4), messages: null },
  ]);
  seedClaudeConversations(join(dataDir, 'claude-projects'), [
    { id: DEMO_CLAUDE.current, startDir, lastCwd: projectDir, prompts: ['先看圖片再決定 [Image #1]', DEMO_SNIPPETS[DEMO_CLAUDE.current]], aiTitle: DEMO_CLAUDE_TITLE, modified: ago(1) },
    { id: DEMO_CLAUDE.older, startDir: projectDir, prompts: [DEMO_SNIPPETS[DEMO_CLAUDE.older]], lastPromptLines: false, modified: ago(180) },
    { id: DEMO_CLAUDE.otherProject, startDir: otherDir, prompts: ['別的專案'], modified: ago(30) },
  ]);
}
