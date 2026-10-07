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
  it.each([0, 37.5, 100])(
    'shows only canonical %s percent on compact cards',
    percentageComplete => {
      render(
        <TaskChecklistProgress
          compact
          summary={makeSummary({
            task: {
              percentageComplete,
              progress: { completed: 2, total: 5, implementation: { percentageComplete: 20 } },
            },
            todoSummary: { total: 4, completed: 4 },
          })}
        />
      );
      expect(screen.getByText(`${percentageComplete}%`)).toBeTruthy();
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe(
        String(percentageComplete)
      );
      expect(screen.queryByText(/Checklist:|Implementation:|unavailable/)).toBeNull();
    }
  );

  it.each([undefined, null, -1, 101, NaN, Infinity, '50'])(
    'omits compact unknown or invalid progress %s',
    percentageComplete => {
      const view = render(
        <TaskChecklistProgress
          compact
          loading
          summary={makeSummary({
            task: { percentageComplete },
            todoSummary: { total: 4, completed: 4 },
          })}
        />
      );
      expect(view.container.textContent).toBe('');
      expect(screen.queryByRole('progressbar')).toBeNull();
    }
  );
  it('does not infer a percentage from a running task', () => {
    render(
      <TaskChecklistProgress
        summary={makeSummary({ task: { status: 'active', latestRunStatus: 'running' } })}
      />
    );
    expect(screen.getByText('Progress unavailable')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('distinguishes loading from unavailable acceptance scope', () => {
    const summary = makeSummary({ todoSummary: { total: 0 } });
    const view = render(<TaskChecklistProgress summary={summary} loading />);
    expect(screen.getByText('Loading progress')).toBeTruthy();
    view.rerender(<TaskChecklistProgress summary={summary} />);
    expect(screen.getByText('Progress unavailable')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('preserves canonical null despite completed status and mutable resolved counts', () => {
    render(
      <TaskChecklistProgress
        summary={makeSummary({
          todoSummary: { total: 5, completed: 5 },
          task: { status: 'completed', percentageComplete: null },
        })}
        conversation={{
          sessionContext: { todoSummary: { total: 4, completed: 2, cancelled: 2 } },
        }}
      />
    );
    expect(screen.getByText('Progress unavailable')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it.each([0, 37.5, 100])(
    'keeps canonical %s percent visible during refresh',
    percentageComplete => {
      render(
        <TaskChecklistProgress
          summary={makeSummary({
            task: {
              percentageComplete,
              todoSummary: { total: 3, completed: 3 },
              progress: { completed: null, total: null },
            },
          })}
          loading
        />
      );
      expect(screen.queryByText('Loading progress')).toBeNull();
      const bar = screen.getByRole('progressbar', { name: 'Acceptance progress' });
      expect(bar.getAttribute('aria-valuenow')).toBe(String(percentageComplete));
      expect(bar.getAttribute('aria-valuemax')).toBe('100');
      expect(screen.getByText(`${percentageComplete}% complete`)).toBeTruthy();
    }
  );
  it.each([undefined, -1, 101, NaN, Infinity, '50'])(
    'does not render invalid or absent canonical percentage %s',
    percentageComplete => {
      render(<TaskChecklistProgress summary={makeSummary({ task: { percentageComplete } })} />);
      expect(screen.getByText('Progress unavailable')).toBeTruthy();
      expect(screen.queryByRole('progressbar')).toBeNull();
    }
  );
  it('shows frozen original counts and separate evidence stages', () => {
    render(
      <TaskChecklistProgress
        summary={makeSummary({
          task: {
            percentageComplete: 40,
            todoSummary: { total: 2, completed: 2, cancelled: 0 },
            progress: {
              completed: 2,
              total: 5,
              basis: 'original_acceptance_todos',
              implementation: { percentageComplete: 40 },
              review: { percentageComplete: 20 },
              deployment: { percentageComplete: null },
              asOf: '2026-10-03T01:00:00Z',
              sourceAsOf: '2026-10-02T23:00:00Z',
            },
          },
        })}
      />
    );
    expect(screen.getByText('2/5 · 40% implemented')).toBeTruthy();
    const stages = screen.getByText('Implementation: 40% · Review: 20% · Deployment: unavailable');
    expect(stages.title).toContain('Evidence: 2026-10-02T23:00:00Z');
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');
  });

  it('preserves unknown project delivery while showing known implementation separately', () => {
    render(
      <TaskChecklistProgress
        loading
        summary={makeSummary({
          task: {
            kind: 'project',
            percentageComplete: null,
            progress: {
              basis: 'accepted_canonical_deliverables',
              reason: 'original_delivery_scope_unavailable',
              implementation: { percentageComplete: 75 },
              review: { percentageComplete: null },
              deployment: { percentageComplete: null },
            },
          },
        })}
      />
    );
    expect(screen.getByText('Progress unavailable')).toBeTruthy();
    expect(screen.queryByText('Loading progress')).toBeNull();
    expect(screen.getByText('Original delivery scope unavailable')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(
      screen.getByText('Implementation: 75% · Review: unavailable · Deployment: unavailable').title
    ).toContain('Original delivery scope unavailable');
  });

  it('labels manager-accepted project delivery without inferring deployment', () => {
    render(
      <TaskChecklistProgress
        summary={makeSummary({
          task: {
            kind: 'project',
            percentageComplete: 50,
            progress: { completed: 1, total: 2, basis: 'accepted_canonical_deliverables' },
          },
        })}
      />
    );
    expect(screen.getByText('1/2 · 50% delivered')).toBeTruthy();
    expect(
      screen.getByText(
        'Implementation: unavailable · Review: unavailable · Deployment: unavailable'
      )
    ).toBeTruthy();
  });
});
