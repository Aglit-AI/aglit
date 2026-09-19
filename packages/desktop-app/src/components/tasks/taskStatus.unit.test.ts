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
    expect(getTaskStatusBucket(makeSummary())).toBe('active');
  });

  it('treats a failed task graph node as blocked even when the task is active', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'task-1',
            status: 'active',
            recentPreviewLatestKind: 'task_definition',
            task: {
              id: 'task-1',
              status: 'active',
              sequence: {
                nodes: [
                  { id: 'start', status: 'succeeded' },
                  { id: 'run-chat', status: 'failed' },
                ],
              },
            },
          },
        })
      )
    ).toBe('paused');
  });

  it('keeps a task with unresolved todos in progress even after a final user response preview', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'task-1',
            status: 'active',
            recentPreviewLatestKind: 'respond_to_user',
            todoSummary: {
              total: 2,
              pending: 1,
              inProgress: 0,
              processing: 0,
              completed: 1,
              cancelled: 0,
              unresolved: 1,
              allResolved: false,
              unresolvedIds: ['todo-2'],
            },
            task: {
              id: 'task-1',
              status: 'active',
              trigger: [],
            },
          },
        })
      )
    ).toBe('active');
  });

  it('keeps a started draft task out of backlog even when the run status is missing', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            recentPreviewLatestKind: 'task_definition',
            task: {
              status: 'draft',
              lastRunAt: '2026-06-24T04:44:20.785Z',
            },
          },
        })
      )
    ).toBe('active');
  });

  it('uses latest running task run status before draft task metadata', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            recentPreviewLatestKind: 'task_definition',
            task: {
              status: 'draft',
              latestRunStatus: 'running',
            },
          },
        })
      )
    ).toBe('active');
  });

  it('keeps a task with incomplete total todo count in progress even when pending counts are missing', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'completed',
          sessionContext: {
            taskId: 'task-1',
            status: 'completed',
            recentPreviewLatestKind: 'respond_to_user',
            todoSummary: {
              total: 4,
              completed: 2,
              cancelled: 0,
              allResolved: true,
            },
            task: {
              id: 'task-1',
              status: 'completed',
              trigger: [],
            },
          },
        })
      )
    ).toBe('active');
  });

  it('uses loaded conversation todos over stale completed summary metadata', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'completed',
          sessionContext: {
            taskId: 'task-1',
            status: 'completed',
            recentPreviewLatestKind: 'respond_to_user',
            task: { id: 'task-1', status: 'completed', trigger: [] },
          },
        }),
        {
          conversationContext: {
            todoSummary: {
              total: 10,
              completed: 3,
              cancelled: 0,
              pending: 7,
              allResolved: false,
            },
          },
        }
      )
    ).toBe('active');
  });

  it('treats a resolved final user handoff as completed despite stale active lifecycle metadata', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'task-1',
            status: 'active',
            recentPreviewLatestKind: 'respond_to_user',
            todoSummary: {
              total: 2,
              pending: 0,
              inProgress: 0,
              processing: 0,
              completed: 2,
              cancelled: 0,
              unresolved: 0,
              allResolved: true,
              unresolvedIds: [],
            },
            task: {
              id: 'task-1',
              status: 'active',
              trigger: [],
            },
          },
        })
      )
    ).toBe('completed');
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
            todoSummary: {
              total: 1,
              pending: 1,
              inProgress: 0,
              processing: 0,
              completed: 0,
              cancelled: 0,
              unresolved: 1,
              allResolved: false,
              unresolvedIds: ['todo-1'],
            },
            task: {
              id: 'task-1',
              status: 'active',
              trigger: [],
            },
          },
        })
      )
    ).toBe('active');
  });

  it('trusts completed task lifecycle metadata even when preview enrichment is stale', () => {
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
    ).toBe('completed');
  });

  it('keeps an explicitly resolved task completed after a historical tool error', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          hasErrors: true,
          status: 'active',
          sessionContext: {
            taskId: 'task-1',
            status: 'completed',
            recentPreviewLatestKind: 'respond_to_user',
            task: {
              id: 'task-1',
              status: 'completed',
              resolution: 'completed',
              trigger: [],
            },
          },
        })
      )
    ).toBe('completed');
  });

  it('treats completed task metadata as done after the agent responds to the user', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'task-1',
            status: 'completed',
            recentPreviewLatestKind: 'respond_to_user',
            task: {
              id: 'task-1',
              status: 'completed',
              trigger: [],
            },
          },
        })
      )
    ).toBe('completed');
  });

  it('keeps a clarification request in progress even when todos are resolved', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: 'active',
          sessionContext: {
            taskId: 'task-1',
            status: 'active',
            recentPreviewLatestKind: 'request_clarification',
            todoSummary: {
              total: 1,
              pending: 0,
              inProgress: 0,
              processing: 0,
              completed: 1,
              cancelled: 0,
              unresolved: 0,
              allResolved: true,
              unresolvedIds: [],
            },
            task: {
              id: 'task-1',
              status: 'active',
              trigger: [],
            },
          },
        })
      )
    ).toBe('active');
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
    ).toBe('draft');
  });

  it('places on-demand task definitions with empty triggers in backlog', () => {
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
    ).toBe('draft');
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
    ).toBe('draft');
  });

  it('keeps an approval-gated task in needs attention ahead of active lifecycle metadata', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          hasPendingApproval: true,
          sessionContext: {
            recentPreviewLatestKind: 'tool',
            task: { id: 'task-1', status: 'active', trigger: [] },
          },
        })
      )
    ).toBe('paused');
  });

  it('uses current quota failure evidence without classifying task instructions as quota failures', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          sessionContext: {
            recentPreviewFirstMessage: 'Improve the rate limit error display',
            recentPreviewLatestKind: 'tool',
            task: { id: 'task-1', status: 'active', trigger: [] },
          },
        })
      )
    ).toBe('active');

    expect(
      getTaskStatusBucket(
        makeSummary({
          sessionContext: {
            recentPreviewLatestKind: 'tool',
            recentPreviewLatestMessage: 'Provider quota exceeded; limit resets tomorrow.',
            task: { id: 'task-1', status: 'active', trigger: [] },
          },
        })
      )
    ).toBe('paused');
  });

  it('places a current final-response timeout update in needs attention', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          sessionContext: {
            recentPreviewFirstMessage: 'Validate the stream input path',
            recentPreviewLatestKind: 'tool',
            recentPreviewLatestMessage: 'Timed out waiting for final response.',
            task: { id: 'task-1', status: 'active', trigger: [] },
          },
        })
      )
    ).toBe('paused');
  });

  it('keeps records without active, blocked, or completion evidence out of in progress', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          status: undefined,
          sessionContext: {},
        })
      )
    ).toBe('draft');
  });
});
