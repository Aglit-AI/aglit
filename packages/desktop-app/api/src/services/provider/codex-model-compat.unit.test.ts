import {
  DEFAULT_CODEX_COMPATIBLE_MODEL,
  normalizeCodexCompatibleModel,
} from './codex-model-compat';

describe('Codex model compatibility', () => {
  it('falls back before launch when a configured model is unknown to Codex', () => {
    expect(DEFAULT_CODEX_COMPATIBLE_MODEL).toBe('gpt-6.1-sol');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-unknown')).toBe('gpt-6.1-sol');
  });

  it('preserves supported Codex and non-Codex selections', () => {
    expect(normalizeCodexCompatibleModel('codex', 'gpt-6-astra')).toBe('gpt-6-astra');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-6.1-sol')).toBe('gpt-6.1-sol');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-6-sol')).toBe('gpt-6-sol');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-5.6')).toBe('gpt-6.1-sol');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-5.6-sol')).toBe('gpt-5.6-sol');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-5.6-terra')).toBe('gpt-5.6-terra');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-5.6-luna')).toBe('gpt-5.6-luna');
    expect(normalizeCodexCompatibleModel('codex', 'gpt-5.4')).toBe('gpt-6.1-sol');
    expect(normalizeCodexCompatibleModel('anthropic', 'claude-sonnet')).toBe('claude-sonnet');
  });

  it('never rewrites the configured default based on local auth mode', () => {
    expect(normalizeCodexCompatibleModel('codex', DEFAULT_CODEX_COMPATIBLE_MODEL)).toBe(
      DEFAULT_CODEX_COMPATIBLE_MODEL
    );
  });
});
