import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { getTaskAttentionReason, getTaskStatusBucket, isCompletedTaskSummary } from './taskStatus';

type TaskSummaryOverrides = Partial<Omit<P1ChatConversationSummary, 'sessionContext'>> & {
  completedAt?: string;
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
  it.each(['pending', 'running', 'failed'])(
    'keeps accepted completion ahead of historical %s run and unresolved todos',
    latestRunStatus => {
      const summary = makeSummary({
        status: 'active',
        hasErrors: true,
        sessionContext: {
          recentPreviewLatestKind: 'task_definition',
          todoSummary: { total: 2, completed: 1, pending: 1, allResolved: false },
          task: {
            status: 'completed',
            resolution: 'completed',
            attentionReason: null,
            latestRunStatus,
            blockedByTaskIds: ['old-dependency'],
          },
        },
      });
      expect(getTaskStatusBucket(summary)).toBe('completed');
      expect(isCompletedTaskSummary(summary)).toBe(true);
    }
  );

  it('keeps an explicitly reopened task active despite historical completion evidence', () => {
    const summary = makeSummary({
      status: 'completed',
      sessionContext: {
        status: 'completed',
        recentPreviewLatestKind: 'respond_to_user',
        task: { status: 'active', resolution: 'completed', latestRunStatus: 'running' },
      },
    });
    expect(getTaskStatusBucket(summary)).toBe('active');
    expect(isCompletedTaskSummary(summary)).toBe(false);
  });

  it('does not accept a manager task from employee completion and resolved todos alone', () => {
    const summary = makeSummary({
      status: 'completed',
      sessionContext: {
        recentPreviewLatestKind: 'respond_to_user',
        todoSummary: { total: 2, completed: 2, allResolved: true },
        task: { status: 'active', latestRunStatus: 'succeeded' },
      },
    });
    expect(getTaskStatusBucket(summary)).toBe('draft');
    expect(isCompletedTaskSummary(summary)).toBe(false);
  });

  it('shows a persisted acceptance gap as Needs attention while the task runs', () => {
    const summary = makeSummary({
      sessionContext: {
        task: {
          status: 'active',
          latestRunStatus: 'running',
          attentionReason: ' Owner: attach proof ',
        },
      },
    });
    expect(getTaskStatusBucket(summary)).toBe('paused');
    expect(getTaskAttentionReason(summary)).toBe('Owner: attach proof');
    const finished = makeSummary({
      sessionContext: {
        task: { status: 'completed', resolution: 'completed', attentionReason: null },
      },
    });
    expect(getTaskStatusBucket(finished)).toBe('completed');
    expect(getTaskAttentionReason(finished)).toBeNull();
    expect(
      getTaskAttentionReason(
        makeSummary({
          sessionContext: { attentionReason: 'Stale gap', task: { attentionReason: null } },
        })
      )
    ).toBeNull();
  });
  it('keeps an enabled task without an execution in backlog', () => {
    expect(getTaskStatusBucket(makeSummary())).toBe('draft');
  });

  it('does not count a queued execution as running work', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          sessionContext: {
            recentPreviewLatestKind: 'task_definition',
            task: { id: 'task-1', status: 'active', latestRunStatus: 'pending' },
          },
        })
      )
    ).toBe('draft');
  });

  it('preserves an explicit pause even without an execution', () => {
    expect(
      getTaskStatusBucket(
        makeSummary({
          sessionContext: {
            recentPreviewLatestKind: 'task_definition',
            task: { id: 'task-1', status: 'paused' },
          },
        })
      )
    ).toBe('paused');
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

  it('does not classify unresolved todos alone as execution', () => {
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
    ).toBe('draft');
  });

  it('does not treat a historical run as currently in progress', () => {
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
    ).toBe('draft');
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

  it('preserves canonical completion despite incomplete historical todo counts', () => {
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
    ).toBe('completed');
  });

  it('preserves canonical completion despite loaded historical conversation todos', () => {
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
    ).toBe('completed');
  });

  it('does not accept an active canonical task from a resolved final user handoff', () => {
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
    ).toBe('draft');
  });

  it('does not classify an enabled task with stale completion metadata as execution', () => {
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
    ).toBe('draft');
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

  it('does not treat clarification metadata as an active execution', () => {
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
    ).toBe('draft');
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
    ).toBe('draft');

    expect(
      getTaskStatusBucket(
        makeSummary({
          hasErrors: true,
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
          hasErrors: true,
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
