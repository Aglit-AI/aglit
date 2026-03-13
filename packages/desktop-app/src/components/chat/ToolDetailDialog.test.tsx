import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { ToolDetailDialog } from './ToolDetailDialog';

jest.mock('../Dialog', () => ({
  Dialog: ({
    headerContent,
    children,
  }: {
    headerContent?: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <div>
      {headerContent}
      {children}
    </div>
  ),
}));

jest.mock('../AnchoredDialog', () => ({
  AnchoredDialog: ({
    title,
    description,
    children,
    footer,
  }: {
    title?: string;
    description?: string;
    children?: React.ReactNode;
    footer?: React.ReactNode;
  }) => (
    <div>
      {title}
      {description}
      {children}
      {footer}
    </div>
  ),
}));

jest.mock('../shared/SecureMedia', () => ({
  SecureImage: ({ alt }: { alt?: string }) => <img alt={alt ?? ''} />,
}));

jest.mock('./FormattedToolRequestAndResponse', () => ({
  FormattedToolRequestAndResponse: () => <div>FormattedTool</div>,
  hasFormattedView: () => false,
}));

jest.mock('./live-stream/ToolLiveStreamPreview', () => ({
  ToolLiveStreamPreview: () => <div>ToolLiveStreamPreview</div>,
}));

jest.mock('./shared/ToolExecutionPill', () => ({
  ToolExecutionPill: ({
    tool,
    onToolClick,
  }: {
    tool: { toolName?: string; displayName?: string };
    onToolClick?: () => void;
  }) => (
    <button type="button" onClick={onToolClick}>
      {tool.displayName || tool.toolName || 'Tool'}
    </button>
  ),
}));

jest.mock('./shared/ToolPillGlyph', () => ({
  resolveCoreToolPillGlyph: () => null,
}));

jest.mock('./shared/ToolPillIcon', () => ({
  ToolPillIcon: () => <div>ToolPillIcon</div>,
}));

const renderDialog = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe('ToolDetailDialog', () => {
  it('renders display name in the header', async () => {
    // Header should show tool name.
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            toolName: 'p1_system_wait',
            displayName: 'Wait',
            arguments: {},
            result: null,
          } as any
        }
        onClose={jest.fn()}
      />
    );

    expect(host.textContent).toContain('Wait');
    await cleanup();
  });

  it('shows response tab content when result exists', async () => {
    // Response tab should render result content when present.
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            toolName: 'p1_system_wait',
            displayName: 'Wait',
            arguments: {},
            result: { content: [{ type: 'text', text: 'Done waiting' }] },
          } as any
        }
        onClose={jest.fn()}
      />
    );

    const responseTab = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Response')
    );
    expect(responseTab).not.toBeNull();

    await act(async () => {
      responseTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(host.textContent).toContain('Done waiting');

    await cleanup();
  });

  it('handles approval actions and closes the dialog', async () => {
    // Approval mode should invoke callbacks and close.
    const onClose = jest.fn();
    const onApprove = jest.fn();
    const onReject = jest.fn();
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={null}
        pendingApproval={
          {
            id: 'pending-1',
            status: 'pending',
            tool: { name: 'p1_system_wait', displayName: 'Wait', arguments: {} },
          } as any
        }
        onClose={onClose}
        onApprove={onApprove}
        onReject={onReject}
      />
    );

    const approveButton = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Approve')
    );
    const rejectButton = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Reject')
    );
    expect(approveButton).not.toBeNull();
    expect(rejectButton).not.toBeNull();

    await act(async () => {
      rejectButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onClose).toHaveBeenCalled();
    expect(onReject).toHaveBeenCalled();

    await cleanup();
  });

  it('renders execute_tools batches as child tool details instead of System', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'batch-1',
            toolName: 'p1_system',
            displayName: 'System',
            arguments: {
              action: 'execute_tools',
              tools: [
                {
                  toolName: 'p1_browser',
                  action: 'navigate',
                  url: 'https://example.com',
                  x_aglit_ai_tool_reason: 'open the source page',
                },
                {
                  toolName: 'p1_terminal',
                  action: 'type',
                  text: 'rg approval dialog',
                  x_aglit_ai_tool_reason: 'inspect approval dialog code',
                },
              ],
            },
            result: null,
          } as any
        }
        onClose={jest.fn()}
      />
    );

    expect(host.textContent).toContain('2 tools');
    expect(host.textContent).not.toContain('System: Execute tools');
    expect(host.textContent).toContain('Browser: open the source page');
    expect(host.textContent).toContain('Terminal: inspect approval dialog code');

    expect(host.textContent).toContain('Browser: Navigate');
    expect(host.textContent).toContain('Terminal: Type');
    expect(host.textContent).toContain('open the source page');

    await cleanup();
  });

  it('defaults to the live stream preview when a request frame is available', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'tool-with-stream',
            toolName: 'p1_browser',
            displayName: 'Browser',
            arguments: { action: 'click' },
            result: null,
          } as any
        }
        streamPreview={{
          frameSrc: 'file:///tmp/request-frame.png',
          overlay: null,
          streamLabel: 'Desktop',
          streamIcon: null,
          streamId: 'stream-1',
        }}
        onClose={jest.fn()}
      />
    );

    expect(host.textContent).toContain('ToolLiveStreamPreview');
    await cleanup();
  });
});
