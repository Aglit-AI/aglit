/// <reference types="jest" />

import {
  buildCodexNativeRecoveryResumePrompt,
  isLivePrewarmWaiterForAgent,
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

describe('buildCodexNativeRecoveryResumePrompt', () => {
  it('sends only the current recovery instruction and attachment, never reconstructed history', () => {
    const prompt = buildCodexNativeRecoveryResumePrompt({
      attachmentPromptSection: 'Current attachment: proof.png',
      userQuery: 'Continue the interrupted validation.',
    });
    expect(prompt).toBe('Current attachment: proof.png\n\nContinue the interrupted validation.');
    expect(prompt).not.toContain('Earlier conversation');
  });

  it('can carry bounded canonical continuity context when the native thread was inferred', () => {
    const prompt = buildCodexNativeRecoveryResumePrompt({
      continuityContext: 'Original product objective: repair device frames.',
      userQuery: 'The icon is still broken.',
    });

    expect(prompt).toBe(
      'Original product objective: repair device frames.\n\nThe icon is still broken.'
    );
  });

  it('keeps the beginning and recent tail of oversized continuity context', () => {
    const continuityContext = `original-objective:${'a'.repeat(30_000)}:recent-product-state`;
    const prompt = buildCodexNativeRecoveryResumePrompt({
      continuityContext,
      userQuery: 'Continue.',
    });

    expect(prompt).toContain('original-objective:');
    expect(prompt).toContain('[older continuity context omitted]');
    expect(prompt).toContain(':recent-product-state');
    expect(prompt.length).toBeLessThan(24_100);
  });
});
