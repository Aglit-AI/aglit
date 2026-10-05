/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';

import { useChatInputActions } from './useChatInputActions';

jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: { getState: () => ({ isActive: () => true }) },
}));

describe('queued message scroll notification', () => {
  it.each(['handleQueueMessage', 'handleQueuePendingMessage'] as const)(
    'notifies immediately from %s while delivery is pending',
    async action => {
      let finish!: (value: boolean) => void;
      const delivery = new Promise<boolean>(resolve => {
        finish = resolve;
      });
      const onQueuedUserMessage = jest.fn();
      const queueMessageToSession = jest.fn(() => delivery);
      const { result, unmount } = renderHook(() =>
        useChatInputActions({
          agentId: 'agle',
          resolvedAgentName: 'Agle',
          message: 'follow up',
          setMessage: jest.fn(),
          sessionId: 'chat',
          sessionIdRef: { current: 'chat' },
          currentSessionId: 'chat',
          showError: jest.fn(),
          handleStream: jest.fn(),
          queueMessageToSession,
          onQueuedUserMessage,
        })
      );
      let pending!: Promise<void>;
      act(() => {
        pending = result.current[action]();
      });
      expect(onQueuedUserMessage).toHaveBeenCalledTimes(1);
      expect(queueMessageToSession).toHaveBeenCalledWith(
        'follow up',
        expect.objectContaining({ sessionId: 'chat' })
      );
      await act(async () => {
        finish(true);
        await pending;
      });
      expect(onQueuedUserMessage).toHaveBeenCalledTimes(1);
      unmount();
    }
  );

  it('does not notify for empty input or a missing chat', async () => {
    const onQueuedUserMessage = jest.fn();
    const queueMessageToSession = jest.fn();
    const { result, unmount } = renderHook(() =>
      useChatInputActions({
        agentId: 'agle',
        resolvedAgentName: 'Agle',
        message: '',
        setMessage: jest.fn(),
        sessionId: null,
        sessionIdRef: { current: null },
        currentSessionId: null,
        showError: jest.fn(),
        handleStream: jest.fn(),
        queueMessageToSession,
        onQueuedUserMessage,
      })
    );
    await act(async () => {
      await result.current.handleQueuePendingMessage('  ');
      await result.current.handleQueuePendingMessage('no chat');
    });
    expect(onQueuedUserMessage).not.toHaveBeenCalled();
    expect(queueMessageToSession).not.toHaveBeenCalled();
    unmount();
  });
});
