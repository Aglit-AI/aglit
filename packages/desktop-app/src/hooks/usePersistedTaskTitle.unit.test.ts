import { describe, expect, it } from '@jest/globals';

import {
  readPersistedTaskPresentationMetadata,
  readPersistedTaskTitle,
  resolveTaskPresentationLookupId,
  resolveSessionTaskId,
} from '../utils/persistedTaskTitle';

describe('persisted task title hydration', () => {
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

  it('falls back to the chat session id for legacy task presentation lookup', () => {
    expect(
      resolveTaskPresentationLookupId({
        taskId: null,
        sessionId: 'legacy-chat-session',
      })
    ).toBe('legacy-chat-session');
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
