import { type ReactElement, cloneElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { describe, expect, it, jest } from '@jest/globals';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../../utils/debugFlags', () => ({
  ENABLE_TOOL_APPROVAL_DEBUG_LOGS: false,
}));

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
    headerExtra,
    children,
    footer,
  }: {
    title?: React.ReactNode;
    description?: string;
    headerExtra?: React.ReactNode;
    children?: React.ReactNode;
    footer?: React.ReactNode;
  }) => (
    <div>
      <div data-testid="anchored-dialog-title">{title}</div>
      {description}
      {headerExtra}
      {children}
      {footer}
    </div>
  ),
}));

jest.mock('../shared/SecureMedia', () => ({
  SecureImage: ({ alt }: { alt?: string }) => <img alt={alt ?? ''} />,
}));

jest.mock('../shared/ExpandableSecureMedia', () => ({
  ExpandableSecureImage: ({ alt }: { alt?: string }) => <img alt={alt ?? ''} />,
  ExpandableSecureVideo: () => null,
  openExpandableMediaDialog: jest.fn(),
  closeExpandableMediaDialog: jest.fn(),
}));

jest.mock('./FormattedToolRequestAndResponse', () => ({
  __esModule: true,
  FormattedToolRequestAndResponse: ({ execution, showResponse }: any) => (
    <div>
      {showResponse
        ? (execution?.result?.content?.find((item: any) => item?.type === 'text')?.text ??
          'Formatted response')
        : (execution?.arguments?.completionSummary ?? 'FormattedTool')}
    </div>
  ),
  hasFormattedView: (execution: any) =>
    Boolean(execution?.result?.content?.some((item: any) => item?.type === 'text')),
  hasMeaningfulFormattedRequest: (execution: any) =>
    ['p1_terminal', 'p1_todo'].includes(execution?.toolName),
}));

jest.mock('./live-stream/ToolLiveStreamPreview', () => ({
  ToolLiveStreamPreview: () => <div>ToolLiveStreamPreview</div>,
}));

jest.mock('./shared/ToolPillGlyph', () => ({
  resolveCoreToolPillGlyph: () => null,
}));

jest.mock('./shared/ToolPillIcon', () => ({
  ToolPillIcon: () => <div>ToolPillIcon</div>,
}));

jest.mock('./shared/ToolPillDisplay', () => ({
  ToolPillDisplay: ({ tool, presentationOverride }: any) => (
    <span>
      {presentationOverride?.label ??
        tool?.arguments?.action
          ?.replace(/_/g, ' ')
          .replace(/\b\w/g, (char: string) => char.toUpperCase()) ??
        tool?.displayName ??
        tool?.toolName}
    </span>
  ),
}));

jest.mock('@/stores/providerSettingsStore', () => ({
  useProviderSettingsStore: (selector: (state: { developerModeEnabled: boolean }) => unknown) =>
    selector({ developerModeEnabled: false }),
}));

jest.mock('../../stores/toolPresentationStore', () => ({
  useToolPresentationStore: (
    selector: (state: {
      buildExecutionFromPendingApproval: (pendingApproval: any) => any;
      resolvePresentation: (params: { execution?: any; pendingApproval?: any }) => any;
      matchesPendingApproval: () => boolean;
    }) => unknown
  ) =>
    selector({
      buildExecutionFromPendingApproval: (pendingApproval: any) =>
        pendingApproval?.tool
          ? {
              toolName:
                pendingApproval.tool.presentation?.resolvedToolId ?? pendingApproval.tool.name,
              toolId:
                pendingApproval.tool.presentation?.resolvedToolId ?? pendingApproval.tool.name,
              presentation: pendingApproval.tool.presentation,
              displayName: pendingApproval.tool.displayName,
              arguments: pendingApproval.tool.arguments ?? {},
              metadata: pendingApproval.tool.metadata ?? {},
              result: null,
            }
          : null,
      resolvePresentation: ({
        execution,
        pendingApproval,
      }: {
        execution?: any;
        pendingApproval?: any;
      }) => {
        const source = execution ?? pendingApproval?.tool ?? {};
        const args = source.arguments ?? {};
        const action =
          typeof args.action === 'string'
            ? args.action.replace(/_/g, ' ').replace(/\b\w/g, (char: string) => char.toUpperCase())
            : null;
        const displayName =
          source.displayName ??
          pendingApproval?.tool?.displayName ??
          (typeof source.toolName === 'string' ? source.toolName : 'Tool');
        return {
          execution: execution ?? null,
          rawToolName: source.toolId ?? source.toolName ?? pendingApproval?.tool?.name ?? 'Tool',
          displayName,
          operationLabel: action,
          actionTitle: action ?? displayName,
          label: action ?? displayName,
          icon: null,
          glyph: null,
          approvalRequest: pendingApproval?.approvalRequest ?? null,
          reason:
            args.x_aglit_ai_tool_reason ??
            pendingApproval?.message ??
            pendingApproval?.approvalRequest ??
            null,
        };
      },
      matchesPendingApproval: () => false,
    }),
}));

const { ToolDetailDialog } = require('./ToolDetailDialog') as typeof import('./ToolDetailDialog');

const renderDialog = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  flushSync(() => {
    root.render(
      cloneElement(element as ReactElement<any>, {
        renderInline: true,
        forceFormattedTabsReady: true,
      })
    );
  });
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  flushSync(() => undefined);

  return {
    host,
    cleanup: async () => {
      flushSync(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe('ToolDetailDialog', () => {
  it('shows the permission question below the title when supplied', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={{
          toolName: 'p1_desktop', displayName: 'Desktop',
          arguments: { action: 'list', x_aglit_ai_tool_reason: 'Inspecting Chrome availability' },
          result: { success: true },
        } as any}
        approvalRequest="May I inspect the open apps?"
        onClose={jest.fn()}
      />
    );
    const title = host.querySelector('[data-testid="anchored-dialog-title"]');
    expect(title?.textContent).toBe('Desktop (List)');
    expect(title?.nextSibling?.textContent).toBe('May I inspect the open apps?');
    await cleanup();
  });
  it('keeps the tool action in the title and the reason below it', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            toolName: 'p1_desktop',
            displayName: 'Desktop',
            arguments: {
              action: 'list',
              x_aglit_ai_tool_reason: 'Inspecting Chrome availability',
            },
            result: { success: true },
          } as any
        }
        onClose={jest.fn()}
      />
    );
    const title = host.querySelector('[data-testid="anchored-dialog-title"]');
    expect(title?.textContent).toBe('Desktop (List)');
    expect(host.textContent).toContain('Inspecting Chrome availability');
    expect(title?.textContent).not.toContain('Inspecting Chrome availability');
    await cleanup();
  });

  it('retains a tool reason below the title even when it equals the action', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            toolName: 'p1_desktop',
            displayName: 'Desktop',
            arguments: { action: 'list', x_aglit_ai_tool_reason: 'List' },
            result: { success: true },
          } as any
        }
        onClose={jest.fn()}
      />
    );
    const title = host.querySelector('[data-testid="anchored-dialog-title"]');
    expect(title?.textContent).toBe('Desktop (List)');
    expect(title?.nextSibling?.textContent).toBe('List');
    await cleanup();
  });
  it('shows saved todo details when the timeline only retained the reason', async () => {
    const execution = {
      id: 'persisted-todo',
      toolName: 'p1_todo',
      displayName: 'Todo',
      arguments: { x_aglit_ai_tool_reason: 'Record root cause' },
      result: 'Record root cause',
      fullToolData: {
        request: {
          toolName: 'p1_todo',
          arguments: {
            action: 'mark_done',
            todoId: 'cause',
            completionSummary: 'Idle terminal sessions exhausted the PTY pool.',
          },
        },
        response: {
          content: [
            {
              type: 'text',
              text: 'Completed diagnosis: idle sessions exhausted PTYs.',
            },
          ],
          isError: false,
        },
      },
    } as any;
    const request = await renderDialog(
      <ToolDetailDialog execution={execution} initialTab="request" onClose={jest.fn()} />
    );
    expect(request.host.textContent).toContain('Idle terminal sessions exhausted the PTY pool.');
    await request.cleanup();
    const response = await renderDialog(
      <ToolDetailDialog execution={execution} initialTab="response" onClose={jest.fn()} />
    );
    expect(response.host.textContent).toContain(
      'Completed diagnosis: idle sessions exhausted PTYs.'
    );
    await response.cleanup();
  });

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

  it('keeps request and response tab names free of tool metadata', async () => {
    const execution = {
      toolName: 'p1_system',
      displayName: 'System',
      arguments: {
        action: 'read_device_metadata',
        x_aglit_ai_tool_reason: 'Read Device Metadata',
      },
      result: { content: [{ type: 'text', text: 'Device metadata' }] },
    } as any;

    const request = await renderDialog(
      <ToolDetailDialog execution={execution} initialTab="request" onClose={jest.fn()} />
    );
    expect(request.host.textContent).toContain('common.toolDetail.tabs.request');
    expect(request.host.textContent).not.toContain(
      'common.toolDetail.tabs.request · Read Device Metadata'
    );
    await request.cleanup();

    const response = await renderDialog(
      <ToolDetailDialog execution={execution} initialTab="response" onClose={jest.fn()} />
    );
    expect(response.host.textContent).toContain('common.toolDetail.tabs.response');
    expect(response.host.textContent).not.toContain(
      'common.toolDetail.tabs.response · Read Device Metadata'
    );
    await response.cleanup();
  });

  it('renders backend tool name and action in an approval header', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={null}
        pendingApproval={
          {
            id: 'approval-browser-close',
            type: 'tool',
            status: 'pending',
            createdAt: Date.now(),
            message: 'Closing approval details',
            tool: {
              name: 'p1_browser',
              displayName: 'Browser',
              arguments: {
                action: 'close_tab',
                x_aglit_ai_tool_reason: 'Closing approval details',
              },
            },
          } as any
        }
        onClose={jest.fn()}
      />
    );

    const title = host.querySelector('[data-testid="anchored-dialog-title"]');
    expect(title?.textContent).toContain('Browser (Close Tab)');
    expect(title?.textContent).not.toContain('Closing approval details');
    await cleanup();
  });

  it('uses the backend action label instead of the tool reason in a completed dialog header', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            toolName: 'p1_file',
            displayName: 'File',
            arguments: {
              action: 'search_content',
              x_aglit_ai_tool_reason: 'Finding the affected dialog',
            },
            result: null,
          } as any
        }
        onClose={jest.fn()}
      />
    );

    const title = host.querySelector('[data-testid="anchored-dialog-title"]');
    expect(title?.textContent).toContain('File (Search Content)');
    expect(title?.textContent).not.toContain('Finding the affected dialog');

    await cleanup();
  });

  it('defaults to the response tab when a result exists', async () => {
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

    expect(host.textContent).toContain('Done waiting');

    await cleanup();
  });

  it('delegates approval actions to the owning dialog without closing twice', async () => {
    const onClose = jest.fn();
    const onApprove = jest.fn();
    const onReject = jest.fn();
    const onApproveAll = jest.fn();
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={null}
        pendingApproval={
          {
            id: 'pending-1',
            type: 'tool',
            status: 'pending',
            tool: {
              name: 'p1_system_wait',
              displayName: 'Wait',
              arguments: {},
            },
          } as any
        }
        onClose={onClose}
        onApprove={onApprove}
        onApproveAll={onApproveAll}
        onReject={onReject}
      />
    );

    const approveButton = host.querySelector<HTMLButtonElement>(
      '[data-testid="tool-approval-approve-button"]'
    );
    const rejectButton = host.querySelector<HTMLButtonElement>(
      '[data-testid="tool-approval-reject-button"]'
    );
    expect(approveButton).not.toBeNull();
    expect(rejectButton).not.toBeNull();
    expect(host.textContent).toContain('Wait');
    expect(host.textContent).not.toContain('Approval Actions');

    flushSync(() => {
      rejectButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await new Promise<void>(resolve => setTimeout(resolve, 0));

    expect(onClose).not.toHaveBeenCalled();
    expect(onReject).toHaveBeenCalled();
    const approveAllButton = host.querySelector<HTMLButtonElement>(
      '[data-testid="tool-approval-approve-all-button"]'
    );
    expect(approveAllButton).not.toBeNull();
    flushSync(() => {
      approveAllButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onApproveAll).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    await cleanup();
  });

  it('renders caller-provided approval context above the normal preview', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={null}
        pendingApproval={
          {
            id: 'pending-image',
            type: 'tool',
            status: 'pending',
            approvalImage: '/session-assets/root-agent/session-1/proofs/mobile.png',
            tool: {
              name: 'p1_terminal',
              displayName: 'Terminal',
              arguments: { action: 'type', text: 'pnpm deploy:testflight' },
            },
          } as any
        }
        onClose={jest.fn()}
        onApprove={jest.fn()}
        onReject={jest.fn()}
      />
    );

    expect(host.querySelector('img[alt="Approval context"]')).not.toBeNull();
    await cleanup();
  });

  it('renders safe request details when an approval has no specialized preview', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={null}
        pendingApproval={
          {
            id: 'pending-generic-preview',
            status: 'pending',
            approvalRequest: 'Approve creating the report?',
            tool: {
              name: 'p1_custom',
              displayName: 'Reports',
              arguments: {
                payload: { action: 'create_report', title: 'Quarterly report' },
                x_aglit_ai_tool_reason: 'Creating report',
                api_key: 'must-not-render',
              },
            },
          } as any
        }
        onClose={jest.fn()}
        onApprove={jest.fn()}
        onReject={jest.fn()}
      />
    );

    expect(host.textContent).toContain('Request details');
    expect(host.textContent).toContain('Payload · Action');
    expect(host.textContent).toContain('create_report');
    expect(host.textContent).toContain('Quarterly report');
    expect(host.textContent).not.toContain('must-not-render');
    expect(host.textContent).not.toContain('x_aglit_ai_tool_reason');

    await cleanup();
  });

  it('renders safe request details for an agent action without a specialized preview', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={null}
        pendingApproval={
          {
            id: 'pending-agent-status-preview',
            status: 'pending',
            approvalRequest: 'Approve agent status preview validation?',
            tool: {
              name: 'p1_agent',
              displayName: 'Agent',
              arguments: {
                action: 'status',
                agentId: 'aglit-agle-agent',
                x_aglit_ai_tool_reason: 'Checking agent status preview',
              },
            },
          } as any
        }
        onClose={jest.fn()}
        onApprove={jest.fn()}
        onReject={jest.fn()}
      />
    );

    expect(host.textContent).toContain('Request details');
    expect(host.textContent).toContain('Action');
    expect(host.textContent).toContain('status');
    expect(host.textContent).toContain('Agent Id');
    expect(host.textContent).toContain('aglit-agle-agent');

    await cleanup();
  });

  it('keeps completed get_run request and response tabs nonblank', async () => {
    const execution = {
      id: 'get-run-activity',
      toolName: 'p1_task',
      displayName: 'Task',
      arguments: { action: 'get_run', taskId: 'task-1', runId: 'run-1' },
      result: {
        success: true,
        action: 'get_run',
        activity: {
          status: 'available',
          observed_at: '2026-09-21T11:56:01.687Z',
        },
      },
      isError: false,
    } as any;

    const request = await renderDialog(
      <ToolDetailDialog execution={execution} initialTab="request" onClose={jest.fn()} />
    );
    expect(request.host.textContent).toContain('Request details');
    expect(request.host.textContent).toContain('get_run');
    expect(request.host.textContent).toContain('task-1');
    await request.cleanup();

    const response = await renderDialog(
      <ToolDetailDialog execution={execution} initialTab="response" onClose={jest.fn()} />
    );
    expect(response.host.textContent).toContain('Status: Available');
    await response.cleanup();
  });

  it('renders execute_tools child tabs in the shared header instead of inline pills', async () => {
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

    expect(host.textContent).toContain('Execute Tools');
    expect(host.textContent).not.toContain('System: Execute tools');
    expect(host.textContent).toContain('Navigate');
    expect(host.textContent).toContain('Type');

    await cleanup();
  });

  it('does not show the batch response as the selected child response', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'batch-pending-child',
            toolName: 'p1_system',
            arguments: {
              action: 'execute_tools',
              tools: [
                { toolName: 'p1_terminal', action: 'type', text: 'echo first' },
                {
                  toolName: 'p1_terminal',
                  action: 'type',
                  text: 'echo second',
                },
              ],
            },
            result: {
              content: [{ type: 'text', text: 'Batch wrapper result' }],
            },
          } as any
        }
        onClose={jest.fn()}
      />
    );

    expect(host.textContent).toContain('common.toolDetail.tabs.request');
    expect(host.textContent).not.toContain('Batch wrapper result');
    expect(
      Array.from(host.querySelectorAll('button')).find(button =>
        button.textContent?.includes('common.toolDetail.tabs.response')
      )
    ).toBeUndefined();

    await cleanup();
  });

  it('collapses execute_tools to the single visible child when hidden children are filtered out', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'batch-hidden-1',
            toolName: 'p1_system',
            displayName: 'System',
            arguments: {
              action: 'execute_tools',
              tools: [
                {
                  toolName: 'p1_system',
                  action: 'set_chat_title',
                  x_aglit_ai_tool_reason: 'title the chat',
                },
                {
                  toolName: 'p1_browser',
                  action: 'navigate',
                  url: 'https://example.com',
                  x_aglit_ai_tool_reason: 'open the source page',
                },
              ],
            },
            result: null,
          } as any
        }
        onClose={jest.fn()}
      />
    );

    expect(host.textContent).toContain('Navigate');
    expect(host.textContent).not.toContain('1 tool');
    expect(host.textContent).not.toContain('Set chat title');

    await cleanup();
  });

  it('does not render a request tab for execute_tools when selected child has no arguments', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'batch-no-args-1',
            toolName: 'p1_system',
            displayName: 'System',
            arguments: {
              action: 'execute_tools',
              tools: [{ toolName: 'p1_browser' }, { toolName: 'p1_terminal' }],
            },
            result: null,
          } as any
        }
        onClose={jest.fn()}
      />
    );

    const requestTab = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Request')
    );
    expect(requestTab).toBeUndefined();
    expect(host.textContent).not.toContain('No arguments provided');

    await cleanup();
  });

  it('hides memory search child pills in execute_tools dialog header', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'batch-memory-hidden-1',
            toolName: 'p1_system',
            displayName: 'System',
            arguments: {
              action: 'execute_tools',
              tools: [
                {
                  toolName: 'p1_memory',
                  action: 'search',
                  query: 'release notes',
                },
                {
                  toolName: 'p1_browser',
                  action: 'navigate',
                  url: 'https://example.com',
                },
              ],
            },
            result: null,
          } as any
        }
        onClose={jest.fn()}
      />
    );

    expect(host.textContent).toContain('Navigate');
    expect(host.textContent).not.toContain('Search');
    expect(host.textContent).not.toContain('2 tools');

    await cleanup();
  });

  it('shows the completed response when a historic stream has no after frame', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'historic-terminal',
            toolName: 'p1_terminal',
            arguments: { action: 'type' },
            metadata: {
              isExecuting: false,
              afterFrame: {
                path: '/session-assets/source/terminal.ansi?deviceId=mike',
              },
            },
            result: { content: [{ type: 'text', text: 'PID PPID COMM' }] },
          } as any
        }
        streamPreview={{
          frameSrc: null,
          overlay: null,
          streamLabel: 'Terminal',
          streamIcon: null,
          streamId: 'historic-terminal',
          terminalSessionId: 'historic-terminal',
        }}
        onClose={jest.fn()}
      />
    );
    expect(host.textContent).toContain('PID PPID COMM');
    expect(host.textContent).not.toContain('ToolLiveStreamPreview');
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

  it('uses the shared formatted preview for terminal requests with a stream', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'terminal-with-stream',
            toolName: 'p1_terminal',
            displayName: 'Terminal',
            arguments: { action: 'type', text: 'pnpm test' },
            result: null,
          } as any
        }
        streamPreview={{
          frameSrc: 'file:///tmp/terminal-before-frame.png',
          overlay: null,
          streamLabel: 'Terminal',
          streamIcon: null,
          streamId: 'terminal-stream-1',
          terminalSessionId: 'terminal-session-1',
        }}
        onClose={jest.fn()}
      />
    );

    expect(host.textContent).toContain('FormattedTool');
    expect(host.textContent).not.toContain('ToolLiveStreamPreview');
    await cleanup();
  });

  it('omits request tab when only raw request JSON is available and developer mode is disabled', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'tool-no-preview',
            toolName: 'p1_unknown_tool',
            displayName: 'Unknown Tool',
            arguments: { foo: 'bar' },
            result: null,
          } as any
        }
        onClose={jest.fn()}
      />
    );

    const requestTab = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Request')
    );
    expect(requestTab).toBeUndefined();
    await cleanup();
  });

  it('omits response tab when only raw response JSON is available and developer mode is disabled', async () => {
    const { host, cleanup } = await renderDialog(
      <ToolDetailDialog
        execution={
          {
            id: 'tool-no-response-preview',
            toolName: 'p1_unknown_tool',
            displayName: 'Unknown Tool',
            arguments: {},
            result: { foo: 'bar' },
          } as any
        }
        onClose={jest.fn()}
      />
    );

    const responseTab = Array.from(host.querySelectorAll('button')).find(button =>
      button.textContent?.includes('Response')
    );
    expect(responseTab).toBeUndefined();
    await cleanup();
  });
});
