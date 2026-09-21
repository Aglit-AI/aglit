import {
  canQueueActiveFollowUp,
  deriveChatInputRuntimeState,
  resolveChatInputRuntimeSessionIds,
  restoreChatDraftAfterFailedSend,
  shouldQueueFollowUpForSession,
} from './chatInputRuntimeState';

const baseParams = {
  loading: false,
  awaitingUserMessage: false,
  isChatActive: false,
  wasManuallyStoppedSession: false,
  effectivePendingApprovalPending: false,
  currentSessionHasPausedAction: false,
  isVoiceMode: false,
  message: '',
  isVisiblePendingApprovalPending: false,
  canSend: true,
  hasPendingApprovalForMessage: false,
};

describe('deriveChatInputRuntimeState', () => {
  it('keeps the concrete chat session authoritative when the stream alias changes', () => {
    expect(
      resolveChatInputRuntimeSessionIds({
        currentSessionId: 'chat-session',
        sessionId: 'route-session',
        sessionIdForStreams: 'stream-only-transient',
      })
    ).toEqual({
      effectiveSessionId: 'chat-session',
      streamSessionId: 'stream-only-transient',
    });
  });

  it('does not queue a follow-up when stale local flags disagree with an ended runtime entry', () => {
    expect(
      shouldQueueFollowUpForSession({
        status: 'ended',
        isStreaming: true,
        hasPendingApproval: true,
      })
    ).toBe(false);
    expect(
      shouldQueueFollowUpForSession({
        status: 'active',
        isStreaming: true,
      })
    ).toBe(true);
  });

  it('does not show active controls for stopped sessions with stale run flags', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      activeSessionEntry: {
        status: 'stopped',
        isStreaming: true,
        hasPendingApproval: true,
      },
      streamKeySessionEntry: {
        status: 'stopped',
        isStreaming: true,
        hasPendingApproval: true,
      },
    });

    expect(state.stopAvailable).toBe(false);
    expect(state.showQueuePendingButton).toBe(false);
  });

  it('shows the queue plus button for active stream signals even before isChatActive catches up', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      message: 'next question',
      streamKeySessionEntry: {
        status: 'active',
        isStreaming: true,
      },
    });

    expect(state.stopAvailable).toBe(true);
    expect(state.showQueuePendingButton).toBe(true);
  });

  it('keeps the queue action enabled while an active run is loading', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      loading: true,
      canSend: false,
      message: 'one more thing',
      streamKeySessionEntry: {
        status: 'active',
        isStreaming: true,
      },
    });

    expect(state.showQueuePendingButton).toBe(true);
    expect(state.sendDisabled).toBe(false);
    expect(
      canQueueActiveFollowUp({
        entry: {
          status: 'active',
          isStreaming: true,
        },
        message: 'one more thing',
        isConnectionDegraded: false,
        hasPendingAttachments: false,
        isPublicLayout: false,
      })
    ).toBe(true);
  });

  it('does not show a send control for an empty message while the session is active', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      streamKeySessionEntry: {
        status: 'active',
        isStreaming: true,
      },
    });
    expect(state.stopAvailable).toBe(true);
    expect(state.showQueuePendingButton).toBe(false);
  });

  it('keeps awaiting-user sessions marked active without making them abortable', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      awaitingUserMessage: true,
      activeSessionEntry: {
        status: 'active',
        awaitingUserMessage: true,
      },
    });

    expect(state.sessionIsActive).toBe(true);
    expect(state.stopAvailable).toBe(false);
    expect(state.showQueuePendingButton).toBe(false);
  });

  it('lets a terminal system action override a stale streaming flag', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      activeSessionEntry: {
        status: 'active',
        isStreaming: true,
        awaitingUserMessage: true,
        pausedAction: {
          tool: {
            name: 'p1_system',
            arguments: { action: 'respond_to_user', finalMessage: 'Finished.' },
          },
        } as any,
      },
    });

    expect(state.sessionIsActive).toBe(true);
    expect(state.stopAvailable).toBe(false);
    expect(state.showQueuePendingButton).toBe(false);
  });

  it('hides the queue plus button while a visible approval is pending', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      message: 'approve this follow-up later',
      isVisiblePendingApprovalPending: true,
      streamKeySessionEntry: {
        status: 'active',
        isStreaming: true,
      },
    });

    expect(state.stopAvailable).toBe(true);
    expect(state.showQueuePendingButton).toBe(false);
  });

  it('keeps stop controls stable while the authoritative session is awaiting approval', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      effectivePendingApprovalPending: true,
      currentSessionHasPausedAction: true,
      activeSessionEntry: {
        status: 'active',
        hasPendingApproval: true,
      },
    });

    expect(state.sessionIsActive).toBe(true);
    expect(state.stopAvailable).toBe(true);
    expect(state.showQueuePendingButton).toBe(false);
  });
  it('ignores competing local and tool-derived activity hints', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      loading: true,
      isChatActive: true,
      effectivePendingApprovalPending: true,
      currentSessionHasPausedAction: true,
    });
    expect(state.sessionIsActive).toBe(false);
    expect(state.stopAvailable).toBe(false);
  });
  it('does not let legacy local stop or awaiting flags override the runtime entry', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      wasManuallyStoppedSession: true,
      awaitingUserMessage: true,
      activeSessionEntry: {
        status: 'active',
        awaitingUserMessage: false,
      },
    });
    expect(state.sessionIsActive).toBe(true);
    expect(state.stopAvailable).toBe(true);
  });
});

describe('restoreChatDraftAfterFailedSend', () => {
  it('restores the exact sent draft when delivery failed before a new draft was entered', () => {
    expect(restoreChatDraftAfterFailedSend('', 'please retry this exact message')).toBe(
      'please retry this exact message'
    );
  });

  it('never overwrites a newer draft after an older send fails', () => {
    expect(restoreChatDraftAfterFailedSend('newer draft', 'older failed message')).toBe(
      'newer draft'
    );
  });
});
