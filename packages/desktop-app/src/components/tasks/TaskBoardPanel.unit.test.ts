import fs from 'node:fs';
import path from 'node:path';

import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { getTaskPriority, getTaskTodoProgress, isTaskRunActive } from './taskMetadata';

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

describe('getTaskTodoProgress', () => {
  it('counts cancelled todos as resolved for terminal task progress', () => {
    expect(
      getTaskTodoProgress(
        makeSummary({
          status: 'completed',
          sessionContext: {
            taskId: 'task-completed-with-cancellations',
            status: 'completed',
            todoSummary: {
              total: 4,
              pending: 0,
              inProgress: 0,
              processing: 0,
              completed: 1,
              cancelled: 3,
              allResolved: true,
              unresolvedIds: [],
            },
            task: { id: 'task-completed-with-cancellations', status: 'completed' },
          },
        })
      )
    ).toEqual({ completed: 4, total: 4, percent: 100 });
  });
});

describe('TaskBoardPanel approval scope', () => {
  it('passes the task summary owner rather than the selected employee', () => {
    const source = fs.readFileSync(path.join(__dirname, 'TaskBoardPanel.tsx'), 'utf8');
    expect(source).toMatch(
      /approvePendingToolRequest\(\{\s*toolExecutionId,\s*agentId: summary\.agentId,\s*sessionId: summary\.id/
    );
  });
});
