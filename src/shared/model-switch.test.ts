import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HANDOFF_PROMPT,
  agyModelOf,
  buildModelOptions,
  isValidAgyModelId,
  opensModelMenu,
  prefersAgyOpus,
  parseAgyModels,
  parseControllerId,
  validateControllerSelection,
} from './model-switch.ts';

const FIXTURE = readFileSync(new URL('../../fixtures/demo-data/agy-models.txt', import.meta.url), 'utf8');
const CLAUDE_IDS = ['claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high', 'claude-sonnet-5-5-low', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-high'];

describe('HANDOFF_PROMPT', () => {
  it('holds no character that wt, cmd or PowerShell would read (D6)', () => {
    for (const ch of `'"\`;%&|<>^$`) expect(HANDOFF_PROMPT, ch).not.toContain(ch);
    // PowerShell also takes the typographic quotes as quotes.
    for (const ch of '‘’‚‛“”„') expect(HANDOFF_PROMPT, ch).not.toContain(ch);
    expect(HANDOFF_PROMPT).toBe('讀 .ai/STATE.md（如果有 .ai/HANDOFF-agy.md 也讀），接續未完成的工作。');
  });
});

describe('isValidAgyModelId', () => {
  it('accepts claude-* ids of lowercase letters, digits and dashes', () => {
    for (const id of CLAUDE_IDS) expect(isValidAgyModelId(id), id).toBe(true);
  });

  it.each([
    ['another vendor', 'gemini-4-neon-high'],
    ['no model after the prefix', 'claude-'],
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
  });
});

describe('parseAgyModels', () => {
  it('reads the real `agy models` format: the claude-* lines, in agy order (D3)', () => {
    expect(parseAgyModels(FIXTURE)).toEqual([
      { id: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
      { id: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
      { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
      { id: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)' },
      { id: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
      { id: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
    ]);
  });

  it('ignores lines without a tab, CRLF endings, and the Fetching line wherever it lands', () => {
    const text = 'claude-opus-5-5-high\tClaude Opus 5.5 (High)\r\nFetching available models...\r\n\r\nclaude-sonnet-5-5-high\r\n';
    expect(parseAgyModels(text)).toEqual([{ id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' }]);
  });

  it('drops ids that fail the whitelist, whatever their name says', () => {
    const text = [
      'gemini-4-neon-high\tGemini 4 Neon (High)',
      'claude-opus;calc\tClaude Opus',
      'claude-opus 5\tClaude Opus',
      'Claude-Opus-5-5-high\tClaude Opus',
      'claude-ok\tOK',
    ].join('\n');
    expect(parseAgyModels(text).map((m) => m.id)).toEqual(['claude-ok']);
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

describe('buildModelOptions', () => {
  it('puts Claude Code first, then each agy model in the order given', () => {
    const options = buildModelOptions(parseAgyModels(FIXTURE));
    expect(options.map((o) => o.controller)).toEqual(['claude', ...CLAUDE_IDS.map((id) => `agy:${id}`)]);
    expect(options[0].label).toBe('Claude Code (claude)');
    expect(options[3].label).toBe('agy · Claude Opus 5.5 (High)');
  });

  it('offers Claude Code alone when agy lists nothing', () => {
    expect(buildModelOptions([])).toEqual([{ controller: 'claude', label: 'Claude Code (claude)' }]);
  });
});

describe('parseControllerId', () => {
  it('accepts claude and agy:<valid id>', () => {
    expect(parseControllerId('claude')).toBe('claude');
    expect(parseControllerId('agy:claude-opus-5-5-high')).toBe('agy:claude-opus-5-5-high');
  });

  it.each([
    ['another vendor', 'agy:gemini-4-neon-high'],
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
    expect(validateControllerSelection('agy:gemini-4-neon-high', new Set(['gemini-4-neon-high']))).toBeNull();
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
