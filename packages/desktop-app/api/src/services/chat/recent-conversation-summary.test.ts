import type { ConversationSummary } from '@aglit-ai/types';

import {
  buildActiveSessionStateMap,
  serializeRecentConversationSummary,
} from './recent-conversation-summary';

const baseConversation = (overrides: Partial<ConversationSummary> = {}): ConversationSummary =>
  ({
    id: 'session-1',
    agentId: 'root-agent',
    agentName: 'Assistant',
    title: 'Test session',
    lastActivity: new Date('2026-02-26T07:04:00.000Z'),
    messageCount: 1,
    toolExecutionCount: 1,
    hasErrors: false,
    ...overrides,
  }) as ConversationSummary;

describe('recent conversation summary serialization', () => {
  it.each(['stopped', 'ended'] as const)(
    'does not label a retained %s snapshot running',
    status => {
      const entries = buildActiveSessionStateMap([{ sessionId: 'session-1', status }]);
      expect(
        serializeRecentConversationSummary(baseConversation(), entries.get('session-1'))
      ).toMatchObject({
        status: 'completed',
        executionStatus: 'completed',
        awaitingUserMessage: false,
      });
    }
  );

  it('keeps stopped clarification snapshots blocked with their waiting flag', () => {
    const entries = buildActiveSessionStateMap([
      { sessionId: 'session-1', status: 'stopped', awaitingUserMessage: true },
    ]);
    expect(
      serializeRecentConversationSummary(baseConversation(), entries.get('session-1'))
    ).toMatchObject({
      status: 'paused',
      executionStatus: 'blocked',
      awaitingUserMessage: true,
    });
  });
  it('represents awaiting-user active snapshots as active', () => {
    const activeMap = buildActiveSessionStateMap([
      {
        sessionId: 'session-1',
        status: 'active',
        awaitingUserMessage: true,
      },
    ]);

    const summary = serializeRecentConversationSummary(
      baseConversation(),
      activeMap.get('session-1')
    );

    expect(summary.status).toBe('active');
    expect(summary.hasPendingApproval).toBe(false);
    expect(summary.awaitingUserMessage).toBe(true);
    expect(summary.executionStatus).toBe('blocked');
    expect(summary.sessionContext?.awaitingUserMessage).toBe(true);
  });

  it('keeps approval-blocked provider sessions active', () => {
    const activeMap = buildActiveSessionStateMap([
      {
        sessionId: 'session-1',
        status: 'active',
        hasPendingApproval: true,
      },
    ]);

    const summary = serializeRecentConversationSummary(
      baseConversation(),
      activeMap.get('session-1')
    );

    expect(summary.status).toBe('active');
    expect(summary.hasPendingApproval).toBe(true);
  });

  it('does not revive a completed session from persisted awaiting-user context', () => {
    const summary = serializeRecentConversationSummary(
      baseConversation({
        sessionContext: {
          awaitingUserMessage: true,
        },
      } as Partial<ConversationSummary>)
    );

    expect(summary.status).toBe('completed');
  });

  it.each(['missing', 'stopped', 'ended'] as const)(
    'keeps a provider-interrupted durable task visible with a %s snapshot',
    snapshotStatus => {
      const activeMap = buildActiveSessionStateMap(
        snapshotStatus === 'missing' ? [] : [{ sessionId: 'session-1', status: snapshotStatus }],
        [
          {
            id: 'run-1',
            taskId: 'task-1',
            sessionId: 'session-1',
            triggerKind: 'manual',
            triggerKey: 'manual:1',
            priority: 'p1',
            state: 'running',
            payload: null,
            ownerId: 'old-generation',
            leaseExpiresAt: Date.now() + 60_000,
            providerPid: 12345,
            resourceKey: null,
            waitReason: null,
            waitCondition: null,
            availableAt: Date.now(),
            enqueuedAt: Date.now(),
            startedAt: Date.now(),
            finishedAt: null,
            attempt: 1,
            updatedAt: Date.now(),
          },
        ]
      );

      const summary = serializeRecentConversationSummary(
        baseConversation(),
        activeMap.get('session-1')
      );
      expect(summary.status).toBe('active');
      expect(summary.executionStatus).toBe('interrupted');
      expect(summary.sessionContext?.executionStatus).toBe('interrupted');
    }
  );

  it('labels previously-started durable waiting work as resuming', () => {
    const activeMap = buildActiveSessionStateMap(
      [],
      [
        {
          id: 'run-2',
          taskId: 'task-2',
          sessionId: 'session-1',
          triggerKind: 'manual',
          triggerKey: 'manual:2',
          priority: 'p1',
          state: 'waiting',
          payload: null,
          ownerId: null,
          leaseExpiresAt: null,
          providerPid: null,
          resourceKey: null,
          waitReason: null,
          waitCondition: null,
          availableAt: Date.now(),
          enqueuedAt: Date.now(),
          startedAt: Date.now() - 1_000,
          finishedAt: null,
          attempt: 2,
          updatedAt: Date.now(),
        },
      ]
    );
    expect(activeMap.get('session-1')?.executionStatus).toBe('resuming');
  });
});
