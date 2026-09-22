import { canSendChatMessage, deriveChatInputRuntimeState } from './chatInputRuntimeState';

describe('canSendChatMessage', () => {
  it('keeps an interrupted session resumable while a stale loading flag clears', () => {
    expect(
      canSendChatMessage({
        loading: true,
        queueing: false,
        awaitingUserMessage: false,
        wasManuallyStoppedSession: true,
      })
    ).toBe(true);
  });

  it('accepts requested user input while a stale loading flag clears', () => {
    expect(
      canSendChatMessage({
        loading: true,
        queueing: false,
        awaitingUserMessage: true,
        wasManuallyStoppedSession: false,
      })
    ).toBe(true);
  });

  it('still blocks a normal active send while loading', () => {
    expect(
      canSendChatMessage({
        loading: true,
        queueing: false,
        awaitingUserMessage: false,
        wasManuallyStoppedSession: false,
      })
    ).toBe(false);
  });
});

describe('deriveChatInputRuntimeState durable task status', () => {
  it('keeps interrupted stopped-SSE sessions resumable without exposing Stop', () => {
    expect(
      deriveChatInputRuntimeState({
        loading: false,
        awaitingUserMessage: false,
        isChatActive: false,
        wasManuallyStoppedSession: true,
        effectivePendingApprovalPending: false,
        isVoiceMode: false,
        message: 'Resume this task',
        isVisiblePendingApprovalPending: false,
        canSend: true,
        hasPendingApprovalForMessage: false,
        activeSessionEntry: {
          status: 'stopped',
          executionStatus: 'interrupted',
        },
      })
    ).toMatchObject({
      sessionIsActive: true,
      stopAvailable: false,
      showQueuePendingButton: false,
      sendDisabled: false,
    });
  });
});
