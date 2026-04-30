/// <reference types="jest" />

import {
  normalizeCodexReasoningEffort,
  normalizeCodexServiceTier,
  resolveCodexDefaultSettings,
} from './codex-config';

describe('codex-config', () => {
  it('defaults to medium reasoning and fast service tier', () => {
    expect(resolveCodexDefaultSettings({})).toEqual({
      reasoningEffort: 'medium',
      serviceTier: 'fast',
    });
  });

  it('normalizes explicit overrides', () => {
    expect(
      resolveCodexDefaultSettings({
        AGLIT_CODEX_REASONING_EFFORT: ' HIGH ',
        AGLIT_CODEX_SERVICE_TIER: ' FLEX ',
      })
    ).toEqual({
      reasoningEffort: 'high',
      serviceTier: 'flex',
    });
  });

  it('falls back on invalid inputs', () => {
    expect(normalizeCodexReasoningEffort('turbo')).toBe('medium');
    expect(normalizeCodexServiceTier('turbo')).toBe('fast');
  });
});
