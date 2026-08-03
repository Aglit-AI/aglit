import { buildTaskProgressContentEventKey } from './task-progress-update-contract';

describe('task progress content fingerprint', () => {
  it('deduplicates cosmetic variations of the same update within a durable run', () => {
    const first = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      body: 'Consolidated Desktop Stream Input is still running.',
    });
    const repeated = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      body: '  consolidated   desktop stream input IS STILL RUNNING.  ',
    });

    expect(repeated).toBe(first);
  });

  it('allows a materially different progress update for the same run', () => {
    const waiting = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      body: 'Waiting for the physical iPhone validation gate.',
    });
    const validated = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      body: 'Physical iPhone validation passed; deployment is starting.',
    });

    expect(validated).not.toBe(waiting);
  });

  it('does not suppress matching text from a later run', () => {
    const firstRun = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      body: 'Validating the current acceptance gate.',
    });
    const laterRun = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-2',
      body: 'Validating the current acceptance gate.',
    });

    expect(laterRun).not.toBe(firstRun);
  });
});
