/// <reference types="jest" />

import {
  buildCodexNativeRecoveryResumePrompt,
  isLivePrewarmWaiterForAgent,
  shouldBypassCodexNativeRecoveryResume,
  shouldBypassCodexPrewarmResume,
} from './prewarm-resume-policy';

describe('isLivePrewarmWaiterForAgent', () => {
  it('requires a live invocation owned by the requested agent', () => {
    expect(
      isLivePrewarmWaiterForAgent(
        { agentId: 'aglit-agle-agent', status: 'active' },
        'aglit-agle-agent'
      )
    ).toBe(true);
  });

  it('rejects missing, inactive, and foreign-agent invocations', () => {
    expect(isLivePrewarmWaiterForAgent(null, 'aglit-agle-agent')).toBe(false);
    expect(
      isLivePrewarmWaiterForAgent(
        { agentId: 'aglit-agle-agent', status: 'stopped' },
        'aglit-agle-agent'
      )
    ).toBe(false);
    expect(
      isLivePrewarmWaiterForAgent({ agentId: 'root-agent', status: 'active' }, 'aglit-agle-agent')
    ).toBe(false);
  });
});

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
  it('uses Codex native resume for MCP-backed recovery sessions by default', () => {
    expect(
      shouldBypassCodexNativeRecoveryResume({
        codexResumeSessionId: '11111111-2222-3333-4444-555555555555',
        isRecoverySession: true,
        provider: 'codex',
      })
    ).toBe(false);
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

  it('does not allow recovery history replay to be enabled by environment override', () => {
    process.env.AGLIT_DISABLE_CODEX_NATIVE_RECOVERY_RESUME = '1';
    expect(
      shouldBypassCodexNativeRecoveryResume({
        codexResumeSessionId: '11111111-2222-3333-4444-555555555555',
        isRecoverySession: true,
        provider: 'codex',
      })
    ).toBe(false);
    delete process.env.AGLIT_DISABLE_CODEX_NATIVE_RECOVERY_RESUME;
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

describe('buildCodexNativeRecoveryResumePrompt', () => {
  it('sends only the current recovery instruction and attachment, never reconstructed history', () => {
    const prompt = buildCodexNativeRecoveryResumePrompt({
      attachmentPromptSection: 'Current attachment: proof.png',
      userQuery: 'Continue the interrupted validation.',
    });
    expect(prompt).toBe('Current attachment: proof.png\n\nContinue the interrupted validation.');
    expect(prompt).not.toContain('Earlier conversation');
  });
});
