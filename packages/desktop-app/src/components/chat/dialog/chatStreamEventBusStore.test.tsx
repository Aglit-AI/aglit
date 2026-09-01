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

  it('does not replay the current event when a handler publishes a nested terminal update', () => {
    const received: string[] = [];

    renderHook(() =>
      useChatStreamEventSubscription(envelope => {
        received.push(`${envelope.id}:${envelope.normalizedEventType}`);
        if (envelope.normalizedEventType === 'session_stop') {
          publishChatStreamEvent(envelope.sessionId, { type: 'session_end' }, envelope.ownerId);
        }
      })
    );

    act(() => {
      publishChatStreamEvent('session-1', { type: 'session_stop' }, 'owner-1');
    });

    expect(received).toEqual(['1:session_stop', '2:session_end']);
  });
});
