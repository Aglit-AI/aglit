/// <reference types="jest" />

import {
  CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS,
  normalizeCodexReasoningEffort,
  normalizeCodexServiceTier,
  resolveCodexDefaultSettings,
} from './codex-config';

describe('codex-config', () => {
  it('keeps verification tabs until their recorded proof is accepted', () => {
    expect(CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS).toContain(
      'reuse an existing verification tab instead of opening duplicates'
    );
    expect(CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS).toContain(
      'only after its proof has been recorded and independently accepted'
    );
    expect(CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS).toContain(
      'Never close a tab merely because it is hidden or backgrounded'
    );
    expect(CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS).toContain(
      'a periodic Public API or Wrangler restart can briefly produce ERR_CONNECTION_CLOSED'
    );
    expect(CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS).toContain('then refresh the same page');
    expect(CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS).toContain(
      'never run find against ~/Library/Application Support/Aglit AI'
    );
    expect(CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS).toContain(
      'run only one proof recording at a time'
    );
  });

  it('defaults to extra-high reasoning and fast service tier', () => {
    expect(resolveCodexDefaultSettings({})).toEqual({
      reasoningEffort: 'high',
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

  it('supports extra-high reasoning', () => {
    expect(normalizeCodexReasoningEffort('xhigh')).toBe('xhigh');
  });

  it('falls back on invalid inputs', () => {
    expect(normalizeCodexReasoningEffort('turbo')).toBe('high');
    expect(normalizeCodexServiceTier('turbo')).toBe('fast');
  });
});
