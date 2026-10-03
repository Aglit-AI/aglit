import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { TaskProjectSettingsCard } from './TaskProjectSettingsCard';

jest.mock('../../hooks/useTasks', () => ({
  useTasks: jest.fn(),
  useUpdateTask: jest.fn(),
}));

const useTasks = jest.requireMock('../../hooks/useTasks').useTasks as jest.Mock;
const useUpdateTask = jest.requireMock('../../hooks/useTasks').useUpdateTask as jest.Mock;
const mutateAsync = jest.fn();

const projects = [{ id: 'project-1', name: 'Operations', projectColor: '#27A6B1' }];

const renderCard = () =>
  render(
    <TaskProjectSettingsCard
      taskId="task-1"
      sessionId="session-1"
      agentId="agent-1"
      deviceId="device-1"
      workspaceId="workspace-1"
    />
  );

describe('TaskProjectSettingsCard', () => {
  beforeEach(() => {
    useTasks.mockReset();
    useUpdateTask.mockReset();
    mutateAsync.mockReset().mockResolvedValue(undefined);
    useUpdateTask.mockReturnValue({ mutateAsync });
    useTasks.mockReturnValue({
      data: [
        { id: 'task-1', name: 'Task', kind: 'task', parentTaskId: null },
        { ...projects[0], kind: 'project' },
      ],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
    });
  });

  it('updates local task association using the canonical parent ID', async () => {
    renderCard();

    fireEvent.change(screen.getByRole('combobox', { name: 'Task Project' }), {
      target: { value: 'project-1' },
    });

    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({
        taskId: 'task-1',
        updates: { parentTaskId: 'project-1' },
      })
    );
  });

  it('saves a custom header icon through the scoped task update', async () => {
    renderCard();
    fireEvent.change(screen.getByRole('combobox',{name:'Header icon'}),{target:{value:'meeting'}});
    await waitFor(()=>expect(mutateAsync).toHaveBeenCalledWith({taskId:'task-1',updates:{icon:'meeting'}}));
  });

  it('keeps delegated task association read-only', () => {
    useTasks.mockReturnValue({
      data: [
        {
          id: 'task-1',
          name: 'Task',
          kind: 'task',
          parentTaskId: 'project-1',
          delegatedExecution: {},
        },
        { ...projects[0], kind: 'project' },
      ],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
    });
    renderCard();

    expect(screen.queryByRole('combobox', { name: 'Task Project' })).not.toBeInTheDocument();
    expect(screen.getByText('Operations')).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('clears a local Project with the canonical null update', async () => {
    useTasks.mockReturnValue({
      data: [
        { id: 'task-1', name: 'Task', kind: 'task', parentTaskId: 'project-1' },
        { ...projects[0], kind: 'project' },
      ],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
    });
    renderCard();
    fireEvent.change(screen.getByRole('combobox', { name: 'Task Project' }), {
      target: { value: '' },
    });
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({
        taskId: 'task-1',
        updates: { parentTaskId: null },
      })
    );
  });

  it('keeps Project failures distinct from an ordinary parent and allows retry', () => {
    const refetch = jest.fn();
    useTasks.mockImplementation((options: { kind?: string }) =>
      options.kind === 'project'
        ? { data: [], isLoading: false, error: new Error('Unavailable'), refetch }
        : {
            data: [{ id: 'task-1', name: 'Task', kind: 'task', parentTaskId: 'project-1' }],
            isLoading: false,
            error: null,
            refetch: jest.fn(),
          }
    );
    renderCard();
    expect(screen.getByText('Project unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Parent task unavailable here')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('reads from the shared scoped task query', () => {
    renderCard();
    expect(useTasks).toHaveBeenCalledWith({
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
      agentId: 'agent-1',
      enabled: true,
    });
  });

  it('does not mutate the default device when a provided workspace lacks its device', () => {
    render(
      <TaskProjectSettingsCard
        taskId="task-1"
        sessionId="session-1"
        agentId="agent-1"
        workspaceId="workspace-1"
      />
    );
    expect(screen.queryByRole('combobox', { name: 'Task Project' })).not.toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('offers retry when the scoped read fails', () => {
    const refetch = jest.fn();
    useTasks.mockReturnValue({
      data: [],
      isLoading: false,
      error: new Error('Unavailable'),
      refetch,
    });
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('does not label an unknown ordinary parent as a Project', () => {
    useTasks.mockReturnValue({
      data: [{ id: 'task-1', name: 'Task', kind: 'task', parentTaskId: 'ordinary-task' }],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
    });
    renderCard();
    expect(screen.getByText('Parent task')).toBeInTheDocument();
    expect(screen.getByText('Parent task unavailable here')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Task Project' })).not.toBeInTheDocument();
  });

  it('names a known ordinary parent without presenting Project actions', () => {
    useTasks.mockReturnValue({
      data: [
        { id: 'task-1', name: 'Task', kind: 'task', parentTaskId: 'ordinary-task' },
        { id: 'ordinary-task', name: 'Parent work', kind: 'task' },
      ],
      isLoading: false,
      error: null,
      refetch: jest.fn(),
    });
    renderCard();
    expect(screen.getByText('Parent task')).toBeInTheDocument();
    expect(screen.getByText('Parent work')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Task Project' })).not.toBeInTheDocument();
  });
});
