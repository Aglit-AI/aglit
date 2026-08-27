import { describe, expect, it } from '@jest/globals';

import { readPersistedTaskTitle, resolveSessionTaskId } from '../utils/persistedTaskTitle';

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
});