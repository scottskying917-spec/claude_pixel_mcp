import { describe, expect, it } from 'vitest';
import {
  DEMO_CWD,
  DEMO_HOME,
  FAKE_KEY,
  agentInput,
  agentLaunched,
  backgroundTask,
  bashBackgroundLaunched,
  bashOutput,
  notification,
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
    ['agy -p "review this" --model gemini-4-neon-high --mode plan', 'neon'],
    ['agy -p "review this"', 'neon'],
    ['agy --print "x" --model=gemini-4-hydrogen-high', 'hydrogen'],
    ['agy -p "x" --model gemini-4-neon-high --model gemini-4-hydrogen-high', 'neon'],
    ['agy -p "x" -m GEMINI-4-HYDROGEN', 'hydrogen'],
    ['cd "C:\\Users\\demo\\proj" && agy.exe -p "$(cat .ai/prompt.md)" --model gemini-4-neon-xhigh', 'neon'],
    ['timeout 300 agy -p "x" --model gemini-4-hydrogen-high 2>&1 | tee .ai/out.json', 'hydrogen'],
    ['grok -p "what does X say about vitest 5" --format json', 'grok'],
    ['GROK_HOME=/tmp/g grok --print "x"', 'grok'],
  ] as const)('%s -> %s', (command, model) => {
    expect(detectDelegate(command)).toBe(model);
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
    expect(detectDelegate('agy -p "then run grok -p hello" --model gemini-4-hydrogen-high')).toBe('hydrogen');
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
      v: 1,
      ts: NOW.toISOString(),
      source: 'hook',
      event: 'PreToolUse',
      session_id: 'demo-session-0001',
      project: 'demo-office',
      cwd: DEMO_CWD,
      tool_name: 'Read',
      tool_use_id: 'toolu_1',
      run_in_background: null,
      command_preview: '~\\projects\\demo-office\\src\\a.ts',
      detected_model: 'opus',
      subagent: null,
    });
  });

  it('attributes a background agy call to Neon and keeps only a redacted preview', () => {
    const input = { command: `agy -p "use ${FAKE_KEY} on ${DEMO_HOME}\\plan.md" --model gemini-4-neon-high`, run_in_background: true };
    const event = toEvent(preToolUse('Bash', input, 'toolu_2'))!;
    expect(event).toMatchObject({ detected_model: 'neon', run_in_background: true, command_preview: 'agy -p [prompt] --model gemini-4-neon-high' });
    expect(JSON.stringify(event)).not.toContain(FAKE_KEY);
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
    expect(pre).toMatchObject({ detected_model: 'sonnet', command_preview: 'code-reviewer', summary: 'Agent: code-reviewer' });
    const post = toEvent(postToolUse('Agent', agentInput('code-reviewer'), 'toolu_8', agentLaunched('agent-a1', 'claude-haiku-5-5')))!;
    expect(post).toMatchObject({ launched_agent_id: 'agent-a1', resolved_model: 'claude-haiku-5-5' });
    for (const e of [pre, post]) expect(JSON.stringify(e)).not.toMatch(/secret-plan|sk-test/);
  });

  it('reads no launch from an Agent response that is not an async launch', () => {
    const response = { ...agentLaunched('agent-a1', 'claude-haiku-5-5'), status: 'completed' };
    expect(toEvent(postToolUse('Agent', agentInput('Explore'), 'toolu_9', response))).toMatchObject({ launched_agent_id: null, resolved_model: null });
  });

  it('keeps SubagentStart without a model, and lists background ids on Stop and SubagentStop', () => {
    expect(toEvent(subagentStart('agent-a1', 'Explore'))).toMatchObject({ detected_model: 'sonnet', subagent: { agent_id: 'agent-a1', model: null }, summary: 'Subagent started: Explore' });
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
    expect(toEvent(notification('idle_prompt'))).toMatchObject({ notification_type: 'idle_prompt', summary: 'Notification: idle_prompt' });
  });

  it('names the home folder ~, not the account', () => {
    expect(toEvent({ ...sessionStart(), cwd: DEMO_HOME })!.project).toBe('~');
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
    expect(detectDelegate('"C:\\Program Files\\agy\\agy.exe" -p "review" --model gemini-4-hydrogen-high')).toBe('hydrogen');
    expect(detectDelegate('& "C:\\Users\\demo\\bin\\grok.ps1" -p "x"')).toBe('grok');
    expect(isVerifyCommand('"C:\\Users\\demo\\proj\\node_modules\\.bin\\vitest.cmd" run')).toBe(true);
    expect(isVerifyCommand('"C:\\Program Files\\nodejs\\npm.cmd" test')).toBe(true);
    expect(detectDelegate('agy -p "say \\"grok -p\\" twice"')).toBe('neon');
    expect(detectDelegate('"\\\\server\\share\\grok.exe" -p "x"')).toBe('grok');
  });

  it('decides is_verify from the full command, past the 120-character preview', () => {
    const command = `cd "${DEMO_CWD}\\${'very-long-folder-name\\'.repeat(6)}app" && npm test`;
    const event = toEvent(preToolUse('Bash', { command }, 'toolu_v'))!;
    expect(event.command_preview!.length).toBe(120);
    expect(event.command_preview).not.toContain('npm test');
    expect(event.is_verify).toBe(true);
    expect(toEvent(preToolUse('Bash', { command: 'npm install' }, 'toolu_w'))!.is_verify).toBe(false);
    expect(toEvent(preToolUse('Read', { file_path: 'a' }, 'toolu_x'))!.is_verify).toBeNull();
  });
});
