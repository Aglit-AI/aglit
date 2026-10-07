import {
  classifyInvalidCodexNativeResume,
  hasAuditedSessionHandoff,
  isSuccessfulRespondToUserToolEntry,
  hasDurableVisibleAssistantReplyAfterLatestUserMessage,
  isVisibleAssistantReplyEntry,
  resolveProviderFinalizationRecoveryStrategy,
  shouldPromoteCompletedProviderMessage,
  shouldPublishCompletedProviderProgress,
} from './provider-finalization-policy';

describe('provider finalization recovery policy', () => {
  it('recognizes the canonical audited delivery receipt while rejecting errors, pending and prose', () => {
    const entry = {
      role: 'tool',
      tool_name: 'p1_system',
      arguments: { action: 'respond_to_user' },
      content: 'Response delivered to the user.',
      is_error: false,
      metadata: { isExecuting: false },
    };
    expect(isSuccessfulRespondToUserToolEntry(entry)).toBe(true);
    expect(isSuccessfulRespondToUserToolEntry({ ...entry, is_error: true })).toBe(false);
    expect(isSuccessfulRespondToUserToolEntry({ ...entry, metadata: { isExecuting: true } })).toBe(
      false
    );
    expect(isSuccessfulRespondToUserToolEntry({ ...entry, role: 'assistant' })).toBe(false);
    expect(
      isSuccessfulRespondToUserToolEntry({ ...entry, content: 'I delivered the response.' })
    ).toBe(false);
  });
  it('classifies only authoritative invalid native Codex thread errors', () => {
    expect(
      classifyInvalidCodexNativeResume(
        'thread/resume: thread/resume failed: no rollout found for thread id 019f-test'
      )
    ).toBe('native_resume_rollout_missing');
    expect(
      classifyInvalidCodexNativeResume('Custom tool call output is missing for call id: call_123')
    ).toBe('native_resume_missing_custom_tool_output');
    expect(classifyInvalidCodexNativeResume('thread/resume failed: temporary network error')).toBe(
      null
    );
  });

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

  it('selects native resume for an exited Grok provider with a valid session', () => {
    expect(
      resolveProviderFinalizationRecoveryStrategy({
        provider: 'grok',
        nativeSessionId: '01a06919-9369-77f1-9304-5165b5a1de67',
      })
    ).toEqual({
      kind: 'native_resume',
      nativeSessionId: '01a06919-9369-77f1-9304-5165b5a1de67',
    });
  });

  it('denies Grok recovery when its native session is missing', () => {
    expect(
      resolveProviderFinalizationRecoveryStrategy({
        provider: 'grok',
        nativeSessionId: null,
      })
    ).toEqual({ kind: 'none' });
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

  it('publishes clean provider text as non-terminal progress when todos remain', () => {
    expect(
      shouldPublishCompletedProviderProgress({
        providerTurnCompleted: true,
        finalMessage: 'I found the reconnect failure and the remaining validation step.',
        hasUnresolvedTodos: true,
        hasCompletedTerminalHandoff: false,
        hasPendingApproval: false,
        hasPendingInputRequest: false,
      })
    ).toBe(true);
  });

  it.each([
    ['no unresolved todos', { hasUnresolvedTodos: false }],
    ['provider turn failed', { providerTurnCompleted: false }],
    ['message is empty', { finalMessage: '' }],
    ['handoff already exists', { hasCompletedTerminalHandoff: true }],
    ['approval is pending', { hasPendingApproval: true }],
    ['input is pending', { hasPendingInputRequest: true }],
  ])('does not publish non-terminal progress when %s', (_label, override) => {
    expect(
      shouldPublishCompletedProviderProgress({
        providerTurnCompleted: true,
        finalMessage: 'Useful progress.',
        hasUnresolvedTodos: true,
        hasCompletedTerminalHandoff: false,
        hasPendingApproval: false,
        hasPendingInputRequest: false,
        ...override,
      })
    ).toBe(false);
  });

  it('accepts audited replies with unfinished steps without requesting another provider turn', () => {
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
    ).toBe(true);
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

  it('recognizes a visible provider reply before its durable timeline write completes', () => {
    expect(isVisibleAssistantReplyEntry({ role: 'assistant', content: 'Already delivered.' })).toBe(
      true
    );
    expect(
      isVisibleAssistantReplyEntry({
        role: 'assistant',
        content: 'Internal reasoning',
        metadata: { messageType: 'thought' },
      })
    ).toBe(false);
    expect(
      isVisibleAssistantReplyEntry({
        role: 'assistant',
        content: 'Recovery text',
        metadata: { hiddenFromConversation: true },
      })
    ).toBe(true);
  });

  it('treats a successful respond_to_user tool as the durable handoff', () => {
    expect(
      hasDurableVisibleAssistantReplyAfterLatestUserMessage([
        { role: 'user', content: 'Show mini chat suggestions' },
        {
          role: 'tool',
          tool_name: 'p1_system',
          content: 'OK',
          arguments: { action: 'respond_to_user', finalMessage: 'Done.' },
        },
      ])
    ).toBe(true);
  });

  it('treats a respond_to_user wait resolved by a follow-up as the durable handoff', () => {
    expect(
      hasDurableVisibleAssistantReplyAfterLatestUserMessage([
        { role: 'user', content: 'Show mini chat suggestions' },
        {
          role: 'tool',
          tool_name: 'p1_system',
          content:
            '[INSTRUCTIONS] The user replied while this tool was waiting.\n\n[USER MESSAGE] Continue with the same session.',
          arguments: { action: 'respond_to_user', finalMessage: 'Done.' },
          metadata: { waitingForUserResolved: true },
        },
      ])
    ).toBe(true);
  });

  it('does not treat a failed or pending respond_to_user tool as the durable handoff', () => {
    expect(
      hasDurableVisibleAssistantReplyAfterLatestUserMessage([
        { role: 'user', content: 'Show mini chat suggestions' },
        {
          role: 'tool',
          tool_name: 'p1_system',
          content:
            'proof.imageAssetUri must be an agent/session-scoped /session-assets/... image URI.',
          arguments: { action: 'respond_to_user', finalMessage: 'Done.' },
        },
      ])
    ).toBe(false);
    expect(
      hasDurableVisibleAssistantReplyAfterLatestUserMessage([
        { role: 'user', content: 'Show mini chat suggestions' },
        {
          role: 'tool',
          tool_name: 'p1_system',
          content: 'PENDING_EXECUTION',
          arguments: { action: 'respond_to_user', finalMessage: 'Done.' },
          metadata: { isExecuting: true },
        },
      ])
    ).toBe(false);
  });
});
