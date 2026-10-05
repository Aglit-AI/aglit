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
  it('shows the full not-started banner for a task with a chat and no runs', () => {
    const { useQuery } = jest.requireMock('@tanstack/react-query');
    useQuery.mockReturnValueOnce({
      isLoading: false,
      data: { task: { status: 'draft' }, hasRun: false, durableState: {}, activeTasks: [] },
    });
    render(
      <TaskAdmissionBanner taskId="draft-task" sessionId="reserved-chat" agentId="root-agent" />
    );
    expect(screen.getByText('Task has not started yet')).toBeInTheDocument();
    expect(screen.getByText('Send a message here to start this task.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument();
  });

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

  it('hides a user stop with stale active task metadata and shows a later system interruption', () => {
    const { useQuery } = jest.requireMock('@tanstack/react-query');
    const data = { task: { status: 'active' }, durableState: {}, activeTasks: [] };
    useQuery.mockReturnValueOnce({ isLoading: false, data });
    const props = {
      taskId: 'stopped-task',
      sessionId: 'session-id',
      agentId: 'employee-agent',
      executionStatus: 'interrupted',
    };
    const view = render(<TaskAdmissionBanner {...props} userStopped />);
    expect(screen.queryByText('Task paused')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();

    useQuery.mockReturnValueOnce({ isLoading: false, data });
    view.rerender(<TaskAdmissionBanner {...props} userStopped={false} />);
    expect(screen.getByText('Task paused')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument();
  });

  it('shows a retry wait when an earlier run failed', () => {
    const { useQuery } = jest.requireMock('@tanstack/react-query');
    useQuery.mockReturnValueOnce({
      isLoading: false,
      data: {
        task: { status: 'active' },
        durableState: { status: 'waiting' },
        retryingAfterFailure: true,
        activeTasks: [],
      },
    });

    render(
      <TaskAdmissionBanner
        taskId="retry-task"
        sessionId="session-id"
        agentId="employee-agent"
        executionStatus="queued"
      />
    );

    expect(screen.getByText('Task waiting to continue')).toBeInTheDocument();
    expect(screen.queryByText('This task has not started yet.')).not.toBeInTheDocument();
  });

  it('reads live ownership for one continuing run and hides stale waiting admission', async () => {
    const { useQuery } = jest.requireMock('@tanstack/react-query');
    const { executeTool } = jest.requireMock('../../hooks/useToolsAPI');
    executeTool
      .mockResolvedValueOnce({ data: { task: { status: 'active' } } })
      .mockResolvedValueOnce({
        data: {
          runs: [
            {
              id: 'continuing-run',
              status: 'running',
              startedAt: '2026-09-30T07:07:20Z',
              chatSessionId: 'existing-session',
            },
          ],
        },
      })
      .mockResolvedValueOnce({ data: { tasks: [] } })
      .mockResolvedValueOnce({
        data: {
          durable_state: { status: 'waiting', wait_reason: null },
          activity: {
            status: 'available',
            session_id: 'existing-session',
            provider_owner_present: true,
            messages: [],
            tools: [],
          },
        },
      });
    useQuery.mockReturnValueOnce({ isLoading: true });
    const props = {
      taskId: 'continuing-task',
      sessionId: 'existing-session',
      agentId: 'employee-agent',
      executionStatus: 'queued',
    };
    const view = render(<TaskAdmissionBanner {...props} />);
    const data = await useQuery.mock.calls[useQuery.mock.calls.length - 1][0].queryFn();
    expect(data.hasPreviousRun).toBe(false);
    expect(data.hasStartedRun).toBe(true);
    expect(data.providerOwnerPresent).toBe(true);
    useQuery.mockReturnValueOnce({ isLoading: false, data });
    view.rerender(<TaskAdmissionBanner {...props} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText('Waiting to start')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
    executeTool.mockReset();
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

    expect(screen.getByText('Waiting for employee availability')).toBeInTheDocument();
    expect(screen.getByText('The employee will start this task when ready.')).toBeInTheDocument();
    expect(screen.queryByText('Currently working on')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Review' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByText('The employee will start this task when ready.')).toHaveLength(2);
    expect(screen.getByText('Currently working on')).toBeInTheDocument();
    expect(screen.getByText('Existing employee work')).toBeInTheDocument();
  });
});
