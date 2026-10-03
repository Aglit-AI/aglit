import { act } from 'react';
import { createRoot } from 'react-dom/client';

import type { SessionConversation } from '@aglit-ai/types';

import { runtimeAPI } from '../../../api/runtime-api';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useChatInputQueue } from './useChatInputQueue';

const mockChats = [
  {
    sessionId: 'mike-chat',
    deviceId: 'mike-device',
    workspaceId: 'mike-workspace',
    agentId: 'aglit-mike-agent',
  },
];
jest.mock('../../../stores/webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ chats: mockChats }) },
}));
jest.mock('../../../api/runtime-api', () => ({
  runtimeAPI: {
    executeTool: jest.fn(),
    instance: { getChat: jest.fn() },
    hasScopedRemoteContext: () => true,
    isSharedRemoteContext: () => false,
    isTransientRemoteTunnelError: () => false,
  },
}));
jest.mock('../../../stores/agentStore', () => ({
  useAgentStore: { getState: () => ({ agents: [] }) },
}));
jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: { getState: () => ({ clearLocalStoppedSession: jest.fn() }) },
}));
jest.mock('../../../stores/voiceSessionStore', () => ({
  useVoiceSessionStore: {
    getState: () => ({ sessions: {}, triggerQueuedMessageFiller: jest.fn() }),
  },
}));

it.each([
  { messageCount: 1, acceptedError: false },
  { messageCount: 2, acceptedError: false },
  { messageCount: 1, acceptedError: true },
  { messageCount: 1, acceptedError: false, collidingOwner: true },
])(
  'accepts $messageCount follow-ups to restored Mike chat with Agle selected before acknowledgement',
  async ({ messageCount, acceptedError, collidingOwner = false }) => {
    mockChats.splice(1);
    const sessionId = 'mike-chat';
    const store = useSessionConversationStore.getState();
    useSessionConversationStore.setState({ conversations: {}, hydratedAtBySessionId: {} });
    useRemoteScopeStore.setState({
      enabled: true,
      deviceId: 'mike-device',
      workspaceId: 'mike-workspace',
    });
    store.updateConversation(sessionId, {
      id: sessionId,
      agentId: 'aglit-mike-agent',
      agentName: 'Mike',
      sessionContext: { deviceId: 'mike-device', workspaceId: 'mike-workspace' },
      messages: [],
      toolExecutions: [],
      startTime: new Date(),
      lastActivity: new Date(),
      title: 'Projects',
      sessionPath: '',
    } as SessionConversation);
    useRemoteScopeStore.setState({ deviceId: 'agle-device', workspaceId: 'agle-workspace' });
    const otherScope = {
      sessionId,
      deviceId: 'agle-device',
      workspaceId: 'agle-workspace',
      agentId: 'aglit-agle-agent',
    };
    if (collidingOwner) {
      mockChats.push(otherScope);
      store.updateConversation(sessionId, {
        ...store.getConversation(sessionId, mockChats[0])!,
        agentId: otherScope.agentId,
        sessionContext: { deviceId: otherScope.deviceId, workspaceId: otherScope.workspaceId },
        messages: [
          {
            id: 'other-turn',
            clientMessageId: 'other-turn',
            role: 'user',
            content: 'Other owner draft',
            status: 'queued',
            timestamp: new Date(),
          },
        ],
      } as SessionConversation);
    }
    jest.mocked(runtimeAPI.executeTool).mockReset();
    const acknowledgements: Array<(value: unknown) => void> = [];
    jest
      .mocked(runtimeAPI.executeTool)
      .mockImplementation(() => new Promise(resolve => acknowledgements.push(resolve)) as never);
    jest.mocked(runtimeAPI.instance.getChat).mockImplementation(
      async () =>
        ({
          [acceptedError ? 'chat' : 'conversation']: {
            ...store.getConversation(sessionId, mockChats[0]),
            messages: store
              .getConversation(sessionId, mockChats[0])
              ?.messages.map((message, index) => ({
                ...message,
                id: `server-turn-${index}`,
                status: 'sent',
              })),
          },
        }) as never
    );
    const showError = jest.fn();
    const setMessage = jest.fn();
    const queueSubmittingRef = { current: {} as Record<string, boolean> };
    const setQueueSubmitting = jest.fn();
    let queue!: ReturnType<typeof useChatInputQueue>;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const Harness = () => {
      queue = useChatInputQueue({
        conversationScope: mockChats[0],
        deviceId: 'mike-device',
        workspaceId: 'agle-workspace',
        resolvedAgent: { id: 'aglit-agle-agent', name: 'Agle' },
        currentSession: null,
        resolvedApiAgent: null,
        sessionId,
        sessionIdRef: { current: sessionId },
        showError,
        info: jest.fn(),
        markSessionActive: jest.fn(),
        updateAwaitingUserMessageState: jest.fn(),
        updateLocalSessionContext: jest.fn(),
        appendMessageToSessionEvents: jest.fn(),
        removeMessageFromSessionEvents: jest.fn(),
        pendingClientMessagesRef: { current: {} },
        queuedMessageStartRef: { current: {} },
        lastQueuedMessageRef: { current: {} },
        queueSubmittingRef,
        setCurrentSession: jest.fn(),
        setMessage,
        setQueueSubmitting,
      });
      return null;
    };
    try {
      await act(async () => root.render(<Harness />));
      const deliveries: Array<Promise<boolean>> = [];
      for (let index = 0; index < messageCount; index += 1) {
        await act(async () => {
          deliveries.push(
            queue.queueMessageToSession(`continue the project ${index}`, {
              clearInput: true,
              toolReason: 'Cross-employee follow-up regression',
            })
          );
        });
        // Accept another draft even while the previous response remains unresolved.
        expect(queueSubmittingRef.current[sessionId]).toBe(false);
        expect(setQueueSubmitting.mock.calls.at(-1)).toEqual([false]);
        expect(setMessage).toHaveBeenCalledTimes(index + 1);
        expect(runtimeAPI.executeTool).toHaveBeenCalledTimes(index + 1);
        expect(store.getConversation(sessionId, mockChats[0])?.messages).toHaveLength(index + 1);
      }
      // A composer rerender must not replay its own still-pending outbox entries.
      await act(async () => root.render(<Harness />));
      expect(runtimeAPI.executeTool).toHaveBeenCalledTimes(messageCount);
      const requests = jest.mocked(runtimeAPI.executeTool).mock.calls;
      expect(new Set(requests.map(([request]) => request.id)).size).toBe(messageCount);
      await act(async () => {
        acknowledgements.forEach(resolve =>
          resolve({
            result: acceptedError
              ? {
                  isError: true,
                  content: [{ text: 'Provider restart failed after queue acceptance' }],
                }
              : { isError: false },
          })
        );
        await expect(Promise.all(deliveries)).resolves.toEqual(Array(messageCount).fill(true));
      });
      expect(runtimeAPI.executeTool).toHaveBeenCalledWith(
        expect.objectContaining({
          params: expect.objectContaining({
            arguments: expect.objectContaining({
              session_id: sessionId,
              agent_id: 'aglit-mike-agent',
            }),
          }),
        }),
        'aglit-mike-agent',
        'mike-device',
        expect.anything()
      );
      if (acceptedError) {
        expect(runtimeAPI.instance.getChat).toHaveBeenCalledWith(
          sessionId,
          'aglit-mike-agent',
          expect.objectContaining({ includeToolExecutions: false }),
          'mike-workspace',
          'mike-device'
        );
      }
      expect(showError).not.toHaveBeenCalled();
      expect(setMessage.mock.calls).toEqual(Array.from({ length: messageCount }, () => ['']));
      expect(store.getConversation(sessionId, mockChats[0])?.messages).toHaveLength(messageCount);
      expect(store.getConversation(sessionId, mockChats[0])?.messages[0].status).toBe('sent');
      const delivered = store.getConversation(sessionId, mockChats[0])!;
      // Hydration echoes the persisted turn with a server ID. It must replace,
      // rather than duplicate, the optimistic row while the other employee is selected.
      store.updateConversation(sessionId, {
        ...delivered,
        messages: delivered.messages.map((message, index) => ({
          ...message,
          id: `persisted-${index}`,
        })),
      });
      expect(store.getConversation(sessionId, mockChats[0])?.messages).toHaveLength(messageCount);
      if (collidingOwner) {
        expect(store.getConversation(sessionId, otherScope)?.messages[0].status).toBe('queued');
        expect(store.getConversation(sessionId)).toBeNull();
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
      useRemoteScopeStore.setState({ enabled: false, deviceId: null });
      useSessionConversationStore.setState({ conversations: {}, hydratedAtBySessionId: {} });
      window.localStorage.clear();
    }
  }
);
