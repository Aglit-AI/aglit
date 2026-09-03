import { act, renderHook } from '@testing-library/react';

import {
  publishChatStreamEvent,
  useChatStreamEventBusStore,
  useChatStreamEventSubscription,
} from './chatStreamEventBusStore';

describe('chatStreamEventBusStore', () => {
  beforeEach(() => {
    useChatStreamEventBusStore.setState({
      lastEventId: 0,
      events: [],
    });
  });

  it('does not replay the current event when a handler publishes a nested terminal update', async () => {
    const received: string[] = [];

    renderHook(() =>
      useChatStreamEventSubscription(envelope => {
        received.push(`${envelope.id}:${envelope.normalizedEventType}`);
        if (envelope.normalizedEventType === 'session_stop') {
          publishChatStreamEvent(envelope.sessionId, { type: 'session_end' }, envelope.ownerId);
        }
      })
    );

    await act(async () => {
      publishChatStreamEvent('session-1', { type: 'session_stop' }, 'owner-1');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(received).toEqual(['1:session_stop', '2:session_end']);
  });

  it('queues nested dispatch across multiple subscribers without synchronous recursion', async () => {
    const firstReceived: string[] = [];
    const secondReceived: string[] = [];

    renderHook(() =>
      useChatStreamEventSubscription(envelope => {
        firstReceived.push(`${envelope.id}:${envelope.normalizedEventType}`);
        if (envelope.normalizedEventType === 'session_stop') {
          publishChatStreamEvent(envelope.sessionId, { type: 'session_end' }, envelope.ownerId);
        }
      })
    );
    renderHook(() =>
      useChatStreamEventSubscription(envelope => {
        secondReceived.push(`${envelope.id}:${envelope.normalizedEventType}`);
        if (envelope.normalizedEventType === 'session_stop') {
          publishChatStreamEvent(envelope.sessionId, { type: 'stopped' }, envelope.ownerId);
        }
      })
    );

    await act(async () => {
      publishChatStreamEvent('session-1', { type: 'session_stop' }, 'owner-1');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(firstReceived).toEqual(['1:session_stop', '2:session_end', '3:stopped']);
    expect(secondReceived).toEqual(['1:session_stop', '2:session_end', '3:stopped']);
  });
});
