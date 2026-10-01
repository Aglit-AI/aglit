/** @jest-environment jsdom */
import { act, createElement } from 'react';
import { type Root, createRoot } from 'react-dom/client';

import { runtimeAPI } from '../../../api/runtime-api';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useChatInputStream } from './useChatInputStream';

jest.mock('../../../api/desktop-api', () => ({ typedApi: {} }));
jest.mock('../../../analytics', () => ({
  __esModule: true,
  default: { trackEvent: jest.fn() },
}));
jest.mock('../../../hooks/internal/sessionEventsManager', () => ({
  sessionEventsManager: {},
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
  it('accepts three spoken turns on the first attempt even without cached terminal state', async () => {
    const queue = jest.fn().mockResolvedValue(true);
    const showError = jest.fn();
    let handleStream!: ReturnType<typeof useChatInputStream>['handleStream'];
    const Harness = () => {
      ({ handleStream } = useChatInputStream({
        agentId: 'aglit-mike-agent',
        sessionId: '2558', sessionIdRef: { current: '2558' },
        currentSession: null, initialSession: null, deviceId: 'mike-device',
        endedSessionsMap: {}, isSendingRef: { current: true },
        shouldQueueTextInputForPendingApproval: () => false,
        showError,
      }, { app: false, desktop: false, browser: false, terminal: false }, queue));
      return null;
    };
    await act(async () => root.render(createElement(Harness)));
    await act(async () => {
      for (const message of ['first request', 'second request', 'third request']) {
        await handleStream({ message, voiceMode: true });
      }
    });
    expect(showError).not.toHaveBeenCalled();
    expect(queue.mock.calls.map(([text]) => text)).toEqual(['first request', 'second request', 'third request']);
    for (const [, options] of queue.mock.calls) {
      expect(options).toMatchObject({ sessionId: '2558', agentId: 'aglit-mike-agent' });
    }
  });

});
