import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { render, screen } from '@testing-library/react';

import { TaskCardDetails } from './TaskCardDetails';

const summary = (description?: string) =>
  ({
    id: 'task',
    agentId: 'agent',
    agentName: 'Agent',
    status: 'completed',
    lastActivity: '2026-10-01T00:00:00Z',
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    hasPendingApproval: false,
    title: 'Repair Tasks',
    preview: 'Generated monitor text',
    sessionContext: { task: { description } },
  }) as P1ChatConversationSummary;

describe('TaskCardDetails', () => {
  it('shows the persisted detail with normalized whitespace', () => {
    render(
      <TaskCardDetails
        summary={summary('Keep project grouping consistent.\n Preserve task history.')}
      />
    );
    expect(
      screen.getByText('Keep project grouping consistent. Preserve task history.')
    ).toBeTruthy();
    expect(screen.queryByText('Generated monitor text')).toBeNull();
  });

  it('omits missing details and duplicated titles without inventing a preview', () => {
    const { container, rerender } = render(<TaskCardDetails summary={summary()} />);
    expect(container.childElementCount).toBe(0);
    rerender(<TaskCardDetails summary={summary('Repair Tasks')} />);
    expect(container.childElementCount).toBe(0);
  });

  it('removes scheduler instruction lines from persisted detail', () => {
    render(
      <TaskCardDetails
        summary={summary(
          'BACKGROUND TASK EXECUTION: private scheduler instruction\nKeep task descriptions visible.'
        )}
      />
    );
    expect(screen.getByText('Keep task descriptions visible.')).toBeTruthy();
    expect(screen.queryByText(/private scheduler/)).toBeNull();
  });
});
