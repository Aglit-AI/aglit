/** @jest-environment jsdom */
import { act, createElement } from 'react';
import { type Root, createRoot } from 'react-dom/client';

import { runtimeAPI } from '../../../api/runtime-api';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useChatInputStream } from './useChatInputStream';
import { streamProviderInvocation } from '../../../hooks/useProviderInvocationStream';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';

jest.mock('../../../api/desktop-api', () => ({ typedApi: {} }));
jest.mock('../../../analytics', () => ({
  __esModule: true,
  default: { trackEvent: jest.fn() },
}));
jest.mock('../../../hooks/internal/sessionEventsManager', () => ({
  sessionEventsManager: {
    isSubscribed: () => true,
    subscribeToSession: jest.fn(() => Promise.resolve()),
  },
}));
jest.mock('../../../config/notificationPreferences', () => ({
  getUserNotificationPreferences: jest.fn(),
}));
jest.mock('../../../config/app-execution-context', () => ({ isElectronDesktopContext: () => false }));
jest.mock('../../../hooks/useProviderInvocationStream', () => ({
  streamProviderInvocation: jest.fn(),
  ProviderInvocationHttpError: class ProviderInvocationHttpError extends Error {},
}));
jest.mock('../../../api/runtime-api', () => ({
  runtimeAPI: {
    hasScopedRemoteContext: jest.fn(() => true),
    isSharedRemoteContext: jest.fn(() => false),
  },
}));

jest.mock('../../../stores/sessionConversationStore', () => ({
  useSessionConversationStore: { getState: jest.fn() },
}));
jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: { getState: jest.fn() },
}));
jest.mock('../../../utils/debugFlags', () => ({
  ENABLE_SESSION_DEBUG_LOGS: false,
  sessionDebugLog: jest.fn(),
}));

describe('streamed follow-up with no owner binding', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    jest.mocked(useSessionConversationStore.getState).mockReturnValue({
      getConversation: () => null,
    } as never);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    jest.clearAllMocks();
  });

  it('rejects before dispatch and does not clear the draft', async () => {
    const showError = jest.fn();
    const setMessage = jest.fn();
    const onDeliveryFailure = jest.fn();
    let handleStream: ReturnType<typeof useChatInputStream>['handleStream'];
    const Harness = () => {
      ({ handleStream } = useChatInputStream(
        {
          sessionId: 'session-a',
          sessionIdRef: { current: 'session-a' },
          currentSession: null,
          deviceId: null,
          showError,
          setMessage,
        },
        { app: false, desktop: false, browser: false, terminal: false },
        jest.fn()
      ));
      return null;
    };

    await act(async () => root.render(createElement(Harness)));
    await act(async () => handleStream({ message: 'draft stays', onDeliveryFailure }));

    expect(runtimeAPI.hasScopedRemoteContext).toHaveBeenCalled();
    expect(showError).toHaveBeenCalledWith(
      'Unable to send message because the session device could not be resolved.'
    );
    expect(onDeliveryFailure).toHaveBeenCalledTimes(1);
    expect(setMessage).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    'accepts three turns without cached terminal state (voice=%s)',
    async voiceMode => {
      const queue = jest.fn().mockResolvedValue(true);
      const showError = jest.fn();
      let handleStream!: ReturnType<typeof useChatInputStream>['handleStream'];
      const Harness = () => {
        ({ handleStream } = useChatInputStream(
          {
            agentId: 'aglit-mike-agent',
            sessionId: '2558',
            sessionIdRef: { current: '2558' },
            currentSession: null,
            initialSession: null,
            deviceId: 'mike-device',
            endedSessionsMap: {},
            isSendingRef: { current: true },
            shouldQueueTextInputForPendingApproval: () => false,
            showError,
          },
          { app: false, desktop: false, browser: false, terminal: false },
          queue
        ));
        return null;
      };
      await act(async () => root.render(createElement(Harness)));
      await act(async () => {
        for (const message of ['first request', 'second request', 'third request']) {
          await handleStream({ message, voiceMode });
        }
      });
      expect(showError).not.toHaveBeenCalled();
      expect(queue.mock.calls.map(([text]) => text)).toEqual([
        'first request',
        'second request',
        'third request',
      ]);
      for (const [, options] of queue.mock.calls) {
        expect(options).toMatchObject({
          sessionId: '2558',
          agentId: 'aglit-mike-agent',
        });
      }
    }
  );

  it('dispatches image-only follow-up to its owner despite active and approval UI gates', async () => {
    jest.useFakeTimers();
    const conversation = {
      id: 'miki-chat',
      agentId: 'aglit-miki-agent',
      messages: [],
      sessionContext: { deviceId: 'miki-device', workspaceId: 'workspace' },
    };
    jest.mocked(useSessionConversationStore.getState).mockReturnValue({
      getConversation: () => conversation,
    } as never);
    jest.mocked(useSessionStreamingStore.getState).mockReturnValue({ activeSessions: {} } as never);
    jest.mocked(streamProviderInvocation).mockImplementation(async options => {
      options.onEvent?.({ type: 'message', text: 'image received' } as never);
    });
    const showError = jest.fn();
    const queue = jest.fn();
    const onDeliveryFailure = jest.fn();
    const noop = jest.fn();
    const runtime = {
      agentId: 'aglit-miki-agent',
      resolvedAgent: { id: 'aglit-miki-agent' },
      sessionId: 'miki-chat',
      sessionIdRef: { current: 'miki-chat' },
      currentSession: conversation,
      deviceId: 'miki-device',
      workspaceId: 'workspace',
      conversationScope: {
        deviceId: 'miki-device',
        workspaceId: 'workspace',
        agentId: 'aglit-miki-agent',
      },
      endedSessionsMap: {},
      isSendingRef: { current: true },
      storeActiveSession: {
        status: 'active',
        isStreaming: true,
        hasPendingApproval: true,
      },
      pendingToolApproval: { id: 'approval', status: 'pending' },
      shouldQueueTextInputForPendingApproval: () => true,
      sessionEndedRef: { current: false },
      awaitingUserMessageRef: { current: {} },
      hiddenUntilUserMessageRef: { current: {} },
      streamingBufferRef: { current: '' },
      sessionContextRef: { current: {} },
      activeStreamControllerRef: { current: null },
      pendingClientMessagesRef: { current: {} },
      activeStreamIdRef: { current: null },
      liveProcessedEventBufferRef: { current: {} },
      retryBackoffSessionsRef: { current: new Set() },
      normalizeSessionId: (id: string) => id,
      normalizeProviderInput: () => 'codex',
      hydrateSession: jest.fn().mockResolvedValue(undefined),
      showError,
      markSessionActive: noop,
      clearLocalStoppedSession: noop,
      promoteSketchAttachmentStreams: noop,
      activateStopLatch: noop,
      clearStopLatch: noop,
      setLoading: noop,
      setSlowTextFillerPending: noop,
      setSlowTextFillerText: noop,
      setErrorBanner: noop,
      setLocallyAborted: noop,
      initializeSessionFromConversation: noop,
      updateStreamingOutput: noop,
      processStreamEvent: noop,
      serializeEvent: () => '',
    };
    let handleStream!: ReturnType<typeof useChatInputStream>['handleStream'];
    const Harness = () => {
      ({ handleStream } = useChatInputStream(
        runtime,
        { app: false, desktop: false, browser: false, terminal: false },
        queue
      ));
      return null;
    };
    await act(async () => root.render(createElement(Harness)));
    const attachments = [{ name: 'proof.png', mimeType: 'image/png', size: 1, base64: 'AA==' }];
    await act(async () =>
      handleStream({
        message: '',
        attachments,
        clientMessageId: 'image-turn',
        onDeliveryFailure,
      })
    );
    expect(streamProviderInvocation).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'aglit-miki-agent',
        deviceId: 'miki-device',
        body: expect.objectContaining({
          query: 'Attached files.',
          sessionId: 'miki-chat',
          attachments,
          queuedMessageId: 'image-turn',
        }),
      })
    );
    expect(queue).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
    expect(onDeliveryFailure).not.toHaveBeenCalled();
    act(() => jest.runOnlyPendingTimers());
    jest.useRealTimers();
  });

});
