import { deriveSessionActivityState } from './sessionActivityState';

describe('deriveSessionActivityState durable task status', () => {
  it('distinguishes a stopped clarification wait from manual stop even with a retained provider', () => {
    expect(
      deriveSessionActivityState({
        status: 'stopped',
        awaitingUserMessage: true,
        providerProcessAlive: true,
      })
    ).toMatchObject({
      isStopped: false,
      isUnfinished: true,
      isNeedsAttention: true,
      isAwaitingUserMessage: true,
      isRunActive: false,
      canShowRunControls: false,
    });
  });
  it('keeps a resuming task execution-active when stopped SSE is stale', () => {
    expect(
      deriveSessionActivityState({
        status: 'stopped',
        executionStatus: 'resuming',
      })
    ).toMatchObject({
      isStopped: false,
      isEnded: false,
      isUnfinished: true,
      isRunActive: true,
      canShowRunControls: true,
    });
  });

  it('keeps an interrupted task unfinished without a false Stop control', () => {
    expect(
      deriveSessionActivityState({ status: 'stopped', executionStatus: 'interrupted' })
    ).toMatchObject({
      isStopped: false,
      isEnded: false,
      isUnfinished: true,
      isRunActive: false,
      canShowRunControls: false,
    });
  });

  it('shows Stop when an interrupted task still has a live provider stream', () => {
    expect(
      deriveSessionActivityState({
        status: 'active',
        executionStatus: 'interrupted',
        isStreaming: true,
      })
    ).toMatchObject({
      isUnfinished: true,
      isRunActive: true,
      canShowRunControls: true,
    });
  });

  it('marks blocked task work as unfinished attention without execution controls', () => {
    expect(
      deriveSessionActivityState({ status: 'stopped', executionStatus: 'blocked' })
    ).toMatchObject({
      isStopped: false,
      isEnded: false,
      isUnfinished: true,
      isNeedsAttention: true,
      isRunActive: false,
      canShowRunControls: false,
    });
  });

  it('keeps Stop visible while the provider process is alive despite stale awaiting-user state', () => {
    expect(
      deriveSessionActivityState({
        status: 'active',
        executionStatus: 'running',
        isStreaming: true,
        awaitingUserMessage: true,
        providerProcessAlive: true,
      })
    ).toMatchObject({
      isStopped: false,
      isEnded: false,
      isUnfinished: true,
      isAwaitingUserMessage: true,
      isRunActive: true,
      canShowRunControls: true,
    });
  });

  it('does not treat a real clarification wait with no provider process as running', () => {
    expect(
      deriveSessionActivityState({
        status: 'active',
        executionStatus: 'running',
        isStreaming: true,
        awaitingUserMessage: true,
        providerProcessAlive: false,
      })
    ).toMatchObject({
      isRunActive: false,
    });
  });

  it('keeps native tool approvals execution-active', () => {
    expect(
      deriveSessionActivityState({
        status: 'active',
        isStreaming: true,
        hasPendingApproval: true,
        awaitingUserMessage: true,
        pausedAction: {
          id: 'approval-1',
          type: 'tool',
          status: 'pending',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          agentId: 'agent-1',
          tool: {
            name: 'p1_desktop',
            presentation: {
              resolvedToolId: 'p1_desktop',
              displayName: 'Desktop',
              actionLabel: 'View',
              appIcon: null,
              appId: null,
            },
            arguments: {},
          },
        },
      })
    ).toMatchObject({
      isRunActive: true,
      isAwaitingUserMessage: true,
    });
  });

  it('treats durable completion as terminal even when SSE still says active', () => {
    expect(
      deriveSessionActivityState({
        status: 'active',
        executionStatus: 'completed',
      })
    ).toMatchObject({
      isStopped: false,
      isEnded: true,
      isUnfinished: false,
      isRunActive: false,
      canShowRunControls: false,
    });
  });

  it('keeps Stop visible when completion metadata is stale but the provider process is alive', () => {
    expect(
      deriveSessionActivityState({
        status: 'ended',
        executionStatus: 'completed',
        providerProcessAlive: true,
      })
    ).toMatchObject({
      isStopped: false,
      isEnded: false,
      isRunActive: true,
      canShowRunControls: true,
    });
  });
});
