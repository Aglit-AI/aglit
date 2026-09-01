import type { ToolExecutionRecord } from '@aglit-ai/types';

import { resolveTaskIdentityFromToolExecutions } from './chat-task-identity';

describe('legacy chat task identity projection', () => {
  it('recovers the public ticket from a successful historical task result', () => {
    const execution = {
      toolName: 'p1_task',
      arguments: {
        action: 'update',
        taskId: 'task-legacy',
      },
      fullToolData: {
        response: {
          _meta: {
            result: {
              success: true,
              action: 'update',
              task: {
                id: 'task-legacy',
                ticketId: 'AGLE-2101',
                ticketNumber: 2101,
              },
            },
          },
        },
      },
    } as unknown as ToolExecutionRecord;

    expect(resolveTaskIdentityFromToolExecutions([execution])).toEqual({
      taskId: 'task-legacy',
      ticketId: 'AGLE-2101',
      ticketNumber: 2101,
    });
  });

  it('does not bind a chat to tasks that were only searched or inspected', () => {
    const execution = {
      toolName: 'p1_task',
      arguments: { action: 'get', taskId: 'task-unrelated' },
      result: {
        task: { id: 'task-unrelated', ticketId: 'AGLE-9999' },
      },
    } as unknown as ToolExecutionRecord;

    expect(resolveTaskIdentityFromToolExecutions([execution])).toEqual({});
  });
});