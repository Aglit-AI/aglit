import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { getTaskPriority, isTaskRunActive } from './taskMetadata';

type TaskSummaryOverrides = Partial<Omit<P1ChatConversationSummary, 'sessionContext'>> & {
  sessionContext?: Record<string, unknown>;
};

const makeSummary = (overrides: TaskSummaryOverrides = {}): P1ChatConversationSummary =>
  ({
    id: 'task-1',
    agentId: 'aglit-agle-agent',
    agentName: 'Agle',
    title: 'Fix live stream status',
    lastActivity: '2026-06-20T20:00:00.000Z',
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    hasPendingApproval: false,
    preview: '',
    status: 'active',
    sessionContext: {
      taskId: 'task-1',
      status: 'active',
      task: {
        id: 'task-1',
        status: 'active',
      },
    },
    ...overrides,
  }) as P1ChatConversationSummary;

describe('getTaskPriority', () => {
  it('reads p0, p1, and p2 priority metadata from task context', () => {
    expect(
      getTaskPriority(
        makeSummary({
          sessionContext: {
            priority: 'P0',
            task: { priority: 'p2' },
          },
        })
      )
    ).toBe('p0');
    expect(
      getTaskPriority(
        makeSummary({
          sessionContext: {
            task: { priority: 1 },
          },
        })
      )
    ).toBe('p1');
    expect(
      getTaskPriority(
        makeSummary({
          sessionContext: {
            taskPriority: '2',
          },
        })
      )
    ).toBe('p2');
  });

  it('ignores unsupported priority values', () => {
    expect(
      getTaskPriority(
        makeSummary({
          sessionContext: {
            priority: 'urgent',
            task: { priority: 5 },
          },
        })
      )
    ).toBeNull();
  });
});

describe('isTaskRunActive', () => {
  it('recognizes live run state nested on the task definition', () => {
    expect(
      isTaskRunActive(
        makeSummary({
          sessionContext: {
            task: { status: 'active', latestRunStatus: 'running' },
          },
        })
      )
    ).toBe(true);
  });

  it('does not treat an active durable task with a finished run as currently running', () => {
    expect(
      isTaskRunActive(
        makeSummary({
          sessionContext: {
            task: { status: 'active', latestRunStatus: 'succeeded' },
          },
        })
      )
    ).toBe(false);
  });
});
