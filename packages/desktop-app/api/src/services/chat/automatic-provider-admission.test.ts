import {
  AutomaticProviderAdmissionController,
  deduplicateAutomaticProviderOwnerships,
  getAutomaticProviderConcurrencyLimit,
} from './automatic-provider-admission';

describe('AutomaticProviderAdmissionController', () => {
  it('deduplicates ownership conflicts but counts every resident tree toward the cap', () => {
    const controller = new AutomaticProviderAdmissionController();
    const activeOwnerships = [
      { sessionIds: ['session-a'], taskIds: ['AGLE-1259'] },
      { sessionIds: ['duplicate-session-a'], taskIds: ['agle-1259'] },
      { sessionIds: ['session-b'], taskIds: ['AGLE-1293'] },
    ];

    expect(deduplicateAutomaticProviderOwnerships(activeOwnerships)).toHaveLength(2);
    const accepted = controller.reserve({
      reservationId: 'candidate-c',
      ownership: { sessionIds: ['session-c'], taskIds: ['AGLE-1282'] },
      activeOwnerships,
      maxConcurrent: 4,
    });
    expect(accepted.accepted).toBe(true);

    const capped = controller.reserve({
      reservationId: 'candidate-d',
      ownership: { sessionIds: ['session-d'], taskIds: ['AGLE-1300'] },
      activeOwnerships,
      maxConcurrent: 4,
    });
    expect(capped).toMatchObject({
      accepted: false,
      activeCount: 4,
      reason: 'max_concurrency',
    });
  });

  it('keeps ownership reserved without double-counting once its provider is live', () => {
    const controller = new AutomaticProviderAdmissionController();
    const first = controller.reserve({
      reservationId: 'first',
      ownership: { sessionIds: ['session-a'], taskIds: ['AGLE-1259'] },
      activeOwnerships: [],
      maxConcurrent: 2,
    });
    expect(first.accepted).toBe(true);

    const second = controller.reserve({
      reservationId: 'second',
      ownership: { sessionIds: ['session-b'], taskIds: ['AGLE-1293'] },
      activeOwnerships: [{ sessionIds: ['session-a'], taskIds: ['AGLE-1259'] }],
      maxConcurrent: 2,
    });
    expect(second).toMatchObject({ accepted: true, activeCount: 1 });
  });

  it('admits five task providers without counting an interactive root session', () => {
    const controller = new AutomaticProviderAdmissionController();
    const activeOwnerships = [
      { sessionIds: ['interactive-root'] },
      ...Array.from({ length: 4 }, (_, index) => ({
        sessionIds: [`task-session-${index}`],
        taskIds: [`AGLE-${index}`],
      })),
    ];

    expect(
      controller.reserve({
        reservationId: 'fifth-task',
        ownership: { sessionIds: ['task-session-5'], taskIds: ['AGLE-5'] },
        activeOwnerships,
        capacityScope: 'task',
        maxConcurrent: 5,
      })
    ).toMatchObject({ accepted: true, activeCount: 4 });

    expect(
      controller.reserve({
        reservationId: 'sixth-task',
        ownership: { sessionIds: ['task-session-6'], taskIds: ['AGLE-6'] },
        activeOwnerships: [
          ...activeOwnerships,
          { sessionIds: ['task-session-5'], taskIds: ['AGLE-5'] },
        ],
        capacityScope: 'task',
        maxConcurrent: 5,
      })
    ).toMatchObject({ accepted: false, activeCount: 5, reason: 'max_concurrency' });
  });

  it('rejects overlapping task ownership even when session ids differ', () => {
    const controller = new AutomaticProviderAdmissionController();
    expect(
      controller.reserve({
        reservationId: 'duplicate-task',
        ownership: { sessionIds: ['new-session'], taskIds: ['task:AGLE-1293'] },
        activeOwnerships: [{ sessionIds: ['existing-session'], taskIds: ['AGLE-1293'] }],
        maxConcurrent: 3,
      })
    ).toMatchObject({ accepted: false, reason: 'already_active' });
  });

  it('does not let P0 recovery exceed the hard provider capacity', () => {
    const controller = new AutomaticProviderAdmissionController();
    expect(
      controller.reserve({
        reservationId: 'p0-recovery',
        ownership: { sessionIds: ['p0-session'], taskIds: ['AGLE-P0'], priority: 'p0' },
        activeOwnerships: Array.from({ length: 5 }, (_, index) => ({
          sessionIds: [`active-${index}`],
          taskIds: [`AGLE-${index}`],
        })),
        maxConcurrent: 5,
      })
    ).toMatchObject({ accepted: false, activeCount: 5, reason: 'max_concurrency' });
  });

  it('admits an explicit user message when background employee capacity is full', () => {
    const controller = new AutomaticProviderAdmissionController();
    const result = controller.reserve({
      reservationId: 'interactive-follow-up',
      ownership: { sessionIds: ['selected-chat'], taskIds: ['AGLE-1301'] },
      activeOwnerships: Array.from({ length: 3 }, (_, index) => ({
        sessionIds: [`background-${index}`],
        taskIds: [`et-${String(index).padStart(40, '0')}`],
      })),
      maxConcurrent: 3,
      interactiveUserMessage: true,
    });
    expect(result).toMatchObject({ accepted: true, activeCount: 3 });
  });

  it('does not duplicate an existing provider for an explicit user message', () => {
    const controller = new AutomaticProviderAdmissionController();
    expect(
      controller.reserve({
        reservationId: 'interactive-duplicate',
        ownership: { sessionIds: ['selected-chat'], taskIds: ['AGLE-1301'] },
        activeOwnerships: [{ sessionIds: ['selected-chat'], taskIds: ['AGLE-1301'] }],
        maxConcurrent: 1,
        interactiveUserMessage: true,
      })
    ).toMatchObject({ accepted: false, reason: 'already_active' });
  });

  it('serializes scheduler and recovery starts before either provider registers', () => {
    const controller = new AutomaticProviderAdmissionController();
    const scheduler = controller.reserve({
      reservationId: 'scheduler:c0245dbe',
      ownership: { sessionIds: ['c0245dbe'], taskIds: ['AGLE-1354'] },
      activeOwnerships: [],
      maxConcurrent: 3,
    });
    expect(scheduler.accepted).toBe(true);

    expect(
      controller.reserve({
        reservationId: 'recovery:c0245dbe',
        ownership: { sessionIds: ['c0245dbe'], taskIds: ['AGLE-1354'] },
        activeOwnerships: [],
        maxConcurrent: 3,
      })
    ).toMatchObject({ accepted: false, reason: 'already_active' });

    if (!scheduler.accepted) throw new Error('Expected scheduler reservation');
    scheduler.reservation.release();
    expect(
      controller.reserve({
        reservationId: 'recovery:c0245dbe:retry',
        ownership: { sessionIds: ['c0245dbe'], taskIds: ['AGLE-1354'] },
        activeOwnerships: [],
        maxConcurrent: 3,
      }).accepted
    ).toBe(true);
  });

  it('releases a reservation idempotently', () => {
    const controller = new AutomaticProviderAdmissionController();
    const first = controller.reserve({
      reservationId: 'first',
      ownership: { sessionIds: ['session-a'] },
      activeOwnerships: [],
      maxConcurrent: 1,
    });
    expect(first.accepted).toBe(true);
    if (!first.accepted) throw new Error('Expected reservation');
    first.reservation.release();
    first.reservation.release();
    expect(
      controller.reserve({
        reservationId: 'second',
        ownership: { sessionIds: ['session-b'] },
        activeOwnerships: [],
        maxConcurrent: 1,
      }).accepted
    ).toBe(true);
  });

  it('uses the shared automatic-provider limit before legacy task limits', () => {
    expect(
      getAutomaticProviderConcurrencyLimit({
        AGLIT_MAX_AUTOMATIC_PROVIDER_RUNS: '4',
        AGLIT_MAX_SCHEDULED_TASK_RUNS: '2',
      })
    ).toBe(4);
    expect(getAutomaticProviderConcurrencyLimit({ AGLIT_MAX_TASK_CONCURRENCY: '5' })).toBe(5);
    expect(getAutomaticProviderConcurrencyLimit({})).toBe(3);
  });
});
