import {
  resolveTaskAdmissionBannerState,
  resolveTaskAdmissionRunActivity,
} from './taskAdmissionBannerState';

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

  it.each(['interrupted', 'queued'])(
    'hides a user stop before task polling catches up (%s)',
    executionStatus => {
      expect(
        resolveTaskAdmissionBannerState({
          ...defaults,
          executionStatus,
          taskStatus: 'active',
          queued: true,
          userStopped: true,
        })
      ).toEqual({ visible: false, title: '' });
    }
  );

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
    ).toBe('Waiting for employee availability');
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
      description: 'A previous attempt ran into an issue. This task is queued to retry.',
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
      description: 'This task has already started. This task is queued to continue.',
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
      title: 'Waiting to start',
      description: 'The employee will start this task when ready.',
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

describe('task admission live activity', () => {
  const activity = {
    status: 'available',
    session_id: 'existing-session',
    provider_owner_present: true,
    messages: [{ role: 'assistant', text: 'Reviewing the changes.' }],
    tools: [{ tool_name: 'p1_file' }],
  };

  it('recognizes an already-started single continuing run', () => {
    const evidence = resolveTaskAdmissionRunActivity({
      activity,
      runSessionId: 'existing-session',
      sessionId: 'existing-session',
    });
    expect(evidence).toEqual({ providerOwnerPresent: true, hasStartedRun: true });
    expect(
      resolveTaskAdmissionBannerState({
        queued: true,
        paused: false,
        awaitingClarification: false,
        blockedForCapacity: false,
        blockedForResource: false,
        executionStatus: 'queued',
        ...evidence,
      }).visible
    ).toBe(false);
  });

  it('keeps prior same-run activity when the provider is waiting to resume', () => {
    const evidence = resolveTaskAdmissionRunActivity({
      activity: { ...activity, provider_owner_present: false },
      runSessionId: 'existing-session',
      sessionId: 'existing-session',
    });
    expect(evidence).toEqual({ providerOwnerPresent: false, hasStartedRun: true });
    expect(
      resolveTaskAdmissionBannerState({
        queued: true,
        paused: false,
        awaitingClarification: false,
        blockedForCapacity: false,
        blockedForResource: false,
        executionStatus: 'queued',
        ...evidence,
      }).title
    ).toBe('Task waiting to continue');
  });

  it.each([
    { activity, runSessionId: 'other-run-session', sessionId: 'existing-session' },
    { activity, runSessionId: 'existing-session', sessionId: 'other-chat' },
    { activity: { ...activity, status: 'unavailable' }, runSessionId: 'existing-session' },
  ])('does not use unavailable or mismatched activity', input => {
    expect(resolveTaskAdmissionRunActivity(input)).toEqual({
      providerOwnerPresent: false,
      hasStartedRun: false,
    });
  });

  it('does not mistake a queued user message for employee work', () => {
    expect(
      resolveTaskAdmissionRunActivity({
        runSessionId: 'existing-session',
        activity: {
          status: 'available',
          session_id: 'existing-session',
          provider_owner_present: false,
          messages: [{ role: 'user' }],
          tools: [],
        },
      })
    ).toEqual({ providerOwnerPresent: false, hasStartedRun: false });
  });
});

describe('canonical task admission transitions', () => {
  const defaults = {
    queued: false,
    paused: false,
    awaitingClarification: false,
    blockedForCapacity: false,
    blockedForResource: false,
    taskStatus: 'active',
  };
  it('shows the effective scheduled start instead of asking for a message', () => {
    const result = resolveTaskAdmissionBannerState({
      ...defaults,
      hasRun: false,
      nextRunAt: '2026-10-06T16:30:00Z',
      scheduleTimezone: 'America/Los_Angeles',
    });
    expect(result.kind).toBe('scheduled');
    expect(result.description).toContain('Oct 6, 2026');
    expect(result.description).toContain('9:30 AM');
    expect(result.description).toContain('America/Los_Angeles');
  });
  it('moves from scheduled to admitted to running without asking for a message', () => {
    const scheduled = { ...defaults, nextRunAt: '2026-10-06T16:30:00Z', hasRun: false };
    expect(resolveTaskAdmissionBannerState(scheduled).kind).toBe('scheduled');
    const queued = { ...scheduled, queued: true, hasRun: true, executionStatus: 'queued' };
    expect(resolveTaskAdmissionBannerState(queued).kind).toBe('queued');
    expect(
      resolveTaskAdmissionBannerState({ ...queued, hasPreviousRun: true }).description
    ).not.toContain('Send a message');
    expect(resolveTaskAdmissionBannerState({ ...queued, executionStatus: 'running' }).visible).toBe(
      false
    );
  });
  it('reports failed admission even when a future run remains scheduled', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        hasRun: true,
        admissionState: 'failed',
        nextRunAt: '2026-10-06T16:30:00Z',
      })
    ).toMatchObject({ visible: true, title: 'Task could not start', kind: 'failed' });
  });
  it('keeps Stop and requested follow-up distinct from interruptions', () => {
    const stopped = { ...defaults, executionStatus: 'interrupted', userStopped: true };
    expect(resolveTaskAdmissionBannerState(stopped).visible).toBe(false);
    expect(
      resolveTaskAdmissionBannerState({
        ...stopped,
        userStopped: false,
        executionStatus: 'running',
      }).visible
    ).toBe(false);
    expect(resolveTaskAdmissionBannerState({ ...stopped, userStopped: false }).kind).toBe('paused');
  });
  it('does not infer a schedule from invalid or absent next-run data', () => {
    expect(resolveTaskAdmissionBannerState({ ...defaults, nextRunAt: 'invalid' }).visible).toBe(
      false
    );
    expect(resolveTaskAdmissionBannerState({ ...defaults, nextRunAt: null }).visible).toBe(false);
  });
  it.each(['running', 'resuming'])('hides stale admission failure during %s', executionStatus => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        admissionState: 'failed',
        latestRunStatus: 'failed',
        executionStatus,
      }).visible
    ).toBe(false);
  });
  it('uses an explicit UTC fallback when a scheduled timezone is unavailable', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        nextRunAt: '2026-10-06T16:30:00Z',
      }).description
    ).toContain('UTC');
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        nextRunAt: '2026-10-06T16:30:00Z',
        scheduleTimezone: 'invalid',
      }).description
    ).toBe('Next run: 2026-10-06T16:30:00.000Z.');
  });
  it('shows the next run after a recurring task finishes its prior run', () => {
    expect(
      resolveTaskAdmissionBannerState({
        ...defaults,
        executionStatus: 'completed',
        hasRun: true,
        nextRunAt: '2026-10-06T16:30:00Z',
      }).kind
    ).toBe('scheduled');
  });
  it('distinguishes a failed launch from an interruption while still honoring Stop', () => {
    const failure = { ...defaults, executionStatus: 'interrupted', admissionState: 'failed' };
    expect(resolveTaskAdmissionBannerState(failure).kind).toBe('failed');
    expect(resolveTaskAdmissionBannerState({ ...failure, userStopped: true }).visible).toBe(false);
  });
});
