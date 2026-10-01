import { fireEvent, render, screen } from '@testing-library/react';

import { TaskTriggerSettingsCard } from './TaskTriggerSettingsCard';

jest.mock('@tanstack/react-query', () => ({
  useQuery: jest.fn(),
}));

jest.mock('../../hooks/useToolsAPI', () => ({
  executeTool: jest.fn(),
}));
jest.mock('../../hooks/useTaskQueryIdentity', () => ({
  useTaskQueryIdentity: jest.fn(),
}));

const useQuery = jest.requireMock('@tanstack/react-query').useQuery as jest.Mock;
const executeTool = jest.requireMock('../../hooks/useToolsAPI').executeTool as jest.Mock;
const useTaskQueryIdentity = jest.requireMock('../../hooks/useTaskQueryIdentity')
  .useTaskQueryIdentity as jest.Mock;

describe('TaskTriggerSettingsCard', () => {
  beforeEach(() => {
    useQuery.mockReset();
    executeTool.mockReset();
    useTaskQueryIdentity.mockReset().mockReturnValue({ key: '["local-device",0]', ready: true });
  });

  it('waits for authenticated identity and partitions trigger reads by that identity', () => {
    useQuery.mockReturnValue({ data: null });
    useTaskQueryIdentity.mockReturnValue({ key: '[null,2]', ready: false });
    const card = render(
      <TaskTriggerSettingsCard taskId="task-1" sessionId="session-1" agentId="agent-1" />
    );
    expect(useQuery.mock.calls[0][0].enabled).toBe(false);
    expect(executeTool).not.toHaveBeenCalled();
    useTaskQueryIdentity.mockReturnValue({ key: '["user@example.com",3]', ready: true });
    card.rerender(
      <TaskTriggerSettingsCard taskId="task-1" sessionId="session-1" agentId="agent-1" />
    );
    const readyQuery = useQuery.mock.calls[1][0];
    expect(readyQuery.enabled).toBe(true);
    expect(readyQuery.queryKey).toContain('["user@example.com",3]');
    expect(readyQuery.queryKey).not.toEqual(useQuery.mock.calls[0][0].queryKey);
  });

  it('opens trigger details without starting the linked task', () => {
    useQuery.mockReturnValue({
      data: {
        name: 'Daily Standup',
        status: 'active',
        sequenceMessage: 'Review yesterday’s work and preserve each task’s history.',
        nextRunAt: '2026-10-01T16:00:00.000Z',
        triggers: [
          {
            type: 'time',
            frequency: 'daily',
            timeOfDay: '09:00',
            timezone: 'America/Los_Angeles',
          },
        ],
      },
    });

    render(
      <TaskTriggerSettingsCard
        taskId="standup-task"
        sessionId="standup-session"
        agentId="manager-agent"
      />
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View task triggers' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Daily at 09:00 America/Los_Angeles');
    expect(screen.getByRole('dialog')).toHaveTextContent('2026-10-01T16:00:00.000Z');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Review yesterday’s work and preserve each task’s history.'
    );
    expect(executeTool).not.toHaveBeenCalled();
  });

  it('reads the exact scheduled sequence message from the task', async () => {
    useQuery.mockReturnValue({ data: null });
    executeTool.mockResolvedValue({
      success: true,
      data: {
        task: {
          name: 'Daily Standup',
          status: 'active',
          trigger: [{ type: 'time', frequency: 'daily' }],
          sequence: {
            tool: { config: { arguments: { message: 'Review exact persisted work.' } } },
          },
        },
      },
    });
    render(
      <TaskTriggerSettingsCard
        taskId="standup-task"
        sessionId="standup-session"
        agentId="manager-agent"
      />
    );
    const query = useQuery.mock.calls[0][0];
    expect((await query.queryFn()).sequenceMessage).toBe('Review exact persisted work.');
  });

  it('does not present draft triggers as active', () => {
    useQuery.mockReturnValue({
      data: {
        name: 'Daily Standup',
        status: 'draft',
        triggers: [{ type: 'time', frequency: 'daily' }],
      },
    });

    render(
      <TaskTriggerSettingsCard
        taskId="draft-task"
        sessionId="draft-session"
        agentId="manager-agent"
      />
    );

    expect(screen.queryByRole('button', { name: 'View task triggers' })).not.toBeInTheDocument();
  });

  it('shows an absent sequence message without inventing instructions', () => {
    useQuery.mockReturnValue({
      data: {
        name: 'Weekly Retro',
        status: 'active',
        nextRunAt: null,
        sequenceMessage: null,
        triggers: [
          {
            type: 'time',
            frequency: 'weekly',
            daysOfWeek: [5],
            timeOfDay: '16:00',
            timezone: 'America/Los_Angeles',
          },
        ],
      },
    });
    render(
      <TaskTriggerSettingsCard
        taskId="retro-task"
        sessionId="retro-session"
        agentId="manager-agent"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'View task triggers' }));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Weekly on Fri at 16:00 America/Los_Angeles'
    );
    expect(screen.getByRole('dialog')).toHaveTextContent('Next run: Not scheduled');
    expect(screen.getByRole('dialog')).toHaveTextContent('No chat message is configured');
    expect(executeTool).not.toHaveBeenCalled();
  });
});
