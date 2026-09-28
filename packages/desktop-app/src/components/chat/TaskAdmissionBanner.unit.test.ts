import { resolveTaskAdmissionBannerState } from './taskAdmissionBannerState';

describe('resolveTaskAdmissionBannerState', () => {
  const defaults = {
    queued: false,
    paused: false,
    awaitingClarification: false,
    blockedForCapacity: false,
    blockedForResource: false,
  };

  it('hides the legacy completion release reason even when admission still says paused', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'paused',
        taskStatus: 'active',
        taskPaused: true,
        pauseReason: 'respond_to_user completed',
      })
    ).toEqual({ visible: false, title: '' });
  });

  it('shows interrupted work as paused', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'interrupted',
      })
    ).toEqual({
      visible: true,
      title: 'Task paused',
      description: 'This task was interrupted. Send a message here to continue.',
      kind: 'paused',
    });
  });

  it('makes an interrupted task with a service reason actionable', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'interrupted',
        pauseReason: 'Service error',
      })
    ).toEqual({
      visible: true,
      title: 'Task paused',
      description: 'Service error. Send a message here to continue.',
      kind: 'paused',
    });
  });

  it('hides an agent-recorded pause without a system interruption', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        paused: true,
        pausedBy: 'Mike',
        pauseReason: 'Waiting for manager review',
      })
    ).toEqual({ visible: false, title: '' });
  });

  it.each(['paused', 'interrupted', 'stopped', 'cancelled'])(
    'hides a paused task-record banner after execution is %s',
    status => {
      expect(
        resolveTaskAdmissionBannerState({
          ...defaults,
          executionStatus: status,
          taskStatus: 'paused',
          taskPaused: true,
          paused: true,
        })
      ).toEqual({ visible: false, title: '' });
    }
  );

  it('hides delegated pauses without a system interruption', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        paused: true,
        pauseReason: 'Waiting for manager review',
      })
    ).toEqual({ visible: false, title: '' });
  });

  it('hides a paused execution without task metadata', () => {
    expect(resolveTaskAdmissionBannerState({ ...defaults, executionStatus: 'paused' })).toEqual({
      visible: false,
      title: '',
    });
  });

  it('hides active recovery', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'resuming',
        queued: true,
      })
    ).toEqual({ visible: false, title: '' });
  });

  it('preserves the existing capacity admission message', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'queued',
        queued: true,
        blockedForCapacity: true,
      }).title
    ).toBe('Waiting for an employee task slot');
  });

  it('shows a retry wait after a previous run failed', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'queued',
        queued: true,
        retryingAfterFailure: true,
      })
    ).toEqual({
      visible: true,
      title: 'Task waiting to continue',
      description: 'A previous attempt ran into an issue. Send a message here to continue.',
      kind: 'retrying',
    });
  });

  it('does not call a later run an unstarted task', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'queued',
        queued: true,
        hasPreviousRun: true,
      })
    ).toEqual({
      visible: true,
      title: 'Task waiting to continue',
      description: 'This task has already started. Send a message here to continue.',
      kind: 'continuing',
    });
  });

  it('never calls an earlier run unstarted when capacity is blocked', () => {
    const state = resolveTaskAdmissionBannerState({
      ...defaults,
      executionStatus: 'queued',
      queued: true,
      hasPreviousRun: true,
      blockedForCapacity: true,
    });
    expect(state.title).toBe('Task waiting to continue');
    expect(state.description).not.toBe('This task has not started yet.');
  });

  it('shows admission for an AI-initiated queued task', () => {
    expect(
      resolveTaskAdmissionBannerState({ ...defaults, executionStatus: 'queued', queued: true })
    ).toEqual({
      visible: true,
      title: 'Queued for employee runtime admission',
      description: 'This task has not started yet.',
      kind: 'queued',
    });
  });

  it('hides a requested pause even if admission still looks queued', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'queued',
        queued: true,
        paused: true,
      })
    ).toEqual({ visible: false, title: '' });
  });

  it('stays hidden for ordinary running work', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'running',
      }).visible
    ).toBe(false);
  });

  it('hides stale admission state after the execution is running', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'running',
        queued: true,
      }).visible
    ).toBe(false);
  });

  it('hides a stale paused state while the session is active', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'running',
        paused: true,
        pauseReason: 'Stale pause reason',
      }).visible
    ).toBe(false);
  });

  it.each(['completed', 'failed', 'cancelled', 'stopped'])('hides terminal status %s', status => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: status,
        queued: true,
      }).visible
    ).toBe(false);
  });

  it.each(['completed', 'failed', 'cancelled'])(
    'hides stale paused admission state after the task is %s',
    taskStatus => {
      expect(
        resolveTaskAdmissionBannerState({
          ...defaults,
          executionStatus: 'interrupted',
          taskStatus,
          taskPaused: true,
          paused: true,
          pauseReason: 'Stale pause reason',
        }).visible
      ).toBe(false);
    }
  );

  it('hides clarification waits even when durable admission state is queued', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'queued',
        queued: true,
        awaitingClarification: true,
      }).visible
    ).toBe(false);
  });
});
