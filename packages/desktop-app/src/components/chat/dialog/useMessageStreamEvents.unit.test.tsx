import { renderHook } from '@testing-library/react';

import { useMessageStreamEvents } from './useMessageStreamEvents';

describe('identified message stream replay', () => {
  it('absorbs a replay but retains separate provider items with identical text', () => {
    const sessionId = 'agli-2558';
    const sessionEventsRef = { current: { [sessionId]: [] as any[] } };
    const rebuildConversationFromEvents = jest.fn();
    const { result } = renderHook(() =>
      useMessageStreamEvents({
        hiddenUntilUserMessageRef: { current: {} },
        sessionEventsRef,
        clearSlowTextFillers: jest.fn(),
        streamingBufferRef: { current: '' },
        isSyntheticFillerOutput: () => false,
        syntheticFillerTextRef: { current: null },
        setStreamingOutput: jest.fn(),
        streamingThrottleRef: { current: null },
        updateToolExecutionRecord: jest.fn(),
        updateStreamingOutput: jest.fn(),
        rebuildConversationFromEvents,
      })
    );
    const event = {
      type: 'message_added',
      message: {
        id: 'provider-item-one',
        role: 'assistant',
        content:
          'Both owners are active. I’m locating the host mount and tightening proof requirements.',
        timestamp: '2026-09-30T10:59:16.678Z',
        messageType: 'message',
      },
    };
    result.current.handleMessageStreamEvent(event, sessionId);
    result.current.handleMessageStreamEvent(JSON.parse(JSON.stringify(event)), sessionId);
    expect(sessionEventsRef.current[sessionId]).toHaveLength(1);
    result.current.handleMessageStreamEvent(
      {
        ...event,
        message: { ...event.message, id: 'provider-item-two' },
      },
      sessionId
    );
    expect(sessionEventsRef.current[sessionId]).toHaveLength(2);
    expect(rebuildConversationFromEvents).toHaveBeenCalledTimes(2);

    const user = {
      type: 'message_added',
      message: {
        role: 'user',
        content: 'Go ahead',
        clientMessageId: 'client-one',
        timestamp: '2026-09-30T11:00:00.000Z',
      },
    };
    result.current.handleMessageStreamEvent(user, sessionId);
    result.current.handleMessageStreamEvent(
      {
        ...user,
        message: { ...user.message, id: 'saved-user-one' },
      },
      sessionId
    );
    expect(
      sessionEventsRef.current[sessionId].filter(event => event.message.role === 'user')
    ).toHaveLength(1);
    result.current.handleMessageStreamEvent(
      {
        ...user,
        message: { ...user.message, id: 'saved-user-two', clientMessageId: 'client-two' },
      },
      sessionId
    );
    expect(
      sessionEventsRef.current[sessionId].filter(event => event.message.role === 'user')
    ).toHaveLength(2);
  });
});
