import { filterDrainBlockingToolExecutions } from './runtime-drain-accounting';

const execution = (action: string, toolName = 'p1_system') => ({
  toolExecutionId: `${toolName}:${action}`,
  sessionId: 'session-1',
  toolName,
  action,
  startedAt: 1,
});

describe('runtime drain accounting', () => {
  it.each(['request_clarification', 'respond_to_user', 'wait_for_message'])(
    'does not retain an obsolete generation for durable user wait action %s',
    action => {
      expect(filterDrainBlockingToolExecutions([execution(action)])).toEqual([]);
    }
  );

  it('keeps ordinary in-flight tools drain-blocking', () => {
    const terminal = execution('type', 'p1_terminal');

    expect(filterDrainBlockingToolExecutions([terminal])).toEqual([terminal]);
  });
});
