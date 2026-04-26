/// <reference types="jest" />

import { shouldBypassCodexPrewarmResume } from './prewarm-resume-policy';

describe('shouldBypassCodexPrewarmResume', () => {
  it('returns true for active codex prewarm invocations', () => {
    expect(
      shouldBypassCodexPrewarmResume({
        prewarm: true,
        provider: 'codex',
      })
    ).toBe(true);
  });

  it('returns true for active openai prewarm invocations', () => {
    expect(
      shouldBypassCodexPrewarmResume({
        prewarm: true,
        provider: 'openai',
      })
    ).toBe(true);
  });

  it('returns false for non-prewarm invocations', () => {
    expect(
      shouldBypassCodexPrewarmResume({
        prewarm: false,
        provider: 'codex',
      })
    ).toBe(false);
  });

  it('returns false for non-codex providers', () => {
    expect(
      shouldBypassCodexPrewarmResume({
        prewarm: true,
        provider: 'anthropic',
      })
    ).toBe(false);
  });
});
