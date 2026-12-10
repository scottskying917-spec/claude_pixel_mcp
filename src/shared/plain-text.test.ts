import { describe, expect, it } from 'vitest';
import type { AgentState } from './types.ts';
import { plainPhrase, type PhraseFields } from './plain-text.ts';

const fields = (over: Partial<PhraseFields>): PhraseFields => ({ event: 'PreToolUse', tool_name: null, notification_type: null, is_verify: null, state: null, ...over });

describe('plainPhrase', () => {
  it.each([
    ['Read', '讀檔案'],
    ['NotebookRead', '讀檔案'],
    ['Grep', '搜尋程式碼'],
    ['Glob', '搜尋程式碼'],
    ['LS', '搜尋程式碼'],
    ['Edit', '修改檔案'],
    ['Write', '修改檔案'],
    ['MultiEdit', '修改檔案'],
    ['NotebookEdit', '修改檔案'],
    ['Bash', '執行指令'],
    ['PowerShell', '執行指令'],
    ['WebFetch', '查資料'],
    ['WebSearch', '查資料'],
    ['Agent', '指派子代理'],
    ['Task', '指派子代理'],
    ['AskUserQuestion', '等你回覆'],
    // agy's tools (.ai/agy-hook-measurement.md), with the older names it may still send.
    ['read_file', '讀檔案'],
    ['view_file', '讀檔案'],
    ['edit_file', '修改檔案'],
    ['write_file', '修改檔案'],
    ['write_to_file', '修改檔案'],
    ['replace_file_content', '修改檔案'],
    ['run_command', '執行指令'],
    ['search_web', '查資料'],
    ['invoke_subagent', '指派子代理'],
    ['define_subagent', '指派子代理'],
    ['manage_subagents', '指派子代理'],
    ['ask_question', '等你回覆'],
  ])('names a %s call as %s, before and after it runs', (tool_name, phrase) => {
    expect(plainPhrase(fields({ event: 'PreToolUse', tool_name }))).toBe(phrase);
    expect(plainPhrase(fields({ event: 'PostToolUse', tool_name }))).toBe(phrase);
  });

  it('tells a verifying Skill from any other Skill', () => {
    expect(plainPhrase(fields({ tool_name: 'Skill', is_verify: true }))).toBe('執行驗證');
    expect(plainPhrase(fields({ tool_name: 'Skill', is_verify: false }))).toBe('執行技能');
    expect(plainPhrase(fields({ tool_name: 'Skill' }))).toBe('執行技能');
  });

  it.each(['mcp__github__create_issue', 'mcp_github_create_issue', 'manage_task', 'TaskCreate', 'constructor', 'toString', '__proto__'])('calls the unknown tool %s only 使用工具', (tool_name) => {
    expect(plainPhrase(fields({ tool_name }))).toBe('使用工具');
  });

  it('calls a tool call with no tool name 使用工具', () => {
    expect(plainPhrase(fields({ event: 'PostToolUse' }))).toBe('使用工具');
  });

  it.each([
    ['PermissionRequest', '等你核准'],
    ['SubagentStart', '子代理開始工作'],
    ['SubagentStop', '子代理完成工作'],
    ['Stop', '回合結束'],
    ['SessionStart', '開始工作階段'],
    ['SessionEnd', '結束工作階段'],
    ['PreInvocation', '思考中'],
  ])('names %s as %s', (event, phrase) => {
    expect(plainPhrase(fields({ event, tool_name: 'Bash' }))).toBe(phrase);
  });

  it.each([
    ['idle_prompt', '等你回覆'],
    ['permission_prompt', '等你核准'],
    ['elicitation_dialog', '等你回覆'],
    ['auth_success', '通知'],
    ['constructor', '通知'],
    [null, '通知'],
  ])('names a %s notification as %s', (notification_type, phrase) => {
    expect(plainPhrase(fields({ event: 'Notification', notification_type }))).toBe(phrase);
  });

  it.each<[AgentState | null, string]>([
    ['working', '工作中'],
    ['delegating', '指派中'],
    ['verifying', '驗證中'],
    ['waiting_user', '等你回覆'],
    ['idle', '閒置中'],
    ['exhausted', '額度用完'],
    [null, '處理中'],
  ])('names an injected %s activity as %s', (state, phrase) => {
    expect(plainPhrase(fields({ event: 'Activity', state }))).toBe(phrase);
  });

  it.each(['PreCompact', 'Interrupt', 'constructor', 'hasOwnProperty'])('calls the unknown event %s only 處理中', (event) => {
    expect(plainPhrase(fields({ event, tool_name: 'Bash', notification_type: 'idle_prompt' }))).toBe('處理中');
  });

  it("calls Codex's UserPromptSubmit 思考中, never its prompt, and its apply_patch 修改檔案 (12/10 第 6 點)", () => {
    expect(plainPhrase(fields({ event: 'UserPromptSubmit' }))).toBe('思考中');
    expect(plainPhrase(fields({ event: 'PreToolUse', tool_name: 'apply_patch' }))).toBe('修改檔案');
  });
});
