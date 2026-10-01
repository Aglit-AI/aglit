import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { render, screen } from '@testing-library/react';

import { TaskChecklistProgress } from './TaskChecklistProgress';

const makeSummary = (sessionContext: Record<string, unknown>): P1ChatConversationSummary =>
  ({
    id: 'checklist-task',
    agentId: 'agent',
    agentName: 'Agent',
    status: 'completed',
    title: 'Task',
    lastActivity: '2026-10-01T00:00:00Z',
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    hasPendingApproval: false,
    sessionContext,
  }) as P1ChatConversationSummary;

describe('TaskChecklistProgress', () => {
  it('does not infer a percentage from a running task', () => {
    render(
      <TaskChecklistProgress
        summary={makeSummary({ task: { status: 'active', latestRunStatus: 'running' } })}
      />
    );
    expect(screen.getByText('Progress unavailable')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('distinguishes loading from an explicitly empty checklist', () => {
    const summary = makeSummary({ todoSummary: { total: 0 } });
    const view = render(<TaskChecklistProgress summary={summary} loading />);
    expect(screen.getByText('Loading progress')).toBeTruthy();
    view.rerender(<TaskChecklistProgress summary={summary} />);
    expect(screen.getByText('No checklist')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('uses fresher persisted conversation counts, including valid cancellations as resolved', () => {
    render(
      <TaskChecklistProgress
        summary={makeSummary({ todoSummary: { total: 5, completed: 1 } })}
        conversation={{
          sessionContext: { todoSummary: { total: 4, completed: 2, cancelled: 1, pending: 1 } },
        }}
      />
    );
    const bar = screen.getByRole('progressbar', { name: 'Checklist progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('3');
    expect(bar.getAttribute('aria-valuemax')).toBe('4');
    expect(bar.getAttribute('aria-valuetext')).toBe('3 of 4 todos resolved');
    expect(screen.getByText('3/4 resolved')).toBeTruthy();
  });

  it('keeps known progress visible during refresh and shows checklist completion from counts', () => {
    render(
      <TaskChecklistProgress
        summary={makeSummary({
          task: { status: 'active', todoSummary: { total: 3, completed: 3 } },
        })}
        loading
      />
    );
    expect(screen.queryByText('Loading progress')).toBeNull();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('3');
    expect(screen.getByText('3/3 resolved')).toBeTruthy();
  });
});
