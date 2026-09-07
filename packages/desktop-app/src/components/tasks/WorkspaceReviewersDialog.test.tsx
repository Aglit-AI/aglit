import React from 'react';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { executeTool } from '../../hooks/useToolsAPI';
import { WorkspaceReviewersDialog } from './WorkspaceReviewersDialog';

jest.mock('../../hooks/useToolsAPI', () => ({ executeTool: jest.fn() }));
jest.mock('../Dialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
const execute = executeTool as jest.Mock;
const configuration = {
  workspaceId: 'workspace-a',
  reviewers: [{ id: 'song', name: 'Song', instructions: '' }],
  defaultReviewerId: 'song',
};

describe('WorkspaceReviewersDialog', () => {
  beforeEach(() => execute.mockReset());
  it('loads backend profiles, edits instructions and saves with explicit scope', async () => {
    execute.mockResolvedValue({ success: true, data: { configuration } });
    const onClose = jest.fn();
    render(
      <WorkspaceReviewersDialog
        workspaceId="workspace-a"
        deviceId="device-a"
        agentId="worker"
        onClose={onClose}
      />
    );
    await screen.findByDisplayValue('Song');
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'workspace-a',
        deviceId: 'device-a',
        agentId: 'worker',
        args: { action: 'get_reviewers', workspace_id: 'workspace-a' },
      })
    );
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Quality' } });
    fireEvent.change(screen.getByLabelText('Review instructions'), {
      target: { value: 'Check follow-up ordering.' },
    });
    fireEvent.click(screen.getByText('Save reviewers'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(execute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        args: {
          action: 'set_reviewers',
          workspace_id: 'workspace-a',
          default_reviewer_id: 'song',
          reviewers: [{ id: 'song', name: 'Quality', instructions: 'Check follow-up ordering.' }],
        },
      })
    );
  });
  it('does not show a fabricated default on load failure', async () => {
    execute.mockResolvedValue({ success: false });
    render(<WorkspaceReviewersDialog workspaceId="workspace-a" onClose={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load');
    expect(screen.queryByDisplayValue('Song')).toBeNull();
  });
  it('ignores an old workspace response after the dialog is replaced', async () => {
    let resolveOld!: (value: unknown) => void;
    execute.mockReturnValueOnce(
      new Promise(resolve => {
        resolveOld = resolve;
      })
    );
    const { rerender } = render(
      <WorkspaceReviewersDialog key="a" workspaceId="workspace-a" onClose={jest.fn()} />
    );
    execute.mockResolvedValue({
      success: true,
      data: {
        configuration: {
          ...configuration,
          workspaceId: 'workspace-b',
          reviewers: [{ id: 'qa', name: 'Second', instructions: '' }],
          defaultReviewerId: 'qa',
        },
      },
    });
    rerender(<WorkspaceReviewersDialog key="b" workspaceId="workspace-b" onClose={jest.fn()} />);
    await screen.findByDisplayValue('Second');
    resolveOld({ success: true, data: { configuration } });
    await waitFor(() => expect(screen.queryByDisplayValue('Song')).toBeNull());
  });
});
