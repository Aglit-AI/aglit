import { fireEvent, render, screen } from '@testing-library/react';

import { TaskAdmissionBanner } from './TaskAdmissionBanner';

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  useQuery: jest.fn(() => ({
    isLoading: false,
    data: {
      task: {},
      durableState: { status: 'waiting', wait_reason: 'max_concurrency' },
      activeTasks: [{ taskId: 'other-task', name: 'Existing employee work', state: 'running' }],
      activeProviderCount: 1,
      maxConcurrentProviders: 1,
    },
  })),
}));

jest.mock('../../hooks/useToolsAPI', () => ({
  executeTool: jest.fn(),
}));

describe('TaskAdmissionBanner', () => {
  it('hides paused tasks in the chat even when the execution is interrupted', () => {
    const { useQuery } = jest.requireMock('@tanstack/react-query');
    useQuery.mockReturnValueOnce({
      isLoading: false,
      data: {
        task: { status: 'paused' },
        durableState: { status: 'paused', wait_reason: 'user_stop' },
        activeTasks: [],
      },
    });

    render(
      <TaskAdmissionBanner
        taskId="paused-task"
        sessionId="session-id"
        agentId="employee-agent"
        executionStatus="interrupted"
      />
    );

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
  });

  it('keeps admission details behind the Review action', () => {
    render(
      <TaskAdmissionBanner
        taskId="queued-task"
        sessionId="session-id"
        agentId="employee-agent"
        executionStatus="queued"
      />
    );

    expect(screen.getByText('Waiting for an employee task slot')).toBeInTheDocument();
    expect(screen.queryByText('This task has not started yet.')).not.toBeInTheDocument();
    expect(screen.queryByText('Currently working on')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Review' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('This task has not started yet.')).toBeInTheDocument();
    expect(screen.getByText('Currently working on')).toBeInTheDocument();
    expect(screen.getByText('Existing employee work')).toBeInTheDocument();
  });
});
