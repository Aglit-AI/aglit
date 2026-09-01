import { deriveChatInputRuntimeState } from './chatInputRuntimeState';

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
