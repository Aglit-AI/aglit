/// <reference types="jest" />

import {
  CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS,
  normalizeCodexReasoningEffort,
  resolveCodexDefaultSettings,
} from './codex-config';

describe('codex-config', () => {
  it('preserves proof while cleaning up owned verification tabs', () => {
    expect(CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS).toContain(
      'reuse an existing verification tab instead of opening duplicates'
    );
    expect(CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS).toContain(
      'saved; retain the proof assets for independent review'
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

  it('defaults to medium reasoning and normal service tier', () => {
    expect(resolveCodexDefaultSettings({})).toEqual({
      reasoningEffort: 'medium',
      serviceTier: 'default',
    });
  });

  it('normalizes explicit overrides', () => {
    expect(
      resolveCodexDefaultSettings({
        AGLIT_CODEX_REASONING_EFFORT: ' HIGH ',
      })
    ).toEqual({
      reasoningEffort: 'high',
      serviceTier: 'default',
    });
  });

  it('supports extra-high reasoning', () => {
    expect(normalizeCodexReasoningEffort('xhigh')).toBe('xhigh');
  });

  it('falls back on invalid inputs', () => {
    expect(normalizeCodexReasoningEffort('turbo')).toBe('medium');
  });
});
