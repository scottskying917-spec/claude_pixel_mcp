import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_CLAUDE, DEMO_CLAUDE_TITLE, DEMO_SNIPPETS, seedClaudeConversations, seedDemoConversations } from '../../../fixtures/conversation-fixtures.ts';
import { claudeProjectKey, claudeUserText, createClaudeConversationsService, readClaudeRecord } from './claude-conversations-service.ts';

const HOME = 'C:\\Users\\demo-user';
const id = (n: number) => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let dir: string;
let projectsDir: string;
let project: string;
let start: string;
let now: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pixel-office-claude-conversations-'));
  projectsDir = join(dir, 'data', 'claude-projects');
  project = join(dir, 'switch project; 中文 demo');
  start = join(dir, 'parent launch');
  now = Date.now();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const load = () => createClaudeConversationsService({ projectsDir, homeDir: HOME, now: () => now }).load(project);
const ago = (minutes: number) => new Date(now - minutes * 60_000);

describe('createClaudeConversationsService', () => {
  it('lists the conversation in use though it started elsewhere, and this folder own, newest first', () => {
    seedDemoConversations({ dataDir: join(dir, 'data'), projectDir: project, startDir: start, otherDir: join(dir, 'other project'), now: new Date(now) });
    const { conversations, warning } = load();
    expect(warning).toBeNull();
    expect(conversations.map((c) => c.id)).toEqual([DEMO_CLAUDE.current, DEMO_CLAUDE.older]);
    expect(conversations.map((c) => c.snippet)).toEqual([DEMO_SNIPPETS[DEMO_CLAUDE.current], DEMO_SNIPPETS[DEMO_CLAUDE.older]]);
    expect(conversations.map((c) => c.title)).toEqual([DEMO_CLAUDE_TITLE, null]);
    expect(conversations.map((c) => c.launchCwd)).toEqual([start, project]);
    expect(conversations.map((c) => c.active)).toEqual([true, false]);
  });

  it("takes the conversation's name as Claude Code shows it: the one given with /rename over the generated one, cleaned (12/10 對話標題)", () => {
    seedClaudeConversations(projectsDir, [
      { id: id(1), startDir: project, prompts: ['一', '二'], aiTitle: '自動產生的標題', customTitle: '自己取的名字', modified: ago(1) },
      { id: id(2), startDir: project, prompts: ['三'], aiTitle: `看 ${HOME}\\secret 的設定`, modified: ago(2) },
      { id: id(3), startDir: project, prompts: ['沒有標題的對話'], modified: ago(3) },
      { id: id(4), startDir: project, prompts: ['空白標題'], aiTitle: '   ', modified: ago(4) },
    ]);
    const { conversations } = load();
    expect(conversations.map((c) => c.title)).toEqual(['自己取的名字', '看 ~\\secret 的設定', null, null]);
    expect(conversations.map((c) => c.snippet)).toEqual(['二', '三', '沒有標題的對話', '空白標題']);
  });

  it('keeps the five newest of this project', () => {
    seedClaudeConversations(projectsDir, [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: id(n), startDir: project, prompts: [`第${n}個`], modified: ago(n * 20) })));
    expect(load().conversations.map((c) => c.snippet)).toEqual(['第1個', '第2個', '第3個', '第4個', '第5個']);
  });

  it('takes one started in a subfolder, never one in a parent or a look-alike sibling', () => {
    seedClaudeConversations(projectsDir, [
      { id: id(1), startDir: join(project, 'docs'), prompts: ['子資料夾'], modified: ago(1) },
      { id: id(2), startDir: dir, prompts: ['上層資料夾'], modified: ago(2) },
      { id: id(3), startDir: `${project}x`, prompts: ['相似名稱'], modified: ago(3) },
    ]);
    expect(load().conversations.map((c) => [c.snippet, c.launchCwd])).toEqual([['子資料夾', join(project, 'docs')]]);
  });

  it('finds the last prompt behind a 3 MB tool result, Chinese cut nowhere', () => {
    seedClaudeConversations(projectsDir, [{ id: id(1), startDir: project, prompts: ['前一句', '最後一句中文訊息'], modified: ago(1), tailNoiseBytes: 3_000_000 }]);
    expect(load().conversations.map((c) => c.snippet)).toEqual(['最後一句中文訊息']);
  });

  it('never takes another project whose folder name maps to the same key (Neon review v2)', () => {
    // `my_project` and `my-project` share Claude Code's key; so do two Chinese names of one length.
    project = join(dir, 'my_project');
    seedClaudeConversations(projectsDir, [
      { id: id(1), startDir: join(dir, 'my-project'), prompts: ['別的專案'], modified: ago(1) },
      { id: id(2), startDir: project, prompts: ['這個專案'], modified: ago(2) },
    ]);
    expect(claudeProjectKey(join(dir, 'my-project'))).toBe(claudeProjectKey(project));
    expect(load().conversations.map((c) => c.snippet)).toEqual(['這個專案']);
  });

  it('marks only one touched in the last ten minutes as in use', () => {
    seedClaudeConversations(projectsDir, [
      { id: id(1), startDir: project, prompts: ['九分鐘前'], modified: ago(9) },
      { id: id(2), startDir: project, prompts: ['十一分鐘前'], modified: ago(11) },
    ]);
    expect(load().conversations.map((c) => c.active)).toEqual([true, false]);
  });

  it('ignores subagent records, odd file names and lines that do not parse', () => {
    seedClaudeConversations(projectsDir, [{ id: id(1), startDir: project, prompts: ['主對話'], modified: ago(5) }]);
    const key = join(projectsDir, claudeProjectKey(project));
    mkdirSync(join(key, id(1), 'subagents'), { recursive: true });
    writeFileSync(join(key, id(1), 'subagents', `${id(2)}.jsonl`), JSON.stringify({ type: 'last-prompt', lastPrompt: '子代理', cwd: project }));
    writeFileSync(join(key, 'notes.jsonl'), JSON.stringify({ type: 'last-prompt', lastPrompt: '不是對話', cwd: project }));
    appendFileSync(join(key, `${id(1)}.jsonl`), '{"type":"user", broken\n');
    utimesSync(join(key, `${id(1)}.jsonl`), ago(5), ago(5));
    expect(load().conversations.map((c) => c.snippet)).toEqual(['主對話']);
  });

  it('leaves out a conversation opened and closed with nothing typed', () => {
    seedClaudeConversations(projectsDir, [
      { id: id(1), startDir: project, prompts: [], modified: ago(1) },
      { id: id(2), startDir: project, prompts: ['有打字的'], modified: ago(2) },
    ]);
    expect(load().conversations.map((c) => c.snippet)).toEqual(['有打字的']);
  });

  it('keeps a huge record whose last prompt lies beyond what it reads, as having no message', () => {
    seedClaudeConversations(projectsDir, [{ id: id(1), startDir: project, prompts: ['太遠了'], modified: ago(1), tailNoiseBytes: 5_000_000 }]);
    expect(load().conversations.map((c) => c.snippet)).toEqual(['（沒有訊息）']);
  });

  it('has no conversation and no warning when Claude Code was never used', () => {
    expect(load()).toEqual({ conversations: [], warning: null });
  });

  it('warns when the folder cannot be listed', () => {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(projectsDir, 'a file where a folder should be');
    expect(load()).toEqual({ conversations: [], warning: '讀不到 Claude Code 的對話紀錄' });
  });
});

describe('claudeUserText', () => {
  it('reads the last-prompt line and a typed turn, as a string or text blocks', () => {
    expect(claudeUserText({ type: 'last-prompt', lastPrompt: '最後一句' })).toBe('最後一句');
    expect(claudeUserText({ type: 'user', message: { content: '字串' }, origin: { kind: 'human' } })).toBe('字串');
    expect(claudeUserText({ type: 'user', message: { content: [{ type: 'image' }, { type: 'text', text: '看圖' }] } })).toBe('看圖');
  });

  it.each([
    [{ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }],
    [{ type: 'user', isMeta: true, message: { content: 'meta' } }],
    [{ type: 'user', isSidechain: true, message: { content: 'side' } }],
    [{ type: 'user', isCompactSummary: true, message: { content: 'summary' } }],
    [{ type: 'user', origin: { kind: 'task-notification' }, message: { content: 'note' } }],
    [{ type: 'user', message: { content: '<command-name>/clear</command-name>' } }],
    [{ type: 'user', message: { content: '<local-command-stdout>done</local-command-stdout>' } }],
    [{ type: 'user', message: { content: '<system-reminder>x</system-reminder>' } }],
    [{ type: 'user', message: { content: '<task-notification>x</task-notification>' } }],
    [{ type: 'user', message: { content: '[Request interrupted by user for tool use]' } }],
    [{ type: 'user', message: { content: '   ' } }],
    [{ type: 'assistant', message: { content: [{ type: 'text', text: 'reply' }] } }],
    [{ type: 'last-prompt', lastPrompt: 7 }],
    [{ type: 'last-prompt', lastPrompt: '<command-name>/clear</command-name>' }],
    [{ type: 'user', message: { content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }, { type: 'text', text: '  ' }] } }],
  ])('is null for %j', (line) => {
    expect(claudeUserText(line)).toBeNull();
  });
});

describe('claudeUserText with injected blocks (Neon review v2)', () => {
  it('judges each text block alone: an injected note before or after what was typed is dropped, the typed text kept', () => {
    const turn = (...texts: string[]) => ({ type: 'user', message: { content: texts.map((text) => ({ type: 'text', text })) } });
    expect(claudeUserText(turn('<system-reminder>note</system-reminder>', '真的打的字'))).toBe('真的打的字');
    expect(claudeUserText(turn('真的打的字', '<user-prompt-submit-hook>hook</user-prompt-submit-hook>'))).toBe('真的打的字');
    expect(claudeUserText(turn('[Image #1]', '<system-reminder>note</system-reminder>'))).toBe('[Image #1]');
  });
});

describe('readClaudeRecord', () => {
  it('reads the start folder from the head and the current one from the tail', () => {
    seedClaudeConversations(projectsDir, [{ id: id(1), startDir: start, lastCwd: project, prompts: ['a', 'b'], modified: ago(1) }]);
    const record = readClaudeRecord(join(projectsDir, claudeProjectKey(start), `${id(1)}.jsonl`), HOME);
    expect(record).toEqual({ startCwd: start, lastCwd: project, snippet: 'b', title: null, readWhole: true });
  });

  it('takes a title only from the lines it reads for the rest: one before a huge tool result costs no read of its own', () => {
    seedClaudeConversations(projectsDir, [{ id: id(1), startDir: project, prompts: ['a'], aiTitle: '前面的標題', tailNoiseBytes: 80 * 1024, modified: ago(1) }]);
    const file = join(projectsDir, claudeProjectKey(project), `${id(1)}.jsonl`);
    // The tool result pushes the prompt and the title past the first 64 KB: the next span finds both.
    expect(readClaudeRecord(file, HOME)).toMatchObject({ snippet: 'a', title: '前面的標題', readWhole: true });
  });

  it('past the prompt and the folder, parses only the lines that may name the conversation (審查第 1 點)', () => {
    const dir = join(projectsDir, claudeProjectKey(project));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${id(1)}.jsonl`);
    const sessionId = id(1);
    const filler = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'FILLER-MARK '.repeat(12) }] }, cwd: project, sessionId };
    const lines = [
      { type: 'system', subtype: 'init', cwd: project, sessionId },
      // Keeps the head's read away from the end's.
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_pad', content: 'x'.repeat(100 * 1024) }] }, cwd: project, sessionId },
      { type: 'ai-title', aiTitle: '最後的標題', sessionId },
      ...Array.from({ length: 150 }, () => filler),
      { type: 'user', message: { role: 'user', content: 'a' }, cwd: project, sessionId, origin: { kind: 'human' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }, cwd: project, sessionId },
    ];
    writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect(readClaudeRecord(file, HOME)).toMatchObject({ lastCwd: project, snippet: 'a', title: '最後的標題', readWhole: false });
      expect(parse.mock.calls.filter(([text]) => String(text).includes('FILLER-MARK'))).toEqual([]);
    } finally {
      parse.mockRestore();
    }
  });
});

describe('claudeProjectKey', () => {
  it('turns every character but a letter or digit into a dash, as Claude Code names its folders', () => {
    expect(claudeProjectKey('C:\\Users\\demo\\Work\\project\\claude_pixel_mcp')).toBe('C--Users-demo-Work-project-claude-pixel-mcp');
    expect(claudeProjectKey('C:\\a b;中\\')).toBe('C--a-b--');
  });
});
