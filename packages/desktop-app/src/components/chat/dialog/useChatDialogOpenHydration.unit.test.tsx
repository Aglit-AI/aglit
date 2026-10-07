jest.mock('../../../stores/webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ chats: [] }) },
}));

import type { SessionConversation } from '@aglit-ai/types';
import { renderHook } from '@testing-library/react';

import { useChatDialogOpenHydration } from './useChatDialogOpenHydration';

const makeConversation = (content = 'Finished working'): SessionConversation => ({
  id: 'session-1',
  agentId: 'agent-1',
  agentName: 'Agent',
  sessionPath: '/sessions/session-1',
  startTime: new Date('2026-09-01T18:00:00.000Z'),
  lastActivity: new Date('2026-09-01T18:01:00.000Z'),
  title: 'Remote stream task',
  messages: [
    {
      id: 'message-1',
      role: 'assistant',
      content,
      timestamp: new Date('2026-09-01T18:01:00.000Z'),
    },
  ],
  toolExecutions: [],
  sessionContext: {
    loadedMessageCount: 1,
    totalMessages: 1,
    hasOlderMessages: false,
    loadedToolExecutionCount: 0,
    totalToolCalls: 0,
    hasOlderToolExecutions: false,
  },
});

describe('useChatDialogOpenHydration', () => {
  it('does not re-adopt a semantically unchanged initial session', () => {
    const initializeSessionFromConversation = jest.fn();
    const setHistoryPaginationBySession = jest.fn();
    const setSessionId = jest.fn();
    const hydratedSessionsRef = { current: new Set(['session-1']) };

    const { rerender } = renderHook(
      ({ initialSession }: { initialSession: SessionConversation }) =>
        useChatDialogOpenHydration({
          isOpen: true,
          forkHydratedRef: { current: false },
          setForkedFromSessionId: jest.fn(),
          forkSessionId: null,
          previousIsOpenRef: { current: true },
          sessionIdRef: { current: 'session-1' },
          sessionId: 'session-1',
          initialSession,
          storeSessionKey: 'session-1',
          recentToolHydratedSessionsRef: { current: new Set() },
          sessionApiConfig: null,
          isConversationHistoryFullyHydrated: () => true,
          logRecentChatDebug: jest.fn(),
          hydratedSessionsRef,
          hydrateSession: jest.fn(),
          sharedConversationAdoptionSignatureRef: { current: {} },
          hydrationRequestSignatureRef: { current: {} },
          streamHydrationOpenRef: { current: true },
          resolvedAgent: { id: 'agent-1', name: 'Agent' },
          agentId: 'agent-1',
          hydrateSessionLiveStreams: jest.fn(),
          normalizeSessionId: value => value ?? null,
          initializeSessionFromConversation,
          setHistoryPaginationBySession,
          deriveHistoryPaginationState: (_conversation, current) => current ?? ({} as never),
          defaultHistoryPaginationState: () => ({}) as never,
          setSessionId,
          currentSession: initialSession,
          getConversationHistoryHydrationSignature: () => '1:1:0:0:0:0',
        }),
      { initialProps: { initialSession: makeConversation() } }
    );

    rerender({ initialSession: makeConversation() });

    expect(initializeSessionFromConversation).toHaveBeenCalledTimes(1);
    expect(setHistoryPaginationBySession).toHaveBeenCalledTimes(1);

    rerender({ initialSession: makeConversation('Updated result') });

    expect(initializeSessionFromConversation).toHaveBeenCalledTimes(2);
    expect(setHistoryPaginationBySession).toHaveBeenCalledTimes(2);

    // A reload can refresh lifecycle state while returning the same transcript.
    const awaitingReply = makeConversation('Updated result');
    awaitingReply.sessionContext.awaitingUserMessage = true;
    rerender({ initialSession: awaitingReply });

    expect(initializeSessionFromConversation).toHaveBeenCalledTimes(3);
    expect(initializeSessionFromConversation).toHaveBeenLastCalledWith(awaitingReply, {
      fromServer: true,
    });
    rerender({ initialSession: { ...awaitingReply } });
    expect(initializeSessionFromConversation).toHaveBeenCalledTimes(3);
  });
});
