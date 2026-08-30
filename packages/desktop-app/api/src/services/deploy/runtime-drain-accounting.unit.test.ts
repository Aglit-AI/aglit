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
  it('keeps ordinary system actions blocking until their execution unregisters', () => {
    const activeExecution = execution('release_provider');
    expect(filterDrainBlockingToolExecutions([activeExecution])).toEqual([activeExecution]);
  });

  it.each(['request_clarification', 'respond_to_user'])(
    'does not retain a generation for durable user-input handoff %s',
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
          execution('respond_to_user'),
          terminal,
        ],
      })
    ).toBe(0);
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

  it('does not retain a generation for a dispatched terminal input command', () => {
    expect(filterDrainBlockingToolExecutions([execution('type', 'p1_terminal')])).toEqual([]);
  });

  it('keeps terminal ownership actions drain-blocking', () => {
    const terminal = execution('open', 'p1_terminal');

    expect(filterDrainBlockingToolExecutions([terminal])).toEqual([terminal]);
  });
});
