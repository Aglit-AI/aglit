import { describe, expect, it } from '@jest/globals';

import {
  isMissingTaskPresentation,
  readPersistedTaskPresentationMetadata,
  readPersistedTaskTitle,
  resolveTaskPresentationLookupId,
  resolveSessionTaskId,
} from '../utils/persistedTaskTitle';

describe('persisted task title hydration', () => {
  it('treats only a missing task record as absent optional presentation', () => {
    expect(isMissingTaskPresentation('Task not found: deleted-task')).toBe(true);
    expect(isMissingTaskPresentation('Unauthorized')).toBe(false);
    expect(isMissingTaskPresentation('Forbidden: Task not found: hidden-task')).toBe(false);
    expect(isMissingTaskPresentation('Network error')).toBe(false);
  });
  it('reads the canonical task name before legacy title fields', () => {
    expect(
      readPersistedTaskTitle({
        name: 'Workspace task audit',
        title: 'Chat',
      })
    ).toBe('Workspace task audit');
  });

  it('resolves nested persisted task ids when the session field is absent', () => {
    expect(
      resolveSessionTaskId({
        taskId: null,
        sessionContext: {
          task: {
            id: 'task-123',
            title: 'Workspace task audit',
          },
        },
      })
    ).toBe('task-123');
  });

  it('resolves task ids embedded in canonical task-run session ids', () => {
    expect(
      resolveSessionTaskId({
        id: 'task-0d983494-8f17-462f-9de9-4449c4cef9c3-3481e3cb-3ad5-40e7-96b8-22fa6c1a3a05',
      })
    ).toBe('0d983494-8f17-462f-9de9-4449c4cef9c3');
  });

  it('does not request task metadata for an ordinary chat without a task binding', () => {
    expect(
      resolveTaskPresentationLookupId({
        taskId: null,
        sessionId: 'legacy-chat-session',
      })
    ).toBe('');
    expect(
      resolveTaskPresentationLookupId({
        sessionId: '5f41c946-d893-484b-a5c7-3deabe2854f8',
      })
    ).toBe('');
    expect(
      resolveTaskPresentationLookupId({
        sessionId: 'task-0d983494-8f17-462f-9de9-4449c4cef9c3-run',
      })
    ).toBe('0d983494-8f17-462f-9de9-4449c4cef9c3');
    expect(
      resolveTaskPresentationLookupId({
        taskId: 'task-123',
        sessionId: 'legacy-chat-session',
      })
    ).toBe('task-123');
  });

  it('reads the public ticket and normalized requester from the task record', () => {
    expect(
      readPersistedTaskPresentationMetadata({
        name: 'Create Validator',
        ticketId: 'TASK-44',
        requestedByEmail: 'Allen@Aglit.AI',
      })
    ).toEqual({
      title: 'Create Validator',
      ticketLabel: 'TASK-44',
      requestedByEmail: 'allen@aglit.ai',
    });
  });
});
