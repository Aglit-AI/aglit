import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { AssistantReasoningTimeline } from './AssistantReasoningTimeline';

jest.mock('../MarkdownRenderer', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div>{content}</div>,
}));

jest.mock(
  '@/components/shared/SecureMedia',
  () => ({
    resolveSessionAssetSrc: (paths: string[]) =>
      paths.length > 0 ? `authenticated:${paths[0]}` : null,
  }),
  { virtual: true }
);

jest.mock('./AssistantReasoningToolRow', () => ({
  AssistantReasoningToolRow: ({
    row,
  }: {
    row: {
      text: string;
      frameSrc: string | null;
      tool: { id?: string; result?: { content?: string } };
    };
  }) => (
    <div
      data-tool-id={row.tool.id ?? ''}
      data-frame-src={row.frameSrc ?? ''}
      data-result-content={row.tool.result?.content ?? ''}
    >
      {row.text}
    </div>
  ),
}));

jest.mock('../../utils/debugFlags', () => ({
  ENABLE_TOOL_APPROVAL_DEBUG_LOGS: false,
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

const flushReactUpdate = async (callback: () => void | Promise<void>) => {
  let result: void | Promise<void> = undefined;
  flushSync(() => {
    result = callback();
  });
  await result;
  await Promise.resolve();
};

const renderTimeline = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await flushReactUpdate(async () => {
    root.render(element);
  });

  return {
    host,
    root,
    cleanup: async () => {
      await flushReactUpdate(async () => {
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
      />
    );

    const container = scrollRef.mock.calls[0]?.[0] as HTMLDivElement;
    setScrollMetrics(container, 1000, 400);
    container.scrollTop = 0;

    await flushReactUpdate(async () => {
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
      />
    );

    const container = scrollRef.mock.calls[0]?.[0] as HTMLDivElement;
    setScrollMetrics(container, 1000, 400);
    container.scrollTop = 600;
    container.dispatchEvent(new Event('scroll'));

    await flushReactUpdate(async () => {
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
        />
      );
    });

    setScrollMetrics(container, 1200, 400);

    await flushReactUpdate(async () => {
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
      />
    );

    const container = scrollRef.mock.calls[0]?.[0] as HTMLDivElement;
    setScrollMetrics(container, 1000, 400);
    await flushReactUpdate(() => {
      jest.runOnlyPendingTimers();
    });
    container.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
    container.scrollTop = 0;
    container.dispatchEvent(new Event('scroll'));

    await flushReactUpdate(async () => {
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
        />
      );
    });

    setScrollMetrics(container, 1200, 400);

    await flushReactUpdate(async () => {
      jest.runOnlyPendingTimers();
    });

    expect(container.scrollTop).toBe(0);

    await cleanup();
  });

  it.each(['wheel', 'touchmove', 'pointerdown', 'keydown'])(
    'cancels a queued preview-resize tail jump on %s before the scroll event',
    async eventType => {
      const originalObserver = global.ResizeObserver;
      let resize: (() => void) | undefined;
      global.ResizeObserver = class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
      const scrollRef = jest.fn<(node: HTMLDivElement | null) => void>();
      const { cleanup } = await renderTimeline(
        <AssistantReasoningTimeline
          messages={[
            { id: 'm1', role: 'assistant', content: 'Step', timestamp: new Date() } as any,
          ]}
          formatTimestamp={date => date.toISOString()}
          scrollRef={scrollRef}
        />
      );
      try {
        const container = scrollRef.mock.calls[0]?.[0] as HTMLDivElement;
        setScrollMetrics(container, 1000, 400);
        await flushReactUpdate(() => {
          jest.runOnlyPendingTimers();
        });
        expect(container.scrollTop).toBe(600);
        setScrollMetrics(container, 1100, 400);
        resize?.();
        container.dispatchEvent(
          eventType === 'wheel'
            ? new WheelEvent('wheel', { deltaY: -40 })
            : eventType === 'keydown'
              ? new KeyboardEvent('keydown', { key: 'PageUp' })
              : new Event(eventType)
        );
        await flushReactUpdate(() => {
          jest.runOnlyPendingTimers();
        });
        expect(container.scrollTop).toBe(600);
      } finally {
        await cleanup();
        global.ResizeObserver = originalObserver;
      }
    }
  );

  it('preserves small upward scrolls through preview resize and resumes at the bottom', async () => {
    const originalObserver = global.ResizeObserver;
    let resize: (() => void) | undefined;
    global.ResizeObserver = class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    const scrollRef = jest.fn<(node: HTMLDivElement | null) => void>();
    const { cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={[{ id: 'm1', role: 'assistant', content: 'Step', timestamp: new Date() } as any]}
        formatTimestamp={date => date.toISOString()}
        scrollRef={scrollRef}
      />
    );
    try {
      const container = scrollRef.mock.calls[0]?.[0] as HTMLDivElement;
      setScrollMetrics(container, 1000, 400);
      await flushReactUpdate(() => {
        jest.runOnlyPendingTimers();
      });
      container.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
      container.scrollTop = 560;
      container.dispatchEvent(new Event('scroll'));
      setScrollMetrics(container, 1100, 400);
      resize?.();
      await flushReactUpdate(() => {
        jest.runOnlyPendingTimers();
      });
      expect(container.scrollTop).toBe(560);
      container.scrollTop = 700;
      container.dispatchEvent(new Event('scroll'));
      setScrollMetrics(container, 1200, 400);
      resize?.();
      await flushReactUpdate(() => {
        jest.runOnlyPendingTimers();
      });
      expect(container.scrollTop).toBe(800);
    } finally {
      await cleanup();
      global.ResizeObserver = originalObserver;
    }
  });

  it.each(['click', 'typing', 'horizontal wheel', 'downward wheel', 'tap', 'resize scroll'])(
    'keeps following during %s without upward scrolling',
    async interaction => {
      const originalObserver = global.ResizeObserver;
      let resize: (() => void) | undefined;
      global.ResizeObserver = class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
      const scrollRef = jest.fn<(node: HTMLDivElement | null) => void>();
      const { cleanup } = await renderTimeline(
        <AssistantReasoningTimeline
          messages={[
            { id: 'm1', role: 'assistant', content: 'Step', timestamp: new Date() } as any,
          ]}
          formatTimestamp={date => date.toISOString()}
          scrollRef={scrollRef}
        />
      );
      try {
        const container = scrollRef.mock.calls[0]?.[0] as HTMLDivElement;
        setScrollMetrics(container, 1000, 400);
        await flushReactUpdate(() => {
          jest.runOnlyPendingTimers();
        });
        if (interaction === 'click') {
          container.firstElementChild?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        } else if (interaction === 'typing') {
          container.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
        } else if (interaction === 'horizontal wheel') {
          container.dispatchEvent(new WheelEvent('wheel', { deltaX: 40 }));
        } else if (interaction === 'downward wheel') {
          container.dispatchEvent(new WheelEvent('wheel', { deltaY: 40 }));
        } else if (interaction === 'tap') {
          container.dispatchEvent(new Event('touchstart'));
        }
        setScrollMetrics(container, 1100, 400);
        if (interaction === 'resize scroll') {
          container.dispatchEvent(new Event('scroll'));
        }
        resize?.();
        await flushReactUpdate(() => {
          jest.runOnlyPendingTimers();
        });
        expect(container.scrollTop).toBe(700);
      } finally {
        await cleanup();
        global.ResizeObserver = originalObserver;
      }
    }
  );

  it('refreshes historical previews when only an embedded tool result changes', async () => {
    const timestamp = new Date('2024-01-01T00:00:00Z');
    const tool = {
      id: 'historical-file',
      toolName: 'p1_file',
      timestamp,
      arguments: { action: 'view' },
    };
    const messages = [
      { id: 'm1', role: 'assistant', content: 'Reading file', timestamp, tools: [tool] },
    ];
    const fallbackToolExecutions: any[] = [];
    const formatTimestamp = (date: Date) => date.toISOString();
    const { host, root, cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={messages as any}
        fallbackToolExecutions={fallbackToolExecutions}
        formatTimestamp={formatTimestamp}
      />
    );
    expect(
      host.querySelector('[data-tool-id="historical-file"]')?.getAttribute('data-result-content')
    ).toBe('');
    await flushReactUpdate(() => {
      root.render(
        <AssistantReasoningTimeline
          messages={
            [
              {
                ...messages[0],
                tools: [{ ...tool, result: { content: 'Restored file content' } }],
              },
            ] as any
          }
          fallbackToolExecutions={fallbackToolExecutions}
          formatTimestamp={formatTimestamp}
        />
      );
    });
    expect(
      host.querySelector('[data-tool-id="historical-file"]')?.getAttribute('data-result-content')
    ).toBe('Restored file content');
    await cleanup();
  });

  it('merges fallback tool executions with partial historical message tools', async () => {
    const { host, cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={[
          {
            id: 'a1',
            role: 'assistant',
            content: 'Executing',
            timestamp: new Date('2024-01-01T00:00:00.000Z'),
            tools: [
              {
                id: 'tool-explicit',
                toolName: 'p1_browser',
                toolId: 'p1_browser',
                timestamp: new Date('2024-01-01T00:00:03.000Z'),
                arguments: {
                  action: 'open',
                  url: 'https://example.com',
                  x_aglit_ai_tool_reason: 'explicit historical tool',
                },
              },
            ],
          } as any,
        ]}
        fallbackToolExecutions={[
          {
            id: 'tool-fallback',
            toolName: 'p1_file',
            toolId: 'p1_file',
            timestamp: new Date('2024-01-01T00:00:04.000Z'),
            arguments: {
              action: 'view',
              file_path: '/tmp/demo.txt',
              x_aglit_ai_tool_reason: 'fallback historical tool',
            },
          } as any,
        ]}
        formatTimestamp={date => date.toISOString()}
      />
    );

    expect(host.textContent).toContain('explicit historical tool');
    expect(host.textContent).toContain('fallback historical tool');

    await cleanup();
  });

  it('excludes system output actions that already have dedicated cards', async () => {
    const { host, cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={[
          {
            id: 'a1',
            role: 'assistant',
            content: 'Reasoning remains visible',
            timestamp: new Date('2024-01-01T00:00:00.000Z'),
            tools: [
              {
                id: 'reply',
                toolName: 'p1_system',
                arguments: { action: 'respond_to_user', finalMessage: 'Final reply' },
              },
              {
                id: 'speech',
                toolName: 'p1_system_speak',
                arguments: { text: 'Spoken reply' },
              },
              {
                id: 'clarification',
                toolName: 'p1_system',
                arguments: { action: 'request_clarification' },
              },
              {
                id: 'kept',
                toolName: 'p1_file',
                arguments: { action: 'view' },
              },
            ],
          } as any,
        ]}
        formatTimestamp={date => date.toISOString()}
      />
    );

    expect(host.textContent).toContain('Reasoning remains visible');
    expect(host.querySelector('[data-tool-id="kept"]')).not.toBeNull();
    expect(host.querySelector('[data-tool-id="reply"]')).toBeNull();
    expect(host.querySelector('[data-tool-id="speech"]')).toBeNull();
    expect(host.querySelector('[data-tool-id="clarification"]')).toBeNull();

    await cleanup();
  });

  it('assigns fallback tool executions to assistant messages when message.tools are missing', async () => {
    const { host, cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={[
          {
            id: 'a1',
            role: 'assistant',
            content: 'Planning',
            timestamp: new Date('2024-01-01T00:00:00.000Z'),
          } as any,
          {
            id: 'a2',
            role: 'assistant',
            content: 'Executing',
            timestamp: new Date('2024-01-01T00:00:10.000Z'),
          } as any,
        ]}
        fallbackToolExecutions={[
          {
            id: 'tool-1',
            toolName: 'p1_file',
            toolId: 'p1_file',
            timestamp: new Date('2024-01-01T00:00:05.000Z'),
            arguments: {
              action: 'view',
              file_path: '/tmp/demo.txt',
              x_aglit_ai_tool_reason: 'fallback assignment check',
            },
          } as any,
        ]}
        formatTimestamp={date => date.toISOString()}
      />
    );

    expect(host.textContent).toContain('fallback assignment check');

    await cleanup();
  });

  it('renders fallback tool reasons even when no assistant messages were captured', async () => {
    const { host, cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={[]}
        fallbackToolExecutions={[
          {
            id: 'tool-orphan',
            toolName: 'p1_file',
            toolId: 'p1_file',
            timestamp: new Date('2024-01-01T00:00:04.000Z'),
            arguments: {
              action: 'view',
              file_path: '/tmp/demo.txt',
              x_aglit_ai_tool_reason: 'Reading the selected file',
            },
          } as any,
        ]}
        formatTimestamp={date => date.toISOString()}
      />
    );

    expect(host.textContent).toContain('Reading the selected file');
    expect(host.textContent).not.toContain('No reasoning steps were captured');

    await cleanup();
  });

  it('restores authenticated persisted frames for explicit and fallback browser rows', async () => {
    const explicitFrame = '/session-assets/agent/session/browsers/shared/explicit.png';
    const fallbackFrame = '/session-assets/agent/session/browsers/shared/fallback.png';
    const persisted = JSON.parse(
      JSON.stringify({
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            content: 'Restored session',
            timestamp: '2024-01-01T00:00:00.000Z',
            tools: [
              {
                id: 'tool-explicit-frame',
                toolName: 'p1_browser',
                toolId: 'p1_browser',
                timestamp: '2024-01-01T00:00:03.000Z',
                arguments: {
                  action: 'view',
                  streamId: 'shared-browser-stream',
                  x_aglit_ai_tool_reason: 'explicit persisted frame',
                },
                fullToolData: {
                  response: {
                    _meta: {
                      imageAssetUri: explicitFrame,
                      streamId: 'shared-browser-stream',
                    },
                  },
                },
              },
            ],
          },
        ],
        fallbackToolExecutions: [
          {
            id: 'tool-fallback-frame',
            toolName: 'p1_browser',
            toolId: 'p1_browser',
            timestamp: '2024-01-01T00:00:04.000Z',
            arguments: {
              action: 'click',
              streamId: 'shared-browser-stream',
              x_aglit_ai_tool_reason: 'fallback persisted frame',
            },
            fullToolData: {
              response: {
                _meta: {
                  imageAssetUri: fallbackFrame,
                  streamId: 'shared-browser-stream',
                },
              },
            },
          },
        ],
      })
    );

    const { host, cleanup } = await renderTimeline(
      <AssistantReasoningTimeline
        messages={persisted.messages}
        fallbackToolExecutions={persisted.fallbackToolExecutions}
        formatTimestamp={date => date.toISOString()}
      />
    );

    expect(
      host.querySelector('[data-tool-id="tool-explicit-frame"]')?.getAttribute('data-frame-src')
    ).toBe(`authenticated:${explicitFrame}`);
    expect(
      host.querySelector('[data-tool-id="tool-fallback-frame"]')?.getAttribute('data-frame-src')
    ).toBe(`authenticated:${fallbackFrame}`);

    await cleanup();
  });
});
