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
      description: 'This task is paused and can continue when an employee runtime is available.',
      kind: 'paused',
    });
  });

  it('shows who sent the pause before the recorded reason', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        paused: true,
        pausedBy: 'Mike',
        pauseReason: 'Waiting for manager review',
      })
    ).toEqual({
      visible: true,
      title: 'Task paused',
      description: 'Paused by Mike. Waiting for manager review',
      kind: 'paused',
    });
  });

  it.each(['stopped', 'cancelled'])('shows a task-record pause after execution is %s', status => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: status,
        taskPaused: true,
      })
    ).toEqual({
      visible: true,
      title: 'Task paused',
      description: 'This task is paused and can continue when an employee runtime is available.',
      kind: 'paused',
    });
  });

  it('shows the recorded pause reason for delegated work', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        paused: true,
        pauseReason: 'Waiting for manager review',
      })
    ).toEqual({
      visible: true,
      title: 'Task paused',
      description: 'Waiting for manager review',
      kind: 'paused',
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
