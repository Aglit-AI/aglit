import { readTaskScopedIdentifier } from './task-tool';

describe('readTaskScopedIdentifier', () => {
  it('accepts schema-defined camelCase task continuation identifiers', () => {
    expect(readTaskScopedIdentifier({ taskId: ' task-1 ' }, 'task_id', 'taskId')).toBe('task-1');
    expect(readTaskScopedIdentifier({ sessionId: ' session-1 ' }, 'session_id', 'sessionId')).toBe(
      'session-1'
    );
    expect(readTaskScopedIdentifier({ runId: ' run-1 ' }, 'run_id', 'runId')).toBe('run-1');
  });

  it('prefers canonical snake_case identifiers when both spellings are present', () => {
    expect(
      readTaskScopedIdentifier(
        { task_id: 'canonical-task', taskId: 'legacy-task' },
        'task_id',
        'taskId'
      )
    ).toBe('canonical-task');
  });
});
