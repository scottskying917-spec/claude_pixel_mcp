import { describe, expect, it } from 'vitest';
import { controllerLook, lookOfModel, spriteKey } from './looks.ts';

describe('lookOfModel', () => {
  it.each([
    ['claude-fable-5-2', 'fable'],
    ['claude-opus-5-5[1m]', 'opus'],
    ['sonnet', 'sonnet'],
    ['claude-haiku-5-5', 'haiku'],
    ['GEMINI-4-HYDROGEN', 'hydrogen'],
    ['gemini-4-carbon-high', 'carbon'],
    ['gemini-4-neon-low', 'neon'],
    ['gemini-pro-orchestrator-argon', 'neon'],
    ['grok-5', 'grok'],
    ['gpt-6', null],
    ['', null],
  ] as const)('%s -> %s', (model, look) => {
    expect(lookOfModel(model)).toBe(look);
  });
});

describe('controllerLook', () => {
  it("is Claude Code's last model (Opus with none) or agy's model, Neon for an agy model of no family", () => {
    expect(controllerLook('claude', null)).toBe('opus');
    expect(controllerLook('claude', { model: 'haiku', effort: 'low' })).toBe('haiku');
    expect(controllerLook('agy:claude-sonnet-5-5-high', { model: 'haiku', effort: 'low' })).toBe('sonnet');
    expect(controllerLook('agy:some-model', null)).toBe('neon');
    expect(controllerLook('codex', { model: 'haiku', effort: 'low' })).toBe('codex');
    expect(spriteKey('codex')).toBe('creature_codex');
    expect(spriteKey('carbon')).toBe('creature_carbon');
  });
});
