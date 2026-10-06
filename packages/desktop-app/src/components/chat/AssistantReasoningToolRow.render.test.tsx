import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { AssistantReasoningToolRow, type ToolSegment } from './AssistantReasoningToolRow';

jest.mock('../../utils/debugFlags', () => ({ ENABLE_TOOL_APPROVAL_DEBUG_LOGS: false }));
jest.mock('./FormattedToolRequestAndResponse', () => ({
  hasFormattedView: () => true,
  FormattedToolRequestAndResponse: ({ execution }: any) => (
    <div data-preview-content>{execution.result?.content ?? 'Loading file'}</div>
  ),
}));
jest.mock('./ToolDetailDialog', () => ({ ToolDetailDialog: () => null }));
jest.mock('./shared/ToolExecutionPill', () => ({
  isToolExecutionHiddenFromPill: () => false,
  ToolExecutionPill: ({ tool, onToolClick, presentationOverride }: any) => (
    <button onClick={() => onToolClick?.(tool)}>
      <img alt="Tool icon" src={presentationOverride?.icon ?? tool.presentation.icon} />
      {presentationOverride?.label ?? tool.presentation.displayName}
    </button>
  ),
}));

describe('reasoning tool row', () => {
  it('keeps the canonical file label and icon instead of an unrelated stream icon', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onToolClick = jest.fn();
    const row = {
      key: 'file',
      kind: 'tool',
      timestamp: new Date(),
      text: 'Reading file',
      toolDisplayName: 'Read File',
      tool: {
        id: 'file',
        toolName: 'p1_file',
        arguments: { action: 'view' },
        presentation: { displayName: 'Read File', appIcon: '/file.svg', icon: '/file.svg' },
        result: { content: 'Historical file content' },
      },
      stream: { appIcon: '/terminal.svg' },
      streamLabel: 'Terminal',
      streamIcon: '>_',
      streamId: null,
      frameSrc: null,
      frameTimestamp: null,
      overlay: null,
      annotation: null,
      isError: false,
      timedOut: false,
    } as unknown as ToolSegment;
    const originalObserver = global.IntersectionObserver;
    let enterViewport: ((entries: Array<{ isIntersecting: boolean }>) => void) | undefined;
    global.IntersectionObserver = class {
      constructor(callback: typeof enterViewport) {
        enterViewport = callback;
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    try {
      flushSync(() =>
        root.render(
          <AssistantReasoningToolRow
            row={row}
            timestampLabel="10:00 AM"
            onToolClick={onToolClick}
          />
        )
      );
      expect(host.querySelector('img')?.getAttribute('src')).toBe('/file.svg');
      expect(host.querySelector('button')?.textContent).toBe('Read File');
      host.querySelector('button')?.click();
      expect(onToolClick).toHaveBeenCalledWith(row.tool);
      expect(host.querySelector('[data-preview-content]')).toBeNull();
      flushSync(() => enterViewport?.([{ isIntersecting: true }]));
      const preview = host.querySelector('[data-preview-content]');
      expect(preview?.textContent).toBe('Historical file content');
      flushSync(() => enterViewport?.([{ isIntersecting: false }]));
      expect(host.querySelector('[data-preview-content]')).toBe(preview);
    } finally {
      flushSync(() => root.unmount());
      host.remove();
      global.IntersectionObserver = originalObserver;
    }
  });
});
