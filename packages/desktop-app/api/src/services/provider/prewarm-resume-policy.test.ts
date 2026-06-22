/// <reference types="jest" />

import {
  shouldBypassCodexNativeRecoveryResume,
  shouldBypassCodexPrewarmResume,
} from './prewarm-resume-policy';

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

describe('shouldBypassCodexNativeRecoveryResume', () => {
  const originalOverride = process.env.AGLIT_ENABLE_CODEX_NATIVE_RECOVERY_RESUME;

  afterEach(() => {
    if (originalOverride === undefined) {
      delete process.env.AGLIT_ENABLE_CODEX_NATIVE_RECOVERY_RESUME;
    } else {
      process.env.AGLIT_ENABLE_CODEX_NATIVE_RECOVERY_RESUME = originalOverride;
    }
  });

  it('bypasses Codex native resume for MCP-backed recovery sessions', () => {
    delete process.env.AGLIT_ENABLE_CODEX_NATIVE_RECOVERY_RESUME;

    expect(
      shouldBypassCodexNativeRecoveryResume({
        codexResumeSessionId: '11111111-2222-3333-4444-555555555555',
        isRecoverySession: true,
        provider: 'codex',
      })
    ).toBe(true);
  });

  it('keeps native resume for no-tool recovery sessions', () => {
    expect(
      shouldBypassCodexNativeRecoveryResume({
        codexResumeSessionId: '11111111-2222-3333-4444-555555555555',
        disableTools: true,
        isRecoverySession: true,
        provider: 'codex',
      })
    ).toBe(false);
  });

  it('allows native recovery resume behind an explicit override', () => {
    process.env.AGLIT_ENABLE_CODEX_NATIVE_RECOVERY_RESUME = '1';

    expect(
      shouldBypassCodexNativeRecoveryResume({
        codexResumeSessionId: '11111111-2222-3333-4444-555555555555',
        isRecoverySession: true,
        provider: 'codex',
      })
    ).toBe(false);
  });

  it('does not bypass non-recovery invocations', () => {
    expect(
      shouldBypassCodexNativeRecoveryResume({
        codexResumeSessionId: '11111111-2222-3333-4444-555555555555',
        isRecoverySession: false,
        provider: 'codex',
      })
    ).toBe(false);
  });
});
