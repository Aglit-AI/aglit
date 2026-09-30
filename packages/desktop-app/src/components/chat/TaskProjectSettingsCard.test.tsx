import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { TaskProjectSettingsCard } from './TaskProjectSettingsCard';

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn().mockResolvedValue(undefined) }),
  useQuery: jest.fn(),
}));

jest.mock('../../hooks/useToolsAPI', () => ({
  executeTool: jest.fn(),
}));

const useQuery = jest.requireMock('@tanstack/react-query').useQuery as jest.Mock;
const executeTool = jest.requireMock('../../hooks/useToolsAPI').executeTool as jest.Mock;

const projects = [{ id: 'project-1', name: 'Operations', projectColor: '#27A6B1' }];

const renderCard = () =>
  render(
    <TaskProjectSettingsCard
      taskId="task-1"
      sessionId="session-1"
      agentId="agent-1"
      workspaceId="workspace-1"
    />
  );

describe('TaskProjectSettingsCard', () => {
  beforeEach(() => {
    useQuery.mockReset();
    executeTool.mockReset();
    useQuery.mockImplementation(({ queryKey }: { queryKey: string[] }) =>
      queryKey[0] === 'chat-task-project'
        ? {
            data: {
              id: 'task-1',
              name: 'Task',
              kind: 'task',
              parentTaskId: null,
              projectColor: null,
              delegated: false,
            },
            isLoading: false,
          }
        : { data: projects, isLoading: false }
    );
  });

  it('updates local task association using the canonical parent ID', async () => {
    executeTool.mockResolvedValue({ success: true });
    renderCard();

    fireEvent.change(screen.getByRole('combobox', { name: 'Task Project' }), {
      target: { value: 'project-1' },
    });

    await waitFor(() =>
      expect(executeTool).toHaveBeenCalledWith(
        expect.objectContaining({
          toolName: 'p1_task',
          args: { action: 'update', taskId: 'task-1', parentTaskId: 'project-1' },
        })
      )
    );
  });

  it('keeps delegated task association read-only', () => {
    useQuery.mockImplementation(({ queryKey }: { queryKey: string[] }) =>
      queryKey[0] === 'chat-task-project'
        ? {
            data: {
              id: 'task-1',
              name: 'Task',
              kind: 'task',
              parentTaskId: 'project-1',
              projectColor: null,
              delegated: true,
            },
            isLoading: false,
          }
        : { data: projects, isLoading: false }
    );
    renderCard();

    expect(screen.queryByRole('combobox', { name: 'Task Project' })).not.toBeInTheDocument();
    expect(screen.getByText('Operations')).toBeInTheDocument();
    expect(executeTool).not.toHaveBeenCalled();
  });
});
