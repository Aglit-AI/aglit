import {
  DEFAULT_CODEX_COMPATIBLE_MODEL,
  normalizeCodexCompatibleModel,
} from './codex-model-compat';

describe('Codex model compatibility', () => {
  it('falls back before launch when a configured model is unknown to Codex', () => {
    expect(DEFAULT_CODEX_COMPATIBLE_MODEL).toBe('gpt-5.6');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-unknown')).toBe('gpt-5.6');
  });

  it('preserves supported Codex and non-Codex selections', () => {
    expect(normalizeCodexCompatibleModel('codex', 'gpt-5.6')).toBe('gpt-5.6');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-5.4')).toBe('gpt-5.4');
    expect(normalizeCodexCompatibleModel('anthropic', 'claude-sonnet')).toBe('claude-sonnet');
  });
});
