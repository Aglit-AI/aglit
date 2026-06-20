import {
  buildProviderExitAutoFinalizationEvent,
  shouldCompleteQueuedMessageOnProviderExit,
  shouldAutoFinalizeProviderExit,
} from './provider-exit-finalization';

describe('shouldAutoFinalizeProviderExit', () => {
  it('finalizes a clean plain assistant answer', () => {
    expect(
      shouldAutoFinalizeProviderExit({
        success: true,
        assistantResponse: 'Hi.',
        providerEventType: null,
        alreadyFinalized: false,
        clarificationRequested: false,
        hasUnresolvedTodos: false,
      })
    ).toBe(true);
  });

  it('does not finalize provider error fallbacks', () => {
    expect(
      shouldAutoFinalizeProviderExit({
        success: true,
        assistantResponse: 'Sorry, something went wrong.',
        providerEventType: 'provider_error',
        alreadyFinalized: false,
        clarificationRequested: false,
        hasUnresolvedTodos: false,
      })
    ).toBe(false);
  });

  it('finalizes a final_answer provider exit', () => {
    expect(
      shouldAutoFinalizeProviderExit({
        success: true,
        assistantResponse: 'Hi.',
        providerEventType: 'final_answer',
        alreadyFinalized: false,
        clarificationRequested: false,
        hasUnresolvedTodos: false,
      })
    ).toBe(true);
  });

  it('finalizes a cancelled respond_to_user when a final answer exists', () => {
    expect(
      shouldAutoFinalizeProviderExit({
        success: true,
        assistantResponse: 'Hi.',
        providerEventType: 'respond_to_user_cancelled',
        alreadyFinalized: false,
        clarificationRequested: false,
        hasUnresolvedTodos: false,
      })
    ).toBe(true);
  });

  it('does not finalize while unresolved todos remain', () => {
    expect(
      shouldAutoFinalizeProviderExit({
        success: true,
        assistantResponse: 'Done.',
        providerEventType: null,
        alreadyFinalized: false,
        clarificationRequested: false,
        hasUnresolvedTodos: true,
      })
    ).toBe(false);
  });

  it('does not finalize empty answers', () => {
    expect(
      shouldAutoFinalizeProviderExit({
        success: true,
        assistantResponse: '   ',
        providerEventType: null,
        alreadyFinalized: false,
        clarificationRequested: false,
        hasUnresolvedTodos: false,
      })
    ).toBe(false);
  });
});

describe('buildProviderExitAutoFinalizationEvent', () => {
  it('builds the canonical provider-exit session_finalized event', () => {
    expect(buildProviderExitAutoFinalizationEvent(' Hi. ')).toEqual({
      type: 'session_finalized',
      finalMessage: 'Hi.',
      finalMessageSource: 'provider_final_answer',
      hiddenFromConversation: false,
      source: 'provider_exit_auto_finalize',
    });
  });

  it('returns null for empty assistant responses', () => {
    expect(buildProviderExitAutoFinalizationEvent('   ')).toBeNull();
  });
});


describe('shouldCompleteQueuedMessageOnProviderExit', () => {
  it('completes queued messages after a finalized provider exit', () => {
    expect(
      shouldCompleteQueuedMessageOnProviderExit({
        success: true,
        alreadyFinalized: true,
        clarificationRequested: false,
      })
    ).toBe(true);
  });

  it('completes queued messages after an intentional clarification wait', () => {
    expect(
      shouldCompleteQueuedMessageOnProviderExit({
        success: true,
        alreadyFinalized: false,
        clarificationRequested: true,
      })
    ).toBe(true);
  });

  it('keeps queued messages pending when Codex exits without a final response', () => {
    expect(
      shouldCompleteQueuedMessageOnProviderExit({
        success: true,
        alreadyFinalized: false,
        clarificationRequested: false,
      })
    ).toBe(false);
  });

  it('keeps queued messages pending on provider failure', () => {
    expect(
      shouldCompleteQueuedMessageOnProviderExit({
        success: false,
        alreadyFinalized: true,
        clarificationRequested: false,
      })
    ).toBe(false);
  });
});
