import { describe, expect, it } from '@jest/globals';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import { resolveToolReason } from './toolReason';

const createExecution = (actionLabel: string, toolReason: string): ToolExecutionRecord =>
  ({
    toolName: 'p1_task',
    presentation: {
      resolvedToolId: 'p1_task',
      displayName: 'Task',
      actionLabel,
    },
    result: { _meta: { toolReason } },
  }) as unknown as ToolExecutionRecord;

describe('resolveToolReason canonical action labels', () => {
  it.each([
    ['Task Create', 'Creating an item'],
    ['Task Continuation Check', 'Continue'],
  ])('prefers the branded canonical action label %s over reason %s', (actionLabel, toolReason) => {
    expect(resolveToolReason(createExecution(actionLabel, toolReason))).toBe(actionLabel);
  });

  it('keeps a more descriptive backend reason when it does not match the action label', () => {
    const execution = {
      ...createExecution('View', 'Inspect production chat'),
      toolName: 'p1_browser',
      presentation: {
        resolvedToolId: 'p1_browser',
        displayName: 'Browser',
        actionLabel: 'View',
      },
    } as ToolExecutionRecord;

    expect(resolveToolReason(execution)).toBe('Inspect production chat');
  });
});
