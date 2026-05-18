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
  it('represents wait_for_message active snapshots as active', () => {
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
  });

  it('uses persisted awaitingUserMessage context when no active snapshot is available', () => {
    const summary = serializeRecentConversationSummary(
      baseConversation({
        sessionContext: {
          awaitingUserMessage: true,
        },
      } as Partial<ConversationSummary>)
    );

    expect(summary.status).toBe('paused');
  });
});
