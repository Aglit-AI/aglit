import {
  buildTaskProgressContentEventKey,
  resolveTaskProgressCheckpoint,
} from './task-progress-update-contract';

describe('task progress content fingerprint', () => {
  it('deduplicates cosmetic variations of the same update within one interval', () => {
    const first = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      interval: 1,
      body: 'Consolidated Desktop Stream Input is still running.',
    });
    const repeated = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      interval: 1,
      body: '  consolidated   desktop stream input IS STILL RUNNING.  ',
    });

    expect(repeated).toBe(first);
  });

  it('suppresses matching static text in later progress intervals', () => {
    const first = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      interval: 1,
      body: 'Still validating the physical iPhone acceptance gate.',
    });
    const later = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      interval: 2,
      body: 'Still validating the physical iPhone acceptance gate.',
    });

    expect(later).toBe(first);
  });

  it('allows a materially different progress update for the same run', () => {
    const waiting = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      interval: 1,
      body: 'Waiting for the physical iPhone validation gate.',
    });
    const validated = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      interval: 1,
      body: 'Physical iPhone validation passed; deployment is starting.',
    });

    expect(validated).not.toBe(waiting);
  });

  it('does not suppress matching text from a later run', () => {
    const firstRun = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-1',
      interval: 1,
      body: 'Validating the current acceptance gate.',
    });
    const laterRun = buildTaskProgressContentEventKey({
      taskId: 'task-1',
      runId: 'run-2',
      interval: 1,
      body: 'Validating the current acceptance gate.',
    });

    expect(laterRun).not.toBe(firstRun);
  });
});

describe('task progress run resolution', () => {
  const originalInterval = process.env.AGLIT_TASK_PROGRESS_UPDATE_INTERVAL_MS;

  beforeEach(() => {
    process.env.AGLIT_TASK_PROGRESS_UPDATE_INTERVAL_MS = '1000';
  });

  afterAll(() => {
    if (originalInterval === undefined) {
      delete process.env.AGLIT_TASK_PROGRESS_UPDATE_INTERVAL_MS;
    } else {
      process.env.AGLIT_TASK_PROGRESS_UPDATE_INTERVAL_MS = originalInterval;
    }
  });

  it('falls back to the active session run when workflow context names a finished run', async () => {
    const runtime = {
      get: jest.fn().mockResolvedValue({
        id: 'finished-run',
        taskId: 'task-1',
        state: 'succeeded',
        startedAt: 1000,
      }),
      getActiveBySessionId: jest.fn().mockResolvedValue({
        id: 'active-run',
        taskId: 'task-1',
        state: 'running',
        startedAt: 2000,
      }),
      getEvent: jest.fn().mockResolvedValue(null),
    };

    await expect(
      resolveTaskProgressCheckpoint(
        runtime as never,
        {
          sessionId: 'session-1',
          metadata: { taskId: 'task-1', taskRunId: 'finished-run' },
        } as never,
        4000
      )
    ).resolves.toMatchObject({ taskId: 'task-1', runId: 'active-run', interval: 2 });
    expect(runtime.getActiveBySessionId).toHaveBeenCalledWith('session-1');
  });

  it('rejects an active session run belonging to another task', async () => {
    const runtime = {
      get: jest.fn().mockResolvedValue(null),
      getActiveBySessionId: jest.fn().mockResolvedValue({
        id: 'other-run',
        taskId: 'task-2',
        state: 'running',
        startedAt: 2000,
      }),
      getEvent: jest.fn(),
    };

    await expect(
      resolveTaskProgressCheckpoint(
        runtime as never,
        {
          sessionId: 'session-1',
          metadata: { taskId: 'task-1', taskRunId: 'missing-run' },
        } as never,
        4000
      )
    ).resolves.toBeNull();
    expect(runtime.getEvent).not.toHaveBeenCalled();
  });
});

describe('first task speak notification', () => {
  const makeRuntime = (delivered = false) => ({
    get: jest
      .fn()
      .mockResolvedValue({ id: 'run-1', taskId: 'task-1', state: 'running', startedAt: 1000 }),
    getEvent: jest.fn(async (key: string) =>
      delivered && key.endsWith(':0') ? { type: 'delivered' } : null
    ),
  });
  const context = { metadata: { taskId: 'task-1', taskRunId: 'run-1' } };
  it('notifies on first speak before the progress interval', async () => {
    await expect(
      resolveTaskProgressCheckpoint(makeRuntime() as never, context as never, 1100, true)
    ).resolves.toMatchObject({ interval: 0, eventKey: 'task-progress:task-1:run-1:0' });
  });
  it('does not require early speech through the progress hint path', async () => {
    await expect(
      resolveTaskProgressCheckpoint(makeRuntime() as never, context as never, 1100)
    ).resolves.toBeNull();
  });
  it('does not announce a delivered start again after restart', async () => {
    await expect(
      resolveTaskProgressCheckpoint(makeRuntime(true) as never, context as never, 1100, true)
    ).resolves.toBeNull();
  });
  it('still announces the first speak when work started over an interval ago', async () => {
    await expect(
      resolveTaskProgressCheckpoint(makeRuntime() as never, context as never, 1000000, true)
    ).resolves.toMatchObject({ interval: 0 });
  });
});
