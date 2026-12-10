import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CODEX_LOGIN_FIRST,
  HANDOFF_PROMPT,
  agyModelOf,
  buildModelRows,
  isValidAgyModelId,
  opensModelMenu,
  prefersAgyOpus,
  parseAgyModels,
  parseClaudeLaunch,
  parseCodexLaunch,
  parseControllerId,
  validateControllerSelection,
  type CurrentModel,
} from './model-switch.ts';

const FIXTURE = readFileSync(new URL('../../fixtures/demo-data/agy-models.txt', import.meta.url), 'utf8');
const CLAUDE_IDS = ['claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high', 'claude-sonnet-5-5-low', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-high'];
/** The menu's rows from the fixture (12/9 D2): Claude Code's four, agy's Claude models, Gemini with efforts, then the Orchestrators. */
const ROW_KEYS = [
  'claude:opus',
  'claude:sonnet',
  'claude:haiku',
  'claude:fable',
  'agy:claude-opus-5-5',
  'agy:claude-sonnet-5-5',
  'agy:gemini-4-neon',
  'agy:gemini-4-carbon',
  'agy:gemini-4-hydrogen',
  'agy:gemini-pro-orchestrator-neon',
  'agy:gemini-pro-orchestrator',
  'agy:gemini-pro-orchestrator-argon',
];
const ON_CLAUDE = { controller: 'claude', claude: null, codex: null } as const;
const entries = (ids: string[]) => ids.map((id) => ({ id, name: id }));

describe('HANDOFF_PROMPT', () => {
  it('holds no character that wt, cmd or PowerShell would read (D6)', () => {
    for (const ch of `'"\`;%&|<>^$`) expect(HANDOFF_PROMPT, ch).not.toContain(ch);
    // PowerShell also takes the typographic quotes as quotes.
    for (const ch of '‘’‚‛“”„') expect(HANDOFF_PROMPT, ch).not.toContain(ch);
    expect(HANDOFF_PROMPT).toBe('用 UTF-8 讀 .ai/STATE.md（PowerShell 用 Get-Content -Encoding utf8），有 .ai/HANDOFF-agy.md 也讀，接續未完成的工作。');
  });

  it('asks for UTF-8, and says how in Windows PowerShell 5.1, which reads a file as ANSI by default (12/10 第 6 點)', () => {
    expect(HANDOFF_PROMPT).toContain('用 UTF-8 讀 .ai/STATE.md');
    expect(HANDOFF_PROMPT).toContain('Get-Content -Encoding utf8');
  });
});

describe('isValidAgyModelId', () => {
  it('accepts claude-* and gemini-* ids of lowercase letters, digits and dashes', () => {
    for (const id of [...CLAUDE_IDS, ...parseAgyModels(FIXTURE).map((m) => m.id)]) expect(isValidAgyModelId(id), id).toBe(true);
  });

  it.each([
    ['another vendor', 'gpt-5-high'],
    ['no model after the prefix', 'claude-'],
    ['no model after gemini-', 'gemini-'],
    ['a semicolon', 'claude-opus;calc'],
    ['a space', 'claude-opus 5'],
    ['uppercase', 'Claude-opus-5-5-high'],
    ['a dot', 'claude-opus-5.5'],
    ['a quote', "claude-opus'"],
    ['an ampersand', 'claude-opus&calc'],
    ['too long', `claude-${'a'.repeat(58)}`],
    ['empty', ''],
    ['a fullwidth digit', 'claude-opus-５'],
    ['CJK letters', 'claude-中文'],
    ['a trailing newline', 'claude-opus\n'],
    ['an embedded newline', 'claude-opus\ncalc'],
  ])('rejects %s', (_, id) => {
    expect(isValidAgyModelId(id)).toBe(false);
  });

  it('allows up to 64 characters', () => {
    expect(isValidAgyModelId(`claude-${'a'.repeat(57)}`)).toBe(true);
    expect(isValidAgyModelId(`gemini-${'a'.repeat(57)}`)).toBe(true);
    expect(isValidAgyModelId(`gemini-${'a'.repeat(58)}`)).toBe(false);
  });
});

describe('parseAgyModels', () => {
  it('reads the real `agy models` format: every claude-* and gemini-* line, in agy order (D3)', () => {
    const models = parseAgyModels(FIXTURE);
    expect(models.map((m) => m.id)).toEqual(FIXTURE.split('\n').filter((l) => l.includes('\t')).map((l) => l.split('\t')[0]));
    expect(models).toHaveLength(20);
    expect(models[0]).toEqual({ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' });
    expect(models.at(-1)).toEqual({ id: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' });
  });

  it('ignores lines without a tab, CRLF endings, and the Fetching line wherever it lands', () => {
    const text = 'claude-opus-5-5-high\tClaude Opus 5.5 (High)\r\nFetching available models...\r\n\r\nclaude-sonnet-5-5-high\r\n';
    expect(parseAgyModels(text)).toEqual([{ id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' }]);
  });

  it('drops ids that fail the whitelist, whatever their name says', () => {
    const text = [
      'gemini-4-neon-high\tGemini 4 Neon (High)',
      'gpt-5-high\tGPT 5 (High)',
      'claude-opus;calc\tClaude Opus',
      'claude-opus 5\tClaude Opus',
      'Claude-Opus-5-5-high\tClaude Opus',
      'claude-ok\tOK',
    ].join('\n');
    expect(parseAgyModels(text).map((m) => m.id)).toEqual(['gemini-4-neon-high', 'claude-ok']);
  });

  it('keeps the first of a repeated id, trims both columns, strips control characters, and falls back to the id for a blank name', () => {
    const text = ' claude-a \t A one \nclaude-a\tA two\nclaude-b\t\u0007\u001b\nclaude-c\tC\u0000 three\nclaude-d\t';
    expect(parseAgyModels(text)).toEqual([
      { id: 'claude-a', name: 'A one' },
      { id: 'claude-b', name: 'claude-b' },
      { id: 'claude-c', name: 'C three' },
      { id: 'claude-d', name: 'claude-d' },
    ]);
  });

  it('gives an empty list for empty or unrelated output', () => {
    expect(parseAgyModels('')).toEqual([]);
    expect(parseAgyModels('Fetching available models...\nerror: not signed in\n')).toEqual([]);
  });
});

describe('buildModelRows (12/9 第 2 點)', () => {
  const rows = buildModelRows(parseAgyModels(FIXTURE), ON_CLAUDE);
  const row = (key: string) => rows.find((r) => r.key === key)!;

  it('drops only the effort from agy\'s name: another parenthesis stays, so two models never share a label', () => {
    const named = buildModelRows(
      [
        { id: 'gemini-5-neon-high', name: 'Gemini 5 Neon (Preview) (High)' },
        { id: 'gemini-5-neon-low', name: 'Gemini 5 Neon (Preview) (low)' },
        { id: 'gemini-5-argon-high', name: 'Gemini 5 (Argon)' },
      ],
      ON_CLAUDE,
    );
    expect(named.filter((r) => r.key.startsWith('agy:')).map((r) => r.label)).toEqual(['agy · Gemini 5 Neon (Preview)', 'agy · Gemini 5 (Argon)']);
  });

  it('gives Claude Code four rows, then one per agy model, Claude first, Gemini next, those without an effort last', () => {
    expect(rows.map((r) => r.key)).toEqual(ROW_KEYS);
    expect(rows.map((r) => r.label)).toEqual([
      'Claude Code · Opus',
      'Claude Code · Sonnet',
      'Claude Code · Haiku',
      'Claude Code · Fable',
      'agy · Claude Opus 5.5',
      'agy · Claude Sonnet 5.5',
      'agy · Gemini 4 Neon',
      'agy · Gemini 4 Carbon',
      'agy · Gemini 4 Hydrogen',
      'agy · Orchestrator (Neon)',
      'agy · Orchestrator (Carbon)',
      'agy · Orchestrator (Argon)',
    ]);
  });

  it('offers every model agy lists exactly once', () => {
    const offered = rows.flatMap((r) => r.efforts.map((e) => e.controller)).filter((c) => c !== 'claude');
    expect(offered.sort()).toEqual(parseAgyModels(FIXTURE).map((m) => `agy:${m.id}`).sort());
  });

  it('gives each Claude Code row every effort, each starting Claude Code with its alias and that effort', () => {
    expect(row('claude:sonnet').efforts).toEqual(
      (['low', 'medium', 'high', 'xhigh', 'max'] as const).map((effort) => ({ effort, controller: 'claude', claude: { model: 'sonnet', effort }, codex: null })),
    );
  });

  it('orders an agy row\'s efforts lowest first whatever agy\'s order, each its own model id', () => {
    expect(row('agy:gemini-4-neon').efforts).toEqual(
      (['low', 'medium', 'high', 'xhigh'] as const).map((effort) => ({ effort, controller: `agy:gemini-4-neon-${effort}`, claude: null, codex: null })),
    );
  });

  it('gives a model listed without an effort (an Orchestrator) a row of its own with nothing to choose', () => {
    expect(row('agy:gemini-pro-orchestrator')).toMatchObject({ efforts: [{ effort: null, controller: 'agy:gemini-pro-orchestrator', claude: null, codex: null }], start: 0 });
  });

  it('starts Claude Code rows on Medium (its own default) and agy rows on High, or their first effort without one', () => {
    const starts = Object.fromEntries(rows.map((r) => [r.key, r.efforts[r.start].effort]));
    expect(starts).toMatchObject({ 'claude:opus': 'medium', 'claude:fable': 'medium', 'agy:claude-opus-5-5': 'high', 'agy:gemini-4-hydrogen': 'high' });
    expect(buildModelRows(entries(['gemini-4-x-low', 'gemini-4-x-medium']), ON_CLAUDE)[4]).toMatchObject({ key: 'agy:gemini-4-x', start: 0 });
  });

  it('marks the current model and starts it on its current effort', () => {
    const onNeon = buildModelRows(parseAgyModels(FIXTURE), { controller: 'agy:gemini-4-neon-xhigh', claude: { model: 'haiku', effort: 'max' }, codex: null });
    expect(onNeon.filter((r) => r.current).map((r) => r.key)).toEqual(['agy:gemini-4-neon']);
    const neon = onNeon.find((r) => r.key === 'agy:gemini-4-neon')!;
    expect(neon.efforts[neon.start].effort).toBe('xhigh');
    // Claude Code's saved launch counts only while Claude Code is the controller.
    expect(onNeon.find((r) => r.key === 'claude:haiku')).toMatchObject({ current: false, start: 1 });
    const onHaiku = buildModelRows(parseAgyModels(FIXTURE), { controller: 'claude', claude: { model: 'haiku', effort: 'max' }, codex: null });
    expect(onHaiku.filter((r) => r.current).map((r) => r.key)).toEqual(['claude:haiku']);
    expect(onHaiku.find((r) => r.key === 'claude:haiku')!.start).toBe(4);
  });

  it('takes Claude Code started without a model (before 12/9) as Opus at Medium, its own default', () => {
    expect(rows.filter((r) => r.current).map((r) => r.key)).toEqual(['claude:opus']);
    expect(row('claude:opus').start).toBe(1);
  });

  it('marks no row current when the controller is a model agy no longer lists', () => {
    expect(buildModelRows(parseAgyModels(FIXTURE), { controller: 'agy:gemini-9-gone-high', claude: null, codex: null }).some((r) => r.current)).toBe(false);
  });

  it('groups only real effort suffixes, keeps a lone effort as a row of one, and keeps agy\'s order within each part', () => {
    const odd = buildModelRows(
      entries(['gemini-b-high', 'claude-x-higher', 'gemini-a-xhigh', 'claude-y-max', 'gemini-a-low', 'gemini-plain', 'claude-z-medium']),
      ON_CLAUDE,
    ).slice(4);
    expect(odd.map((r) => [r.key, r.efforts.map((e) => e.effort)])).toEqual([
      ['agy:claude-y', ['max']],
      ['agy:claude-z', ['medium']],
      ['agy:gemini-b', ['high']],
      ['agy:gemini-a', ['low', 'xhigh']],
      ['agy:claude-x-higher', [null]],
      ['agy:gemini-plain', [null]],
    ]);
  });

  it('names a row as agy names its first model, less the trailing effort in brackets', () => {
    const named = buildModelRows([{ id: 'gemini-5-iron-medium', name: 'Gemini 5 Iron (Medium)' }, { id: 'gemini-5-iron-high', name: 'Other' }], ON_CLAUDE);
    expect(named[4].label).toBe('agy · Gemini 5 Iron');
    expect(buildModelRows([{ id: 'gemini-5-iron-high', name: '(High)' }], ON_CLAUDE)[4].label).toBe('agy · (High)');
  });

  it('offers Claude Code\'s four rows alone when agy lists nothing', () => {
    expect(buildModelRows([], ON_CLAUDE).map((r) => r.key)).toEqual(ROW_KEYS.slice(0, 4));
  });
});

describe('parseClaudeLaunch', () => {
  it('accepts the four aliases at the five efforts', () => {
    expect(parseClaudeLaunch({ model: 'fable', effort: 'xhigh' })).toEqual({ model: 'fable', effort: 'xhigh' });
    expect(parseClaudeLaunch({ model: 'opus', effort: 'max', extra: 1 })).toEqual({ model: 'opus', effort: 'max' });
  });

  it.each([null, undefined, 'opus', [], {}, { model: 'opus' }, { model: 'gpt', effort: 'high' }, { model: 'opus', effort: 'ultra' }, { model: 'opus;calc', effort: 'high' }, { model: 'Opus', effort: 'high' }])(
    'refuses %j',
    (raw) => expect(parseClaudeLaunch(raw)).toBeNull(),
  );
});

describe('parseControllerId', () => {
  it('accepts claude and agy:<valid id>', () => {
    expect(parseControllerId('claude')).toBe('claude');
    expect(parseControllerId('agy:claude-opus-5-5-high')).toBe('agy:claude-opus-5-5-high');
    expect(parseControllerId('agy:gemini-4-carbon-high')).toBe('agy:gemini-4-carbon-high');
  });

  it.each([
    ['another vendor', 'agy:gpt-5-high'],
    ['an injection', 'agy:claude-opus;calc'],
    ['a bare model id', 'claude-opus-5-5-high'],
    ['no model', 'agy:'],
    ['another CLI', 'grok'],
    ['a different case', 'Claude'],
    ['padding', ' claude'],
    ['a number', 42],
    ['null', null],
    ['an object', { controller: 'claude' }],
  ])('rejects %s', (_, value) => {
    expect(parseControllerId(value)).toBeNull();
  });
});

describe('agyModelOf', () => {
  it('gives the agy model, or null for Claude Code', () => {
    expect(agyModelOf('agy:claude-sonnet-5-5-high')).toBe('claude-sonnet-5-5-high');
    expect(agyModelOf('claude')).toBeNull();
  });
});

describe('validateControllerSelection', () => {
  const allowed = new Set(['claude-opus-5-5-high', 'claude-sonnet-5-5-high']);

  it('accepts Claude Code always, and an agy model only when agy listed it', () => {
    expect(validateControllerSelection('claude', new Set())).toBe('claude');
    expect(validateControllerSelection('agy:claude-opus-5-5-high', allowed)).toBe('agy:claude-opus-5-5-high');
    expect(validateControllerSelection('agy:claude-opus-5-5-low', allowed)).toBeNull();
  });

  it('rejects an injection even when the allowed set holds it', () => {
    expect(validateControllerSelection('agy:claude-opus;calc', new Set(['claude-opus;calc']))).toBeNull();
    expect(validateControllerSelection('agy:gpt-5-high', new Set(['gpt-5-high']))).toBeNull();
  });

  it('rejects anything that is not a controller id', () => {
    for (const raw of [undefined, null, 7, ['claude'], { controller: 'claude' }, 'agy:claude-opus-5-5-high ']) {
      expect(validateControllerSelection(raw, allowed), String(raw)).toBeNull();
    }
  });
});

describe('opensModelMenu (M5)', () => {
  it("opens the model menu only for Opus's quota running out", () => {
    expect(opensModelMenu({ reason: 'opus_exhausted' })).toBe(true);
    for (const reason of ['waiting_user', 'opus_stop', 'delegate_done', 'subagent_done', 'notify'] as const) expect(opensModelMenu({ reason })).toBe(false);
  });
});

describe('prefersAgyOpus (M5)', () => {
  const opus = (status: 'ok' | 'low' | 'exhausted' | 'unknown') => ({ instanceId: 'model:opus', quota: { status } });
  const sonnet = { instanceId: 'model:sonnet', quota: { status: 'exhausted' as const } };

  it('only while Opus has run out and Claude Code is still the controller', () => {
    expect(prefersAgyOpus({ controller: 'claude', creatures: [opus('exhausted'), sonnet] })).toBe(true);
    expect(prefersAgyOpus({ controller: 'agy:claude-opus-5-5-high', creatures: [opus('exhausted')] })).toBe(false);
    for (const status of ['ok', 'low', 'unknown'] as const) expect(prefersAgyOpus({ controller: 'claude', creatures: [opus(status), sonnet] })).toBe(false);
  });
});

describe('the Codex row (12/9 第 4 點)', () => {
  const codexRows = (current = { controller: 'claude', claude: null, codex: null } as CurrentModel, login: 'logged_in' | 'logged_out' | 'unknown' = 'logged_in') =>
    buildModelRows(parseAgyModels(FIXTURE), current, { installed: true, login });

  it('is missing until Codex is installed, then sits right after Claude Code\'s rows', () => {
    expect(buildModelRows(parseAgyModels(FIXTURE), { controller: 'claude', claude: null, codex: null }).some((r) => r.key === 'codex')).toBe(false);
    expect(codexRows().map((r) => r.key).indexOf('codex')).toBe(4);
  });

  it('offers Low to XHigh on Codex\'s own default model, starting on Medium, or the effort it last started with', () => {
    const row = codexRows().find((r) => r.key === 'codex')!;
    expect(row.efforts).toEqual((['low', 'medium', 'high', 'xhigh'] as const).map((effort) => ({ effort, controller: 'codex', claude: null, codex: { effort } })));
    expect(row.efforts[row.start].effort).toBe('medium');
    const again = codexRows({ controller: 'codex', claude: null, codex: { effort: 'xhigh' } }).find((r) => r.key === 'codex')!;
    expect(again).toMatchObject({ current: true, label: 'ChatGPT · Codex', note: '（預設模型）', blocked: null });
    expect(again.efforts[again.start].effort).toBe('xhigh');
  });

  it('says it is logged out, and blocks Enter with how to log in, only when the last check said so', () => {
    expect(codexRows(undefined, 'logged_out').find((r) => r.key === 'codex')).toMatchObject({ label: 'ChatGPT · Codex', note: '（預設模型）（未登入）', blocked: CODEX_LOGIN_FIRST });
    expect(codexRows(undefined, 'unknown').find((r) => r.key === 'codex')!.blocked).toBeNull();
    expect(codexRows().filter((r) => r.blocked !== null)).toEqual([]);
  });

  it('parseCodexLaunch and parseControllerId take only the whitelist', () => {
    expect(parseCodexLaunch({ effort: 'high' })).toEqual({ effort: 'high' });
    expect(parseCodexLaunch({ effort: 'high', model: 'gpt' })).toEqual({ effort: 'high' });
    for (const raw of [{ effort: 'max' }, { effort: 'high; calc' }, 'high', null]) expect(parseCodexLaunch(raw)).toBeNull();
    expect(parseControllerId('codex')).toBe('codex');
    expect(parseControllerId('codex ')).toBeNull();
  });
});
