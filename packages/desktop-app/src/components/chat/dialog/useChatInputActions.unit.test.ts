import {
  canQueueActiveFollowUp,
  clearChatDraftAfterProgrammaticSend,
  deriveChatInputRuntimeState,
  resolveChatInputRuntimeSessionIds,
  restoreChatDraftAfterFailedSend,
  sendAutoLaunchMessage,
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
  it.each([
    undefined,
    { status: 'ended' as const, executionStatus: 'completed' },
    { status: 'active' as const, awaitingUserMessage: true },
  ])('shows Stop during dispatch despite the previous session snapshot (%j)', entry => {
    const pending = deriveChatInputRuntimeState({
      ...baseParams,
      localSendPending: true,
      awaitingUserMessage: true,
      activeSessionEntry: entry,
    });
    expect(pending.stopAvailable).toBe(true);
    expect(pending.sessionIsActive).toBe(true);
    expect(pending.showQueuePendingButton).toBe(false);
    const settled = deriveChatInputRuntimeState({
      ...baseParams,
      localSendPending: false,
      activeSessionEntry: entry,
    });
    expect(settled.stopAvailable).toBe(false);
  });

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

  it('keeps Stop through delayed tool events and restores Send only after completion', () => {
    const duringTool = deriveChatInputRuntimeState({
      ...baseParams,
      hasExecutingToolExecution: true,
      isChatActive: true,
      activeSessionEntry: {
        status: 'active',
        executionStatus: 'running',
        isStreaming: false,
      },
    });
    expect(duringTool.stopAvailable).toBe(true);

    const beforeSnapshot = deriveChatInputRuntimeState({
      ...baseParams,
      hasExecutingToolExecution: true,
      isChatActive: true,
    });
    expect(beforeSnapshot.stopAvailable).toBe(true);

    const completed = deriveChatInputRuntimeState({
      ...baseParams,
      hasExecutingToolExecution: true,
      isChatActive: true,
      activeSessionEntry: {
        status: 'ended',
        executionStatus: 'completed',
        isStreaming: false,
      },
    });
    expect(completed.stopAvailable).toBe(false);
    expect(completed.sendDisabled).toBe(false);

    const nextMessage = deriveChatInputRuntimeState({
      ...baseParams,
      loading: true,
      isChatActive: true,
      activeSessionEntry: {
        status: 'ended',
        executionStatus: 'completed',
        isStreaming: false,
      },
    });
    expect(nextMessage.stopAvailable).toBe(true);
  });
  it('shows Stop immediately while a dispatched follow-up awaits its active-session update', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      loading: true,
      isChatActive: true,
    });
    expect(state.sessionIsActive).toBe(true);
    expect(state.stopAvailable).toBe(true);
  });
  it('does not revive a manually stopped session from a stale local latch', () => {
    const state = deriveChatInputRuntimeState({
      ...baseParams,
      loading: true,
      isChatActive: true,
      wasManuallyStoppedSession: true,
    });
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

describe('clearChatDraftAfterProgrammaticSend', () => {
  it('clears a matching draft after the windowed launch message is dispatched', () => {
    expect(clearChatDraftAfterProgrammaticSend('  launch this chat  ', 'launch this chat')).toBe(
      ''
    );
  });

  it('preserves a newer draft typed while the launch message is dispatching', () => {
    expect(clearChatDraftAfterProgrammaticSend('new follow-up', 'launch this chat')).toBe(
      'new follow-up'
    );
  });
});

describe('sendAutoLaunchMessage', () => {
  it('clears the sent launch prompt before a delayed tool result and keeps it clear on completion', async () => {
    let draft = '  check CPU once  ';
    const setMessage = jest.fn((next: string | ((current: string) => string)) => {
      draft = typeof next === 'function' ? next(draft) : next;
    });
    let finishTurn: (() => void) | undefined;
    const handleStream = jest.fn(
      () =>
        new Promise<void>(resolve => {
          finishTurn = resolve;
        })
    );

    const turn = sendAutoLaunchMessage({ message: 'check CPU once' }, setMessage, handleStream);
    expect(draft).toBe('');
    expect(handleStream).toHaveBeenCalledTimes(1);
    finishTurn?.();
    await turn;
    expect(draft).toBe('');
  });

  it('restores a failed launch only if no newer draft replaced it', async () => {
    let draft = 'check CPU once';
    const setMessage = jest.fn((next: string | ((current: string) => string)) => {
      draft = typeof next === 'function' ? next(draft) : next;
    });
    const handleStream = jest.fn(async (payload: { onDeliveryFailure?: () => void }) => {
      payload.onDeliveryFailure?.();
    });

    await sendAutoLaunchMessage({ message: 'check CPU once' }, setMessage, handleStream);
    expect(draft).toBe('check CPU once');

    draft = 'a different follow-up';
    await sendAutoLaunchMessage({ message: 'check CPU once' }, setMessage, handleStream);
    expect(draft).toBe('a different follow-up');
  });
});
