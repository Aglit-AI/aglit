/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';

import { useMessageStreamEvents } from './useMessageStreamEvents';

jest.mock('./chatDialogStateHistory', () => ({
  buildMessageSignature: (message: { content: string }) => message.content,
  ensureDate: (value: string | number) => new Date(value),
  insertSessionEventByTimestamp: (events: unknown[], event: unknown) => [...events, event],
}));
jest.mock('./chatDialogStateText', () => ({
  stripSystemPromptPrefix: (text: string) => text,
}));

describe('filler handoff', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const setup = () => {
    let visibleText = 'One moment.';
    const frames: string[] = [];
    const clearSlowTextFillers = jest.fn((options?: { clearText?: boolean }) => {
      if (options?.clearText !== false) visibleText = '';
    });
    const params = {
      hiddenUntilUserMessageRef: { current: {} },
      sessionEventsRef: { current: {} },
      clearSlowTextFillers,
      streamingBufferRef: { current: '' },
      syntheticFillerTextRef: { current: 'One moment.' },
      streamingThrottleRef: { current: null },
      isSyntheticFillerOutput: (text: string) => text === 'One moment.',
      setStreamingOutput: jest.fn((text: string) => {
        visibleText = text;
      }),
      updateStreamingOutput: jest.fn(),
      updateToolExecutionRecord: jest.fn(),
      rebuildConversationFromEvents: jest.fn(),
    };
    const hook = renderHook(() => useMessageStreamEvents(params));
    const frame = () => {
      frames.push(visibleText);
      return visibleText;
    };
    return { ...hook, params, frame, frames };
  };

  it('keeps filler through buffering and replaces it on the first rendered text', () => {
    const { result, params, frame, frames, unmount } = setup();
    act(() =>
      result.current.handleMessageStreamEvent({ type: 'text_delta', delta: 'Thinking' }, 'chat')
    );
    expect(frame()).toBe('One moment.');
    act(() => jest.advanceTimersByTime(79));
    expect(frame()).toBe('One moment.');
    act(() => jest.advanceTimersByTime(1));
    expect(frame()).toBe('Thinking');
    expect(frames).not.toContain('');
    expect(params.streamingThrottleRef.current).toBeNull();
    unmount();
  });

  it('does not clear filler for whitespace or empty assistant messages', () => {
    const { result, frame, unmount } = setup();
    act(() => result.current.handleMessageStreamEvent({ type: 'text_delta', delta: ' ' }, 'chat'));
    act(() => jest.advanceTimersByTime(80));
    expect(frame()).toBe('One moment.');
    act(() =>
      result.current.handleMessageStreamEvent(
        {
          type: 'message_added',
          message: { role: 'assistant', content: '' },
        },
        'chat'
      )
    );
    expect(frame()).toBe('One moment.');
    unmount();
  });
});
