import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { isUnfinishedTaskSummary } from './taskStatus';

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
      recentPreviewLatestKind: 'task_definition',
      task: {
        id: 'task-1',
        status: 'active',
        trigger: [],
      },
    },
    ...overrides,
  }) as P1ChatConversationSummary;

describe('task carryover status', () => {
  it('reports active tasks with unresolved todos as unfinished', () => {
    expect(
      isUnfinishedTaskSummary(
        makeSummary({
          sessionContext: {
            taskId: 'task-1',
            status: 'active',
            recentPreviewLatestKind: 'task_definition',
            todoSummary: {
              total: 2,
              pending: 1,
              completed: 1,
              cancelled: 0,
              unresolved: 1,
              allResolved: false,
            },
            task: {
              id: 'task-1',
              status: 'active',
              trigger: [],
            },
          },
        })
      )
    ).toBe(true);
  });

  it('does not carry over completed tasks after final response', () => {
    expect(
      isUnfinishedTaskSummary(
        makeSummary({
          status: 'completed',
          sessionContext: {
            taskId: 'task-1',
            status: 'completed',
            recentPreviewLatestKind: 'respond_to_user',
            todoSummary: {
              total: 1,
              pending: 0,
              completed: 1,
              cancelled: 0,
              unresolved: 0,
              allResolved: true,
              unresolvedIds: [],
            },
            task: {
              id: 'task-1',
              status: 'completed',
              trigger: [],
            },
          },
        })
      )
    ).toBe(false);
  });
});
