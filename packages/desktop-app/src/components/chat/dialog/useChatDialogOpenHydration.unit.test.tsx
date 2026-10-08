jest.mock('../../../stores/webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ chats: [] }) },
}));
jest.mock('../../../api/runtime-api', () => ({ getRuntimeAPI: jest.fn() }));
jest.mock('../../../config/remote-runtime', () => ({ getRemoteRuntime: jest.fn() }));
jest.mock('../../../generated/tool-client', () => ({ p1_chatTools: {} }), { virtual: true });
jest.mock('../../../api/desktop-api', () => ({ typedApi: {} }));
jest.mock('../../../hooks/internal/sessionEventsManager', () => ({ sessionEventsManager: {} }));
jest.mock('./chatDialogStateHelpers', () => ({
  sanitizeConversationUserMessages: (conversation: unknown) => conversation,
  dedupeSessionToolExecutions: (conversation: unknown) => conversation,
}));
jest.mock('../../../stores/sessionStreamingStore', () => ({ useSessionStreamingStore: {} }));

import type { SessionConversation } from '@aglit-ai/types';
import { renderHook } from '@testing-library/react';

import { useChatDialogOpenHydration } from './useChatDialogOpenHydration';
import type { UseChatDialogOpenHydrationParams } from './useChatDialogOpenHydration';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useSessionLifecycle } from './useSessionLifecycle';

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
  const makeParams = (): UseChatDialogOpenHydrationParams => ({
    isOpen: true,
    forkHydratedRef: { current: false },
    setForkedFromSessionId: jest.fn(),
    forkSessionId: null,
    previousIsOpenRef: { current: true },
    sessionIdRef: { current: 'session-1' },
    sessionId: 'session-1',
    initialSession: null,
    storeSessionKey: 'session-1',
    recentToolHydratedSessionsRef: { current: new Set() },
    sessionApiConfig: null,
    isConversationHistoryFullyHydrated: () => true,
    logRecentChatDebug: jest.fn(),
    hydratedSessionsRef: { current: new Set() },
    hydrateSession: jest.fn(),
    sharedConversationAdoptionSignatureRef: { current: {} },
    hydrationRequestSignatureRef: { current: {} },
    streamHydrationOpenRef: { current: true },
    resolvedAgent: { id: 'agent-1', name: 'Agent' },
    agentId: 'agent-1',
    deviceId: 'device-1',
    hydrateSessionLiveStreams: jest.fn(),
    normalizeSessionId: value => value ?? null,
    initializeSessionFromConversation: jest.fn(),
    setHistoryPaginationBySession: jest.fn(),
    deriveHistoryPaginationState: (_conversation, current) => current ?? ({} as never),
    defaultHistoryPaginationState: () => ({}) as never,
    setSessionId: jest.fn(),
    currentSession: null,
    getConversationHistoryHydrationSignature: () => '1:1:0:0:0:0',
  });

  beforeEach(() => {
    useSessionConversationStore.setState({ conversations: {}, hydratedAtBySessionId: {} });
  });

  it('rejects a mismatched initializer without throwing or changing history', () => {
    const sessionContextRef = { current: {} };
    const setCurrentSession = jest.fn();
    const { result } = renderHook(() =>
      useSessionLifecycle({
        agentId: 'other-agent',
        deviceId: 'device-1',
        currentSession: null,
        sessionContextRef,
        setCurrentSession,
      })
    );
    const conversation = makeConversation();
    conversation.sessionContext.deviceId = 'device-1';
    expect(() => result.current.initializeSessionFromConversation(conversation)).not.toThrow();
    expect(sessionContextRef.current).toEqual({});
    expect(setCurrentSession).not.toHaveBeenCalled();
  });

  it.each(['agent', 'device'])(
    'ignores a stale %s snapshot and adopts it after scope resolves',
    owner => {
      const params = makeParams();
      const initialSession = makeConversation();
      initialSession.sessionContext.deviceId = 'device-1';
      const oldScope = owner === 'agent' ? { agentId: 'old-agent' } : { deviceId: 'old-device' };
      const { rerender } = renderHook(
        ({ scope }) => useChatDialogOpenHydration({ ...params, ...scope, initialSession }),
        { initialProps: { scope: oldScope } }
      );

      expect(params.initializeSessionFromConversation).not.toHaveBeenCalled();
      expect(params.setSessionId).not.toHaveBeenCalled();
      expect(params.setHistoryPaginationBySession).not.toHaveBeenCalled();

      rerender({ scope: owner === 'agent' ? { agentId: 'agent-1' } : { deviceId: 'device-1' } });
      expect(params.initializeSessionFromConversation).toHaveBeenCalledWith(initialSession, {
        fromServer: true,
      });
      expect(params.setSessionId).toHaveBeenCalledTimes(1);
    }
  );

  it('does not adopt an unscoped alias or skip hydration for another employee', () => {
    const params = makeParams();
    const wrongOwner = makeConversation();
    wrongOwner.agentId = 'other-agent';
    wrongOwner.sessionContext.deviceId = 'other-device';
    useSessionConversationStore.setState({ conversations: { 'session-1': wrongOwner } });
    renderHook(() => useChatDialogOpenHydration({ ...params, currentSession: wrongOwner }));
    expect(params.initializeSessionFromConversation).not.toHaveBeenCalled();
    expect(params.hydrateSession).toHaveBeenCalledWith('session-1');
    expect(params.hydratedSessionsRef.current.has('session-1')).toBe(false);
  });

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
