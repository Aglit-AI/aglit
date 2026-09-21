import { fireEvent, render, screen } from '@testing-library/react';

import { TaskAdmissionBanner } from './TaskAdmissionBanner';

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  useQuery: () => ({
    isLoading: false,
    data: {
      task: {},
      durableState: { status: 'waiting', wait_reason: 'max_concurrency' },
      activeTasks: [{ taskId: 'other-task', name: 'Existing employee work', state: 'running' }],
      activeProviderCount: 1,
      maxConcurrentProviders: 1,
    },
  }),
}));

jest.mock('../../hooks/useToolsAPI', () => ({
  executeTool: jest.fn(),
}));

describe('TaskAdmissionBanner', () => {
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
