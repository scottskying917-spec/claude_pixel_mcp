import { describe, expect, it } from 'vitest';
import {
  DEMO_CWD,
  DEMO_HOME,
  FAKE_KEY,
  KEYED_DESCRIPTION,
  KEYED_DESCRIPTION_SHOWN,
  agentInput,
  agentLaunched,
  backgroundTask,
  bashBackgroundLaunched,
  bashOutput,
  notification,
  permissionRequest,
  postToolUse,
  preToolUse,
  sessionStart,
  stop,
  subagentStart,
  subagentStop,
} from '../../fixtures/hook-payloads.ts';
import { detectDelegate, hasRateLimit429, hookPayloadToPixelEvent, isVerifyCommand } from './model-detector.ts';
import { parsePixelEvent } from './formats.ts';

const NOW = new Date('2026-12-04T01:00:00Z');
const toEvent = (payload: unknown) => hookPayloadToPixelEvent(payload, NOW, DEMO_HOME);
const melo = { agent_id: 'agent-a1', agent_type: 'Explore' };

describe('detectDelegate', () => {
  it.each([
    ['agy -p "review this" --model gemini-4-neon-high --mode plan', 'neon', 'gemini-4-neon-high'],
    ['agy -p "review this"', 'neon', null],
    ['agy --print "x" --model=gemini-4-hydrogen-high', 'hydrogen', 'gemini-4-hydrogen-high'],
    ['agy -p "x" --model gemini-4-neon-high --model gemini-4-hydrogen-high', 'neon', 'gemini-4-neon-high'],
    ['agy -p "x" -m GEMINI-4-HYDROGEN', 'hydrogen', 'GEMINI-4-HYDROGEN'],
    ['cd "C:\\Users\\demo\\proj" && agy.exe -p "$(cat .ai/prompt.md)" --model gemini-4-neon-xhigh', 'neon', 'gemini-4-neon-xhigh'],
    ['timeout 300 agy -p "x" --model gemini-4-hydrogen-high 2>&1 | tee .ai/out.json', 'hydrogen', 'gemini-4-hydrogen-high'],
    // Carbon's work lands on Neon's desk, and its model gives the look (12/9 第 3 點).
    ['agy -p "x" --model gemini-4-carbon-high', 'neon', 'gemini-4-carbon-high'],
    ['agy -p "x" --model gemini-4-hydrogen-high', 'hydrogen', 'gemini-4-hydrogen-high'],
    // A model without a model id's shape still counts, but the line keeps none of it.
    ['agy -p "x" --model "gemini carbon; echo hi"', 'neon', null],
    [`agy -p "x" --model ${FAKE_KEY}-neon`, 'neon', null],
    ['agy -p "x" --model gemini-AIzaSyA1b2C3d4E5f6G7h8I9j0K-neon', 'neon', null],
    ['agy -p "x" --model C:/Users/demo/gemini-4-neon', 'neon', null],
    ['agy -p "x" --model gemini-4/../neon', 'neon', null],
    ['agy -p "x" --model "gemini-4-neon high"', 'neon', null],
    [`agy -p "x" --model gemini-4-neon-high-${'x'.repeat(30)}`, 'neon', null],
    ['agy -p "x" --model gemini-4-neon-1-2-3-4-5-6', 'neon', null],
    ['grok -p "what does X say about vitest 5" --format json', 'grok', null],
    ['GROK_HOME=/tmp/g grok --print "x"', 'grok', null],
  ] as const)('%s -> %s', (command, creature, model) => {
    expect(detectDelegate(command)).toEqual({ creature, model });
  });

  it.each([
    'agy usage --json',
    'grok usage',
    'agy usage --json && echo done',
    'echo "agy -p is how we call neon"',
    'agy -p "x" --model claude-opus-5-5',
    'node scripts/grok.ts -p 1',
    'mkdir -p build',
  ])('%s is not delegated work', (command) => {
    expect(detectDelegate(command)).toBeNull();
  });

  it('reads a grok call quoted inside an agy prompt as an agy call', () => {
    expect(detectDelegate('agy -p "then run grok -p hello" --model gemini-4-hydrogen-high')?.creature).toBe('hydrogen');
  });
});

describe('isVerifyCommand', () => {
  it.each([
    'npm test',
    'npm run build',
    'npm run e2e',
    'npm run test:unit -- --watch=false',
    'pnpm lint',
    'npx vitest run src/shared',
    'npx playwright test',
    'npx tsc -p tsconfig.json --noEmit',
    'cd app && npm test 2>&1 | tail -20',
    'node .claude/skills/verify-pixel-office/scripts/drive.ts app --journey player-move',
    'python -m pytest -q',
    'pytest tests/',
    'cargo test',
    'go test ./...',
  ])('%s verifies', (command) => {
    expect(isVerifyCommand(command)).toBe(true);
  });

  it.each(['npm install', 'npm run dev', 'git commit -m "fix vitest flake"', 'cat vitest.config.ts', 'node scripts/emit.ts quota', 'agy usage --json'])(
    '%s does not verify',
    (command) => {
      expect(isVerifyCommand(command)).toBe(false);
    },
  );
});

describe('hasRateLimit429', () => {
  it('finds a 429 or a rate limit in stdout or stderr', () => {
    expect(hasRateLimit429(bashOutput('', 'Error: 429 Too Many Requests'))).toBe(true);
    expect(hasRateLimit429(bashOutput('{"error":"rate_limit_exceeded"}'))).toBe(true);
    expect(hasRateLimit429(bashOutput('', 'RESOURCE_EXHAUSTED: quota'))).toBe(true);
    expect(hasRateLimit429('HTTP 429')).toBe(true);
  });

  it('stays quiet on normal output and other numbers', () => {
    expect(hasRateLimit429(bashOutput('{"result":"ok","tokens":4290}'))).toBe(false);
    expect(hasRateLimit429(bashOutput('line 1429: fine'))).toBe(false);
    expect(hasRateLimit429(null)).toBe(false);
  });
});

describe('hookPayloadToPixelEvent', () => {
  it('writes a line that events.jsonl parses back unchanged', () => {
    const event = toEvent(preToolUse('Read', { file_path: `${DEMO_CWD}\\src\\a.ts` }, 'toolu_1'))!;
    expect(parsePixelEvent(JSON.stringify(event))).toEqual(event);
    expect(event).toMatchObject({
      v: 2,
      ts: NOW.toISOString(),
      source: 'hook',
      event: 'PreToolUse',
      session_id: 'demo-session-0001',
      project: 'demo-office',
      cwd: DEMO_CWD,
      tool_name: 'Read',
      tool_use_id: 'toolu_1',
      run_in_background: null,
      detected_model: 'opus',
      subagent: null,
      summary: '讀檔案',
    });
    expect(event).not.toHaveProperty('command_preview');
    expect(JSON.stringify(event)).not.toContain('a.ts');
  });

  it('attributes a background agy call to Neon and keeps nothing of the command but its model id', () => {
    const input = { command: `agy -p "use ${FAKE_KEY} on ${DEMO_HOME}\\plan.md" --model gemini-4-neon-high`, run_in_background: true };
    const event = toEvent(preToolUse('Bash', input, 'toolu_2'))!;
    expect(event).toMatchObject({ detected_model: 'neon', delegate_model: 'gemini-4-neon-high', run_in_background: true, summary: '執行指令' });
    expect(JSON.stringify({ ...event, delegate_model: null })).not.toMatch(/sk-test|agy|gemini-4|plan\.md/);
  });

  it('takes the background task id and output file from PostToolUse(Bash)', () => {
    const input = { command: 'grok -p "x"', run_in_background: true };
    const event = toEvent(postToolUse('Bash', input, 'toolu_3', bashBackgroundLaunched('bg-1')))!;
    expect(event).toMatchObject({
      detected_model: 'grok',
      background_task_id: 'bg-1',
      background_output_path: '~\\AppData\\Local\\Temp\\claude\\tasks\\bg-1.output',
      rate_limited: false,
    });
  });

  it('flags a delegate PostToolUse that hit 429', () => {
    const event = toEvent(postToolUse('Bash', { command: 'grok -p "x"' }, 'toolu_4', bashOutput('', 'xAI API error 429: rate limited')))!;
    expect(event.rate_limited).toBe(true);
    expect(toEvent(postToolUse('Bash', { command: 'npm test' }, 'toolu_5', bashOutput('', '429')))!.rate_limited).toBeNull();
  });

  it('gives a subagent tool call to that subagent, a main-agent call to Opus', () => {
    const fromMelo = toEvent(preToolUse('Grep', { pattern: 'TODO' }, 'toolu_6', melo))!;
    expect(fromMelo).toMatchObject({ detected_model: 'sonnet', subagent: { agent_id: 'agent-a1', agent_type: 'Explore', model: null } });
    const fromOpus = toEvent(preToolUse('Grep', { pattern: 'TODO' }, 'toolu_7'))!;
    expect(fromOpus).toMatchObject({ detected_model: 'opus', subagent: null });
  });

  it('reads the launched agent id and resolvedModel from PostToolUse(Agent), never its prompt', () => {
    const pre = toEvent(preToolUse('Agent', agentInput('code-reviewer', 'sonnet'), 'toolu_8'))!;
    expect(pre).toMatchObject({ detected_model: 'sonnet', summary: '審查解析器' });
    expect(JSON.stringify(pre)).not.toContain('code-reviewer');
    const post = toEvent(postToolUse('Agent', agentInput('code-reviewer'), 'toolu_8', agentLaunched('agent-a1', 'claude-haiku-5-5')))!;
    expect(post).toMatchObject({ launched_agent_id: 'agent-a1', resolved_model: 'claude-haiku-5-5' });
    for (const e of [pre, post]) expect(JSON.stringify(e)).not.toMatch(/secret-plan|sk-test/);
  });

  it('reads no launch from an Agent response that is not an async launch', () => {
    const response = { ...agentLaunched('agent-a1', 'claude-haiku-5-5'), status: 'completed' };
    expect(toEvent(postToolUse('Agent', agentInput('Explore'), 'toolu_9', response))).toMatchObject({ launched_agent_id: null, resolved_model: null });
  });

  it('keeps SubagentStart without a model, and lists background ids on Stop and SubagentStop', () => {
    expect(toEvent(subagentStart('agent-a1', 'Explore'))).toMatchObject({ detected_model: 'sonnet', subagent: { agent_id: 'agent-a1', model: null }, summary: '子代理開始工作' });
    expect(toEvent(stop([backgroundTask('bg-1'), backgroundTask('agent-a1', 'agent')]))!.background_task_ids).toEqual(['bg-1', 'agent-a1']);
    expect(toEvent(subagentStop('agent-a1', 'Explore'))!.background_task_ids).toEqual([]);
    expect(toEvent(sessionStart())!.background_task_ids).toBeNull();
  });

  it('never copies the assistant message or notification text', () => {
    for (const payload of [stop(), subagentStop('agent-a1', 'Explore'), notification('permission_prompt')]) {
      const text = JSON.stringify(toEvent(payload));
      expect(text).not.toContain(FAKE_KEY);
      expect(text).not.toContain('needs your permission');
    }
    expect(toEvent(notification('idle_prompt'))).toMatchObject({ notification_type: 'idle_prompt', summary: '等你回覆' });
  });

  it('names the home folder ~, not the account', () => {
    expect(toEvent({ ...sessionStart(), cwd: DEMO_HOME })!.project).toBe('~');
  });

  it('masks a project folder name like any shown text', () => {
    const project = toEvent({ ...sessionStart(), cwd: `${DEMO_HOME}/work/${FAKE_KEY}` })!.project;
    expect(project).toBeTruthy();
    expect(project).not.toContain(FAKE_KEY);
  });

  it('returns null for anything that is not a hook payload', () => {
    for (const raw of [null, 'PreToolUse', [], {}, { hook_event_name: '' }]) expect(toEvent(raw)).toBeNull();
  });
});

describe('review fixes (M2-U1)', () => {
  it.each(['timeout 5', 'env timeout 3', 'echo hi && timeout 3'])('%s reads timeout as the program instead of crashing', (command) => {
    expect(detectDelegate(command)).toBeNull();
    expect(isVerifyCommand(command)).toBe(false);
    expect(toEvent(preToolUse('Bash', { command }, 'toolu_t'))).toMatchObject({ detected_model: 'opus', is_verify: false });
  });

  it('keeps Windows path separators inside double quotes, and still unescapes \\" and \\\\', () => {
    expect(detectDelegate('"C:\\Program Files\\agy\\agy.exe" -p "review" --model gemini-4-hydrogen-high')?.creature).toBe('hydrogen');
    expect(detectDelegate('& "C:\\Users\\demo\\bin\\grok.ps1" -p "x"')?.creature).toBe('grok');
    expect(isVerifyCommand('"C:\\Users\\demo\\proj\\node_modules\\.bin\\vitest.cmd" run')).toBe(true);
    expect(isVerifyCommand('"C:\\Program Files\\nodejs\\npm.cmd" test')).toBe(true);
    expect(detectDelegate('agy -p "say \\"grok -p\\" twice"')?.creature).toBe('neon');
    expect(detectDelegate('"\\\\server\\share\\grok.exe" -p "x"')?.creature).toBe('grok');
  });

  it('decides is_verify from the full command, however long', () => {
    const command = `cd "${DEMO_CWD}\\${'very-long-folder-name\\'.repeat(6)}app" && npm test`;
    const event = toEvent(preToolUse('Bash', { command }, 'toolu_v'))!;
    expect(event.is_verify).toBe(true);
    expect(toEvent(preToolUse('Bash', { command: 'npm install' }, 'toolu_w'))!.is_verify).toBe(false);
    expect(toEvent(preToolUse('Read', { file_path: 'a' }, 'toolu_x'))!.is_verify).toBeNull();
  });
});

describe('plain summary (M2.6)', () => {
  it.each(['Bash', 'PowerShell', 'Agent', 'Task'])('shows the description a %s call gives, and nothing of its input', (tool) => {
    const input = { command: `npm test -- ${FAKE_KEY}`, prompt: 'secret prompt', subagent_type: 'Explore', description: 'M2.6：跑單元測試' };
    const event = toEvent(preToolUse(tool, input, 'toolu_d'))!;
    expect(event.summary).toBe('M2.6：跑單元測試');
    expect(JSON.stringify(event)).not.toMatch(/npm test|sk-test|secret prompt|Explore/);
  });

  it.each([
    ['TaskCreate', '使用工具'],
    ['mcp__github__create_issue', '使用工具'],
    ['Read', '讀檔案'],
  ])('ignores the description of %s and shows %s', (tool, phrase) => {
    expect(toEvent(preToolUse(tool, { description: 'a long body from the tool input', file_path: 'a.ts' }, 'toolu_e'))!.summary).toBe(phrase);
  });

  it('masks a key and the home dir in a description, keeps markup as text, and makes one line', () => {
    expect(toEvent(preToolUse('Bash', { command: 'npm test', description: KEYED_DESCRIPTION }, 'toolu_k'))!.summary).toBe(KEYED_DESCRIPTION_SHOWN);
    const homed = toEvent(preToolUse('Bash', { command: 'ls', description: `看\n${DEMO_HOME}\\notes\u0007 的內容` }, 'toolu_h'))!;
    expect(homed.summary).toBe('看 ~\\notes 的內容');
  });

  it('cuts a long description to 40 characters', () => {
    const summary = toEvent(preToolUse('Agent', agentInput('Explore', undefined, '審'.repeat(60)), 'toolu_l'))!.summary!;
    expect([...summary]).toHaveLength(40);
    expect(summary.endsWith('…')).toBe(true);
  });

  it.each(['', '   ', '\u0000​', 42])('falls back to the phrase for the description %j', (description) => {
    expect(toEvent(preToolUse('Bash', { command: 'npm test', description }, 'toolu_b'))!.summary).toBe('執行指令');
  });

  it('asks for approval with the description, or plainly without one', () => {
    expect(toEvent(permissionRequest('Bash', { command: 'rm -rf build', description: '清掉建置輸出' }))!.summary).toBe('等你核准：清掉建置輸出');
    expect(toEvent(permissionRequest('Bash', { command: 'rm -rf build' }))!.summary).toBe('等你核准');
    expect(toEvent(permissionRequest('Write', { file_path: 'a.ts', description: 'x' }))!.summary).toBe('等你核准');
  });

  it('keeps a long or keyed approval description within 40 characters, with the key and home hidden', () => {
    const description = `在 ${DEMO_HOME}\\notes 用 sk-ant-api03-AbCdEfGhIjKlMnOpQrSt 跑一個非常非常非常非常非常非常長的檢查`;
    const summary = toEvent(permissionRequest('Bash', { command: 'x', description }))!.summary!;
    expect([...summary].length).toBeLessThanOrEqual(40);
    expect(summary.startsWith('等你核准：')).toBe(true);
    expect(summary).not.toMatch(/sk-ant|demo/);
  });

  it('reads a description only on tool events, and a response description only from an Agent launch', () => {
    expect(toEvent({ ...preToolUse('Bash', { command: 'x', description: '不該出現' }, 'toolu_u'), hook_event_name: 'PostToolUseFailure' })!.summary).toBe('處理中');
    expect(toEvent(postToolUse('Bash', { command: 'npm test' }, 'toolu_b2', { stdout: '', description: '輸出裡的字' }))!.summary).toBe('執行指令');
  });

  it('falls back to the launch response when the Agent input description is blank', () => {
    const post = toEvent(postToolUse('Agent', { prompt: 'p', subagent_type: 'Explore', description: '   ' }, 'toolu_r2', agentLaunched('agent-a2', 'claude-haiku-5-5', '搜尋 hook 用法')))!;
    expect(post.summary).toBe('搜尋 hook 用法');
  });

  it('reads an Agent description from the launch response when the input has none', () => {
    const post = toEvent(postToolUse('Agent', { prompt: 'p', subagent_type: 'Explore' }, 'toolu_r', agentLaunched('agent-a1', 'claude-haiku-5-5', '搜尋 hook 用法')))!;
    expect(post.summary).toBe('搜尋 hook 用法');
  });

  it('never names an unknown tool or event', () => {
    expect(toEvent(preToolUse('mcp__secret_tool__run', { query: 'x' }, 'toolu_u'))!.summary).toBe('使用工具');
    expect(toEvent({ hook_event_name: 'PreCompact', session_id: 's', trigger: 'manual' })!.summary).toBe('處理中');
    expect(toEvent({ ...notification('auth_success') })!.summary).toBe('通知');
  });

  it('decides is_verify for a Skill from its name', () => {
    expect(toEvent(preToolUse('Skill', { skill: 'verify-pixel-office' }, 'toolu_s1'))).toMatchObject({ is_verify: true, summary: '執行驗證' });
    expect(toEvent(preToolUse('Skill', { skill: 'poteto-mode' }, 'toolu_s2'))).toMatchObject({ is_verify: false, summary: '執行技能' });
    expect(toEvent(preToolUse('Skill', {}, 'toolu_s3'))!.is_verify).toBe(false);
  });
});
