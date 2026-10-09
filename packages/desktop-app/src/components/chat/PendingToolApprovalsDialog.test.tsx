import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { approvePendingToolRequest } from '../../utils/chatApprovalRequests';
import type { PendingApprovalItem } from '../../utils/pendingApprovalGroups';
import { PendingToolApprovalsDialog } from './PendingToolApprovalsDialog';
import { rememberApprovalDialogDismissals } from './dialog/useToolApprovalUI';

jest.mock('../../utils/chatApprovalRequests', () => ({
  approvePendingToolRequest: jest.fn(),
  rejectPendingToolRequest: jest.fn(),
}));
jest.mock('../../hooks/usePersistedTaskTitle', () => ({
  usePersistedTaskMetadata: () => ({ data: { ticketLabel: 'AGLI-12', title: 'Review sample' } }),
}));
jest.mock('../../stores/providerSettingsStore', () => ({
  useProviderSettingsStore: (selector: any) => selector({ biometricToolApprovalEnabled: false }),
}));
jest.mock('../../stores/toolPresentationStore', () => ({
  buildExecutionFromPendingApprovalModel: (approval: any) => ({
    id: approval.id,
    toolName: approval.tool.name,
  }),
}));
jest.mock('./shared/ToolPillDisplay', () => ({
  ToolPillDisplay: ({ tool }: any) => <span>{tool.id}</span>,
}));
jest.mock('./ToolDetailDialog', () => ({
  ToolDetailDialog: (props: any) => (
    <div>
      {props.approvalContext}
      {props.approvalNavigation}
      <span>{props.pendingApproval.id}</span>
      <button onClick={props.onClose}>Close</button>
      <button disabled={props.isApproving} onClick={props.onApprove}>
        Approve
      </button>
      {props.onApproveAll ? (
        <button disabled={props.isApproving} onClick={props.onApproveAll}>
          Approve all
        </button>
      ) : null}
    </div>
  ),
}));
jest.mock('../shared/SecureMedia', () => ({ resolveSessionAssetSrc: () => null }));
jest.mock('./dialog/useToolApprovalUI', () => ({ rememberApprovalDialogDismissals: jest.fn() }));
jest.mock('../Dialog', () => ({ Dialog: ({ children }: any) => <div>{children}</div> }));
const item = (id: string): PendingApprovalItem => ({
  sessionId: 'chat',
  agentId: 'agent',
  deviceId: 'device',
  taskId: 'task',
  approval: {
    id,
    type: 'tool',
    status: 'pending',
    createdAt: new Date(),
    agentId: 'agent',
    sessionId: 'chat',
    tool: { name: 'p1_file', arguments: { action: 'view' } },
  } as any,
});
describe('grouped native approvals', () => {
  it('delegates approve all to the owning chat when supplied', () => {
    const onApproveAll = jest.fn();
    render(
      <PendingToolApprovalsDialog
        identity="owner"
        items={[item('first'), item('second')]}
        onClose={jest.fn()}
        onApproveAll={onApproveAll}
      />
    );
    fireEvent.click(screen.getByText('Approve all'));
    expect(onApproveAll).toHaveBeenCalledTimes(1);
    expect(approvePendingToolRequest).not.toHaveBeenCalled();
  });

  beforeEach(() => jest.clearAllMocks());
  it('shows canonical task context and approves only the selected tab', async () => {
    (approvePendingToolRequest as jest.Mock).mockResolvedValue({ success: true });
    render(
      <PendingToolApprovalsDialog
        identity="owner"
        items={[item('first'), item('second')]}
        onClose={jest.fn()}
      />
    );
    expect(screen.getByText('AGLI-12 · Review sample')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('tab')[1]);
    fireEvent.click(screen.getByText('Approve'));
    await waitFor(() => expect(approvePendingToolRequest).toHaveBeenCalledTimes(1));
    expect(approvePendingToolRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        toolExecutionId: 'second',
        sessionId: 'chat',
        ownerScope: { deviceId: 'device', agentId: 'agent' },
      })
    );
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1));
  });
  it('retains failed requests while clearing successful bulk decisions', async () => {
    (approvePendingToolRequest as jest.Mock).mockImplementation(({ toolExecutionId }: any) =>
      toolExecutionId === 'second'
        ? Promise.reject(Error('denied'))
        : Promise.resolve({ success: true })
    );
    render(
      <PendingToolApprovalsDialog
        identity="owner"
        items={[item('first'), item('second')]}
        onClose={jest.fn()}
      />
    );
    fireEvent.click(screen.getByText('Approve all'));
    expect(rememberApprovalDialogDismissals).toHaveBeenCalledWith('chat', ['first']);
    expect(rememberApprovalDialogDismissals).toHaveBeenCalledWith('chat', ['second']);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('1 request could not be resolved')
    );
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(approvePendingToolRequest).toHaveBeenCalledTimes(2);
  });
  it('allows closing an in-flight approval without reopening it', async () => {
    let finish: (value: any) => void = () => {};
    (approvePendingToolRequest as jest.Mock).mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const close = jest.fn();
    render(
      <PendingToolApprovalsDialog
        identity="owner"
        items={[item('first'), item('second')]}
        onClose={close}
      />
    );
    fireEvent.click(screen.getByText('Approve'));
    expect(rememberApprovalDialogDismissals).toHaveBeenCalledWith('chat', ['first']);
    fireEvent.click(screen.getByText('Close'));
    expect(close).toHaveBeenCalledTimes(1);
    finish({ success: true });
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1));
    expect(close).toHaveBeenCalledTimes(1);
  });
});
