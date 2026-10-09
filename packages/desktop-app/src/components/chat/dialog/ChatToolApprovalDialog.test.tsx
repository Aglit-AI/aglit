import { useState } from 'react';

import { act, fireEvent, render, screen } from '@testing-library/react';

import { ChatToolApprovalDialog } from './ChatToolApprovalDialog';
import { rememberApprovalDialogDismissals } from './useToolApprovalUI';

jest.mock('./useToolApprovalUI', () => ({ rememberApprovalDialogDismissals: jest.fn() }));

jest.mock('@/components/shared/SecureMedia', () => ({ resolveSessionAssetSrc: () => null }));
jest.mock('../ToolDetailDialog', () => ({
  ToolDetailDialog: ({ onApproveAll }: { onApproveAll: () => void }) => (
    <button onClick={onApproveAll}>Approve all</button>
  ),
}));

jest.mock('../PendingToolApprovalsDialog', () => ({
  PendingToolApprovalsDialog: ({ onApproveAll }: { onApproveAll: () => void }) => (
    <button onClick={onApproveAll}>Approve all</button>
  ),
}));

it.each([false, true])(
  'returns to chat immediately while approve all is in flight (grouped: %s)',
  async grouped => {
    let finishApproval!: () => void;
    const onApproveAllTools = jest.fn(
      () =>
        new Promise<void>(resolve => {
          finishApproval = resolve;
        })
    );
    function Chat() {
      const [shouldShow, setShouldShow] = useState(true);
      return (
        <>
          <p>Chat conversation</p>
          <ChatToolApprovalDialog
            pendingApprovals={
              grouped
                ? [
                    {
                      id: 'approval-2',
                      type: 'tool',
                      status: 'pending',
                      createdAt: new Date(),
                      sessionId: 'session-1',
                      agentId: 'agent-1',
                      tool: {
                        name: 'p1_system',
                        arguments: {},
                        metadata: {},
                        presentation: {
                          displayName: 'System',
                          resolvedToolId: 'p1_system',
                          actionLabel: 'Approve',
                        },
                      },
                    },
                  ]
                : []
            }
            pendingApproval={{
              id: 'approval-1',
              type: 'tool',
              status: 'pending',
              createdAt: new Date(),
              sessionId: 'session-1',
              agentId: 'agent-1',
              tool: {
                name: 'p1_system',
                arguments: {},
                metadata: {},
                presentation: {
                  displayName: 'System',
                  resolvedToolId: 'p1_system',
                  actionLabel: 'Approve',
                },
              },
            }}
            shouldShow={shouldShow}
            approvalExecution={{ id: 'approval-1', toolName: 'p1_system', arguments: {} } as any}
            approvalRequestText={null}
            approvalPreview={null}
            sessionId="session-1"
            isApproving={false}
            isRejecting={false}
            trackChatInteraction={jest.fn()}
            onDismiss={() => setShouldShow(false)}
            onApproveTool={jest.fn()}
            onApproveAllTools={onApproveAllTools}
            onRequestToolRejection={jest.fn()}
          />
        </>
      );
    }
    render(<Chat />);
    fireEvent.click(screen.getByText('Approve all'));
    expect(screen.queryByText('Approve all')).toBeNull();
    expect(screen.getByText('Chat conversation')).toBeTruthy();
    expect(onApproveAllTools).toHaveBeenCalledTimes(1);
    expect(rememberApprovalDialogDismissals).toHaveBeenLastCalledWith(
      'session-1',
      grouped ? ['approval-2', 'approval-1'] : ['approval-1']
    );
    await act(async () => {
      finishApproval();
    });
    expect(screen.queryByText('Approve all')).toBeNull();
  }
);
