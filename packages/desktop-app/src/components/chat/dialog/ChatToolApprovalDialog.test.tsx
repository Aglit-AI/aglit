import { useState } from 'react';

import { act, fireEvent, render, screen } from '@testing-library/react';

import { ChatToolApprovalDialog } from './ChatToolApprovalDialog';

jest.mock('@/components/shared/SecureMedia', () => ({ resolveSessionAssetSrc: () => null }));
jest.mock('../ToolDetailDialog', () => ({
  ToolDetailDialog: ({ onApproveAll }: { onApproveAll: () => void }) => (
    <button onClick={onApproveAll}>Approve all</button>
  ),
}));

it('returns to chat immediately while approve all is in flight', async () => {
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
          pendingApproval={{
            id: 'approval-1',
            type: 'tool',
            status: 'pending',
            createdAt: new Date(),
            sessionId: 'session-1',
            agentId: 'agent-1',
            tool: { name: 'p1_system', arguments: {}, metadata: {} },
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
  await act(async () => {
    finishApproval();
  });
  expect(screen.queryByText('Approve all')).toBeNull();
});
