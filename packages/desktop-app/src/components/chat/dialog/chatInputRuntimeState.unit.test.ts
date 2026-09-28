import {
  canSendChatMessage,
  deriveChatInputRuntimeState,
  hasActiveToolExecution,
} from './chatInputRuntimeState';

describe('post-tool composer state', () => {
  const executions = [{ metadata: { isExecuting: true } }];

  it('does not keep Stop active after a tool-bearing session completes', () => {
    expect(
      hasActiveToolExecution({
        awaitingUserMessage: false,
        sessionEnded: true,
        sessionStopped: false,
        executions,
      })
    ).toBe(false);
    expect(
      deriveChatInputRuntimeState({
        loading: false,
        hasExecutingToolExecution: false,
        awaitingUserMessage: false,
        isChatActive: false,
        wasManuallyStoppedSession: false,
        effectivePendingApprovalPending: false,
        isVoiceMode: false,
        message: 'Follow up',
        isVisiblePendingApprovalPending: false,
        canSend: true,
        hasPendingApprovalForMessage: false,
        activeSessionEntry: { status: 'ended', executionStatus: 'completed' },
      })
    ).toMatchObject({ stopAvailable: false, sendDisabled: false });
  });

  it('still keeps Stop available while a tool is actually executing', () => {
    expect(
      hasActiveToolExecution({
        awaitingUserMessage: false,
        sessionEnded: false,
        sessionStopped: false,
        executions,
      })
    ).toBe(true);
  });
});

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
