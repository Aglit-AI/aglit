/// <reference types="jest" />

import { normalizeCodexReasoningEffort, resolveCodexDefaultSettings } from './codex-config';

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
      })
    ).toEqual({
      reasoningEffort: 'high',
      serviceTier: 'fast',
    });
  });

  it('supports extra-high reasoning', () => {
    expect(normalizeCodexReasoningEffort('xhigh')).toBe('xhigh');
  });

  it('falls back on invalid inputs', () => {
    expect(normalizeCodexReasoningEffort('turbo')).toBe('medium');
  });
});
