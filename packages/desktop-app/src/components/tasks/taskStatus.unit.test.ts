import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { getTaskStatusBucket } from './taskStatus';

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

describe('getTaskStatusBucket', () => {
  it('treats an active task definition as in progress on the first status update', () => {
    expect(getTaskStatusBucket(makeSummary())).toBe('in-progress');
  });

  it('treats a task with a final user response as done even when the task record is still active', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'task-1',
            status: 'active',
            recentPreviewLatestKind: 'respond_to_user',
            task: {
              id: 'task-1',
              status: 'active',
              trigger: [],
            },
          },
        })
      )
    ).toBe('done');
  });

  it('keeps an active task in progress even if stale completion metadata is present', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          completedAt: '2026-06-20T20:10:00.000Z',
          sessionContext: {
            taskId: 'task-1',
            status: 'active',
            completedAt: '2026-06-20T20:10:00.000Z',
            recentPreviewLatestKind: 'task_definition',
            task: {
              id: 'task-1',
              status: 'active',
              trigger: [],
            },
          },
        })
      )
    ).toBe('in-progress');
  });

  it('treats a completed task record as done even when the summary status is still active', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'task-1',
            status: 'completed',
            recentPreviewLatestKind: 'task_definition',
            task: {
              id: 'task-1',
              status: 'completed',
              trigger: [],
            },
          },
        })
      )
    ).toBe('done');
  });

  it('keeps draft task definitions in not started', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'task-1',
            status: 'draft',
            recentPreviewLatestKind: 'draft_task',
            task: {
              id: 'task-1',
              status: 'draft',
              trigger: [],
            },
          },
        })
      )
    ).toBe('not-started');
  });

  it('places on-demand task definitions with empty triggers in recurring templates', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'aglit-computer-setup-on-demand',
            status: 'pending',
            recentPreviewLatestKind: 'task_definition',
            isOnDemand: true,
            isRecurring: true,
            runMode: 'on_demand',
            task: {
              id: 'aglit-computer-setup-on-demand',
              status: 'pending',
              trigger: [],
              categories: ['aglit', 'on-demand', 'setup'],
            },
          },
        })
      )
    ).toBe('recurring');
  });

  it('recognizes on-demand task definitions from their category metadata', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'aglit-smoke-test-on-demand',
            status: 'active',
            recentPreviewLatestKind: 'task_definition',
            task: {
              id: 'aglit-smoke-test-on-demand',
              status: 'active',
              trigger: [],
              categories: ['aglit', 'on-demand', 'testing'],
            },
          },
        })
      )
    ).toBe('recurring');
  });
});
