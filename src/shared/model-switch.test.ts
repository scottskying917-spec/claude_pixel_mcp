import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HANDOFF_PROMPT,
  agyModelOf,
  buildModelOptions,
  isValidAgyModelId,
  menuModels,
  opensModelMenu,
  prefersAgyOpus,
  parseAgyModels,
  parseControllerId,
  validateControllerSelection,
} from './model-switch.ts';

const FIXTURE = readFileSync(new URL('../../fixtures/demo-data/agy-models.txt', import.meta.url), 'utf8');
const CLAUDE_IDS = ['claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high', 'claude-sonnet-5-5-low', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-high'];
/** What the menu offers from the fixture (12/8): Opus, Sonnet, Neon and Carbon, each at Medium then High. */
const MENU_IDS = ['claude-opus-5-5-medium', 'claude-opus-5-5-high', 'claude-sonnet-5-5-medium', 'claude-sonnet-5-5-high', 'gemini-4-neon-medium', 'gemini-4-neon-high', 'gemini-4-carbon-medium', 'gemini-4-carbon-high'];

describe('HANDOFF_PROMPT', () => {
  it('holds no character that wt, cmd or PowerShell would read (D6)', () => {
    for (const ch of `'"\`;%&|<>^$`) expect(HANDOFF_PROMPT, ch).not.toContain(ch);
    // PowerShell also takes the typographic quotes as quotes.
    for (const ch of '‘’‚‛“”„') expect(HANDOFF_PROMPT, ch).not.toContain(ch);
    expect(HANDOFF_PROMPT).toBe('讀 .ai/STATE.md（如果有 .ai/HANDOFF-agy.md 也讀），接續未完成的工作。');
  });
});

describe('isValidAgyModelId', () => {
  it('accepts claude-* and gemini-* ids of lowercase letters, digits and dashes', () => {
    for (const id of [...CLAUDE_IDS, ...MENU_IDS, 'gemini-pro-orchestrator']) expect(isValidAgyModelId(id), id).toBe(true);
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

describe('menuModels (12/8)', () => {
  it('offers Opus, Sonnet, Neon and Carbon at Medium and High, in that order', () => {
    const menu = menuModels(parseAgyModels(FIXTURE));
    expect(menu.map((m) => m.id)).toEqual(MENU_IDS);
    expect(menu.at(-1)).toEqual({ id: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' });
  });

  it('drops Low, XHigh, Hydrogen, the orchestrators and other models, and orders the rest whatever agy order is', () => {
    const shuffled = [...parseAgyModels(FIXTURE)].reverse();
    expect(menuModels(shuffled).map((m) => m.id)).toEqual(MENU_IDS);
    const extra = ['gemini-4-neon-xhigh', 'gemini-4-hydrogen-high', 'gemini-pro-orchestrator-neon', 'claude-opus-5-5-low', 'claude-haiku-5-5-high', 'claude-opus-5-5-higher'];
    expect(menuModels(extra.map((id) => ({ id, name: id })))).toEqual([]);
  });

  it('takes version numbers as dash-separated digit groups, for Claude and Gemini alike', () => {
    const ids = ['claude-opus---high', 'claude-opus-5--5-high', 'claude-sonnet-5-high', 'gemini-4-5-neon-high', 'gemini--neon-high'];
    expect(menuModels(ids.map((id) => ({ id, name: id }))).map((m) => m.id)).toEqual(['claude-sonnet-5-high', 'gemini-4-5-neon-high']);
  });

  it('keeps a newer version beside the old one, so a model agy renames never empties the menu', () => {
    const ids = ['claude-opus-5-5-high', 'claude-opus-6-0-high', 'claude-opus-6-0-medium'];
    expect(menuModels(ids.map((id) => ({ id, name: id }))).map((m) => m.id)).toEqual(['claude-opus-6-0-medium', 'claude-opus-5-5-high', 'claude-opus-6-0-high']);
  });
});

describe('buildModelOptions', () => {
  it('puts Claude Code first, then each agy model in the order given', () => {
    const options = buildModelOptions(menuModels(parseAgyModels(FIXTURE)));
    expect(options.map((o) => o.controller)).toEqual(['claude', ...MENU_IDS.map((id) => `agy:${id}`)]);
    expect(options[0].label).toBe('Claude Code (claude)');
    expect(options[2].label).toBe('agy · Claude Opus 5.5 (High)');
    expect(options[8].label).toBe('agy · Gemini 4 Carbon (High)');
  });

  it('offers Claude Code alone when agy lists nothing', () => {
    expect(buildModelOptions([])).toEqual([{ controller: 'claude', label: 'Claude Code (claude)' }]);
  });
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
