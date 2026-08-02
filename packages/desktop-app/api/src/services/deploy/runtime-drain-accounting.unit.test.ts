import {
  countDrainBlockingToolExecutions,
  filterDrainBlockingToolExecutions,
} from './runtime-drain-accounting';

const execution = (action: string, toolName = 'p1_system') => ({
  toolExecutionId: `${toolName}:${action}`,
  sessionId: 'session-1',
  toolName,
  action,
  startedAt: 1,
});

describe('runtime drain accounting', () => {
  it.each(['respond_to_user', 'release_provider'])(
    'keeps system handoff action %s blocking until its execution unregisters',
    action => {
      const activeExecution = execution(action);
      expect(filterDrainBlockingToolExecutions([activeExecution])).toEqual([activeExecution]);
    }
  );

  it.each(['request_clarification', 'wait_for_message'])(
    'does not retain a generation for durable handoff %s',
    action => {
      expect(filterDrainBlockingToolExecutions([execution(action)])).toEqual([]);
    }
  );

  it('reconciles legacy aggregate counts from execution details', () => {
    const terminal = execution('type', 'p1_terminal');
    expect(
      countDrainBlockingToolExecutions({
        activeToolExecutions: 5,
        activeToolExecutionDetails: [
          execution('request_clarification'),
          execution('request_clarification'),
          terminal,
        ],
      })
    ).toBe(1);
  });

  it('preserves the aggregate count when a legacy runtime omits details', () => {
    expect(countDrainBlockingToolExecutions({ activeToolExecutions: 3 })).toBe(3);
  });

  it('preserves the aggregate count when reported details are incomplete', () => {
    expect(
      countDrainBlockingToolExecutions({
        activeToolExecutions: 1,
        activeToolExecutionDetails: [],
      })
    ).toBe(1);
  });

  it('keeps ordinary in-flight tools drain-blocking', () => {
    const terminal = execution('type', 'p1_terminal');

    expect(filterDrainBlockingToolExecutions([terminal])).toEqual([terminal]);
  });
});
