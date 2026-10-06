/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';

import { useChatInputActions } from './useChatInputActions';

jest.mock('../../../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: { getState: () => ({ isActive: () => true }) },
}));

describe('queued message scroll notification', () => {
  it.each(['', '  '])(
    'submits image-only input and preserves a newer draft (%j)',
    async message => {
      const attachments = [{ name: 'image.png', mimeType: 'image/png', size: 1, base64: 'AA==' }];
      let draft = message;
      const setMessage = jest.fn(update => {
        draft = typeof update === 'function' ? update(draft) : update;
      });
      let finish!: () => void;
      const handleStream = jest.fn(
        () =>
          new Promise<void>(resolve => {
            finish = resolve;
          })
      );
      const { result, unmount } = renderHook(() =>
        useChatInputActions({
          agentId: 'agle',
          resolvedAgentName: 'Agle',
          message,
          setMessage,
          sessionId: 'chat',
          sessionIdRef: { current: 'chat' },
          currentSessionId: 'chat',
          showError: jest.fn(),
          handleStream,
          queueMessageToSession: jest.fn(),
        })
      );
      let pending!: Promise<void>;
      act(() => {
        pending = result.current.handleSendMessage({ attachments });
      });
      expect(draft).toBe('');
      expect(handleStream).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining('Attached files.'),
          attachments,
        })
      );
      draft = 'next message';
      await act(async () => {
        finish();
        await pending;
      });
      expect(draft).toBe('next message');
      unmount();
    }
  );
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
