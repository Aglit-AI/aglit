import {
  hasAuditedSessionHandoff,
  hasDurableVisibleAssistantReplyAfterLatestUserMessage,
  resolveProviderFinalizationRecoveryStrategy,
  shouldPromoteCompletedProviderMessage,
} from './provider-finalization-policy';

describe('provider finalization recovery policy', () => {
  it('selects native resume for an exited Codex provider with a valid thread', () => {
    expect(
      resolveProviderFinalizationRecoveryStrategy({
        provider: 'codex',
        nativeCodexSessionId: 'native-codex-thread',
      })
    ).toEqual({ kind: 'native_resume', nativeSessionId: 'native-codex-thread' });
  });

  it('never forks a fresh Codex continuation after native resume failure', () => {
    expect(
      resolveProviderFinalizationRecoveryStrategy({
        provider: 'codex',
        nativeCodexSessionId: 'missing-native-thread',
      })
    ).toEqual({ kind: 'native_resume', nativeSessionId: 'missing-native-thread' });
  });

  it('denies Codex recovery when its native thread is missing or invalid', () => {
    for (const nativeCodexSessionId of [null, '', '   ']) {
      expect(
        resolveProviderFinalizationRecoveryStrategy({
          provider: 'codex',
          nativeCodexSessionId,
        })
      ).toEqual({ kind: 'none' });
    }
  });

  it('keeps ordinary provider recovery on the fresh continuation path', () => {
    expect(
      resolveProviderFinalizationRecoveryStrategy({
        provider: 'gemini',
        nativeCodexSessionId: null,
      })
    ).toEqual({ kind: 'fresh_once' });
  });

  it('does not treat provider prose alone as an audited terminal handoff', () => {
    expect(
      hasAuditedSessionHandoff({
        hasStructuredTerminalCompletion: false,
        clarificationRequested: false,
        hasUnresolvedTodos: false,
      })
    ).toBe(false);
  });

  it('promotes a completed provider final message when all work is resolved', () => {
    expect(
      shouldPromoteCompletedProviderMessage({
        providerTurnCompleted: true,
        finalMessage: 'The requested work is complete.',
        hasUnresolvedTodos: false,
        hasCompletedTerminalHandoff: false,
        hasPendingApproval: false,
        hasPendingInputRequest: false,
      })
    ).toBe(true);
  });

  it.each([
    ['provider turn did not complete', { providerTurnCompleted: false }],
    ['final message is empty', { finalMessage: '   ' }],
    ['todos remain', { hasUnresolvedTodos: true }],
    ['terminal handoff already completed', { hasCompletedTerminalHandoff: true }],
    ['approval is pending', { hasPendingApproval: true }],
    ['input request is pending', { hasPendingInputRequest: true }],
  ])('does not promote when %s', (_label, override) => {
    expect(
      shouldPromoteCompletedProviderMessage({
        providerTurnCompleted: true,
        finalMessage: 'The requested work is complete.',
        hasUnresolvedTodos: false,
        hasCompletedTerminalHandoff: false,
        hasPendingApproval: false,
        hasPendingInputRequest: false,
        ...override,
      })
    ).toBe(false);
  });

  it('accepts only completed audited replies or explicit clarification', () => {
    expect(
      hasAuditedSessionHandoff({
        hasStructuredTerminalCompletion: true,
        clarificationRequested: false,
        hasUnresolvedTodos: false,
      })
    ).toBe(true);
    expect(
      hasAuditedSessionHandoff({
        hasStructuredTerminalCompletion: false,
        clarificationRequested: true,
        hasUnresolvedTodos: true,
      })
    ).toBe(true);
    expect(
      hasAuditedSessionHandoff({
        hasStructuredTerminalCompletion: true,
        clarificationRequested: false,
        hasUnresolvedTodos: true,
      })
    ).toBe(false);
  });

  it('requires a visible durable assistant message after the latest user turn', () => {
    expect(
      hasDurableVisibleAssistantReplyAfterLatestUserMessage([
        { role: 'assistant', content: 'Old reply', metadata: { messageType: 'message' } },
        { role: 'user', content: 'New request' },
        { role: 'assistant', content: 'Interim text', metadata: { messageType: 'thought' } },
      ])
    ).toBe(false);
    expect(
      hasDurableVisibleAssistantReplyAfterLatestUserMessage([
        { role: 'user', content: 'New request' },
        {
          role: 'assistant',
          content: 'Durable reply',
          metadata: { providerExitAutoFinalized: true, messageType: 'message' },
        },
      ])
    ).toBe(true);
  });
});
