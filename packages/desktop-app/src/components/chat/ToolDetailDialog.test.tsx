import { describe, expect, it, jest } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import type { ReactElement } from 'react';

jest.mock('../Dialog', () => ({
  Dialog: ({ headerContent, children }: { headerContent?: React.ReactNode; children: React.ReactNode }) => (
    <div>
      {headerContent}
      {children}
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

import { ToolDetailDialog } from './ToolDetailDialog';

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
  it('renders display name and tool reason', async () => {
    // Header should show tool name and reason text.
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={{
          toolName: 'p1_system_wait',
          displayName: 'Wait',
          arguments: {},
          result: null,
        } as any}
        onClose={jest.fn()}
        toolReason="UI: waiting"
      />
    );

    expect(host.textContent).toContain('Wait');
    expect(host.textContent).toContain('UI: waiting');

    await cleanup();
  });

  it('shows response tab content when result exists', async () => {
    // Response tab should render result content when present.
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={{
          toolName: 'p1_system_wait',
          displayName: 'Wait',
          arguments: {},
          result: { content: [{ type: 'text', text: 'Done waiting' }] },
        } as any}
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
    const onToggleAgentMode = jest.fn();
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={null}
        pendingApproval={{
          id: 'pending-1',
          status: 'pending',
          tool: { name: 'p1_system_wait', displayName: 'Wait', arguments: {} },
        } as any}
        onClose={onClose}
        onApprove={onApprove}
        onReject={onReject}
        onToggleAgentMode={onToggleAgentMode}
        isAgentModeEnabled={false}
      />
    );

    const approveButton = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Approve')
    );
    const rejectButton = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Reject')
    );
    const approveAllButton = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Approve All')
    );

    expect(approveButton).not.toBeNull();
    expect(rejectButton).not.toBeNull();
    expect(approveAllButton).not.toBeNull();

    await act(async () => {
      rejectButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onClose).toHaveBeenCalled();
    expect(onReject).toHaveBeenCalled();

    await act(async () => {
      approveAllButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onToggleAgentMode).toHaveBeenCalled();
    expect(onApprove).toHaveBeenCalled();

    await cleanup();
  });
});