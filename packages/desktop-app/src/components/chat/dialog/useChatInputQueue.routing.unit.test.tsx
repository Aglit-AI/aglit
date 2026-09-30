import { act } from 'react';
import { createRoot } from 'react-dom/client';

import type { SessionConversation } from '@aglit-ai/types';

import { runtimeAPI } from '../../../api/runtime-api';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useChatInputQueue } from './useChatInputQueue';

const mockChats = [{ sessionId: 'mike-chat', deviceId: 'mike-device' }];
jest.mock('../../../stores/webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ chats: mockChats }) },
}));
jest.mock('../../../api/runtime-api', () => ({
  runtimeAPI: {
    executeTool: jest.fn(),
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

it('sends one follow-up to restored Mike chat after selecting Agle, with no local session copy', async () => {
  const sessionId = 'mike-chat';
  const store = useSessionConversationStore.getState();
  useSessionConversationStore.setState({ conversations: {}, hydratedAtBySessionId: {} });
  useRemoteScopeStore.setState({ enabled: true, deviceId: 'mike-device' });
  store.updateConversation(sessionId, {
    id: sessionId,
    agentId: 'aglit-mike-agent',
    agentName: 'Mike',
    sessionContext: { deviceId: 'mike-device' },
    messages: [],
    toolExecutions: [],
    startTime: new Date(),
    lastActivity: new Date(),
    title: 'Projects',
    sessionPath: '',
  } as SessionConversation);
  useRemoteScopeStore.setState({ deviceId: 'agle-device' });
  jest.mocked(runtimeAPI.executeTool).mockResolvedValue({ result: { isError: false } } as never);
  const showError = jest.fn();
  const setMessage = jest.fn();
  let queue!: ReturnType<typeof useChatInputQueue>;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const Harness = () => {
    queue = useChatInputQueue({
      deviceId: 'mike-device',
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
      queueSubmittingRef: { current: {} },
      setCurrentSession: jest.fn(),
      setMessage,
      setQueueSubmitting: jest.fn(),
    });
    return null;
  };
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => {
      await expect(
        queue.queueMessageToSession('continue the project', {
          clearInput: true,
          toolReason: 'Cross-employee follow-up regression',
        })
      ).resolves.toBe(true);
    });
    expect(runtimeAPI.executeTool).toHaveBeenCalledTimes(1);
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
    expect(showError).not.toHaveBeenCalled();
    expect(setMessage.mock.calls).toEqual([['']]);
    expect(store.getConversation(sessionId)?.messages).toHaveLength(1);
    expect(store.getConversation(sessionId)?.messages[0].status).toBe('sent');
    const delivered = store.getConversation(sessionId)!;
    // Hydration echoes the persisted turn with a server ID. It must replace,
    // rather than duplicate, the optimistic row while the other employee is selected.
    store.updateConversation(sessionId, {
      ...delivered,
      messages: [{ ...delivered.messages[0], id: 'persisted-message' }],
    });
    expect(store.getConversation(sessionId)?.messages).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useRemoteScopeStore.setState({ enabled: false, deviceId: null });
    useSessionConversationStore.setState({ conversations: {}, hydratedAtBySessionId: {} });
    window.localStorage.clear();
  }
});
