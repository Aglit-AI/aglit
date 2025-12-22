import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import type { ReactElement } from 'react';

jest.mock('../MarkdownRenderer', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div>{content}</div>,
}));

jest.mock('../../utils/sessionAssetUtils', () => ({
  resolveSessionAssetSrc: (paths: string[]) => (paths.length > 0 ? paths[0] : null),
}));

jest.mock('./FormattedToolRequestAndResponse', () => ({
  FormattedToolRequestAndResponse: () => null,
  hasFormattedView: () => false,
}));

const setupRaf = () => {
  const originalRaf = global.requestAnimationFrame;
  const originalCancel = global.cancelAnimationFrame;

  global.requestAnimationFrame = (cb: FrameRequestCallback) =>
    setTimeout(() => cb(0), 0) as unknown as number;
  global.cancelAnimationFrame = (id: number) => clearTimeout(id as unknown as NodeJS.Timeout);

  return () => {
    global.requestAnimationFrame = originalRaf;
    global.cancelAnimationFrame = originalCancel;
  };
};

import { AssistantReasoningTimeline } from './AssistantReasoningTimeline';

const renderTimeline = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    root,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

const setScrollMetrics = (node: HTMLDivElement, scrollHeight: number, clientHeight: number) => {
  Object.defineProperty(node, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(node, 'clientHeight', { value: clientHeight, configurable: true });
};

describe('AssistantReasoningTimeline', () => {
  let restoreRaf: (() => void) | null = null;

  beforeEach(() => {
    jest.useFakeTimers();
    restoreRaf = setupRaf();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    restoreRaf?.();
  });

  it('auto-scrolls on initial load (reopen session)', async () => {
    // Reopening a session should land at the bottom once content renders.
    const scrollRef = jest.fn<(node: HTMLDivElement | null) => void>();
    const { cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={[
          {
            id: 'm1',
            role: 'assistant',
            content: 'Hello',
            timestamp: new Date('2024-01-01T00:00:00Z'),
          } as any,
        ]}
        formatTimestamp={date => date.toISOString()}
        scrollRef={scrollRef}
        liveStreams={[]}
      />
    );

    const container = scrollRef.mock.calls[0]?.[0] as HTMLDivElement;
    setScrollMetrics(container, 1000, 400);
    container.scrollTop = 0;

    await act(async () => {
      jest.runOnlyPendingTimers();
    });

    expect(container.scrollTop).toBe(600);

    await cleanup();
  });

  it('keeps autoscrolling while user stays at bottom during streaming', async () => {
    // Streaming updates should keep the view pinned when user is at bottom.
    const scrollRef = jest.fn<(node: HTMLDivElement | null) => void>();
    const { root, cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={[
          {
            id: 'm1',
            role: 'assistant',
            content: 'Step 1',
            timestamp: new Date('2024-01-01T00:00:00Z'),
          } as any,
        ]}
        formatTimestamp={date => date.toISOString()}
        scrollRef={scrollRef}
        liveStreams={[]}
      />
    );

    const container = scrollRef.mock.calls[0]?.[0] as HTMLDivElement;
    setScrollMetrics(container, 1000, 400);
    container.scrollTop = 600;
    container.dispatchEvent(new Event('scroll'));

    await act(async () => {
      root.render(
        <AssistantReasoningTimeline
          messages={[
            {
              id: 'm1',
              role: 'assistant',
              content: 'Step 1',
              timestamp: new Date('2024-01-01T00:00:00Z'),
            } as any,
            {
              id: 'm2',
              role: 'assistant',
              content: 'Step 2',
              timestamp: new Date('2024-01-01T00:00:05Z'),
            } as any,
          ]}
          formatTimestamp={date => date.toISOString()}
          scrollRef={scrollRef}
          liveStreams={[]}
        />
      );
    });

    setScrollMetrics(container, 1200, 400);

    await act(async () => {
      jest.runOnlyPendingTimers();
    });

    expect(container.scrollTop).toBe(800);

    await cleanup();
  });

  it('does not auto-scroll when user scrolls up', async () => {
    // If the user scrolls up, new messages should not force a jump.
    const scrollRef = jest.fn<(node: HTMLDivElement | null) => void>();
    const { root, cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={[
          {
            id: 'm1',
            role: 'assistant',
            content: 'Step 1',
            timestamp: new Date('2024-01-01T00:00:00Z'),
          } as any,
        ]}
        formatTimestamp={date => date.toISOString()}
        scrollRef={scrollRef}
        liveStreams={[]}
      />
    );

    const container = scrollRef.mock.calls[0]?.[0] as HTMLDivElement;
    setScrollMetrics(container, 1000, 400);
    container.scrollTop = 0;
    container.dispatchEvent(new Event('scroll'));

    await act(async () => {
      root.render(
        <AssistantReasoningTimeline
          messages={[
            {
              id: 'm1',
              role: 'assistant',
              content: 'Step 1',
              timestamp: new Date('2024-01-01T00:00:00Z'),
            } as any,
            {
              id: 'm2',
              role: 'assistant',
              content: 'Step 2',
              timestamp: new Date('2024-01-01T00:00:05Z'),
            } as any,
          ]}
          formatTimestamp={date => date.toISOString()}
          scrollRef={scrollRef}
          liveStreams={[]}
        />
      );
    });

    setScrollMetrics(container, 1200, 400);

    await act(async () => {
      jest.runOnlyPendingTimers();
    });

    expect(container.scrollTop).toBe(0);

    await cleanup();
  });
});