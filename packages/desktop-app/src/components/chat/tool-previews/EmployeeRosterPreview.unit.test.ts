import { readEmployeeRosterEntries, readEmployeeWorkloadSummary } from './EmployeeRosterPreview';

describe('EmployeeRosterPreview', () => {
  it('derives manager-facing totals from the full workload counts', () => {
    expect(
      readEmployeeWorkloadSummary({
        capacity: {
          status: 'available',
          active_count: 1,
          queued_count: 2,
          paused_count: 22,
          tasks: [{ name: 'Bounded task sample' }],
        },
      })
    ).toEqual({ active: 1, queued: 2, paused: 22, total: 25 });
  });

  it('includes teammate workload details in the roster entries', () => {
    const teammate = {
      name: 'Eglit',
      description: 'Implements delegated product work.',
      capacity: {
        status: 'available',
        active_count: 1,
        queued_count: 0,
        paused_count: 22,
        tasks: [{ name: 'Keep wait preview visible', runs: [{ state: 'running' }] }],
      },
    };

    expect(readEmployeeRosterEntries({ employees: [], teammates: [teammate] })).toEqual([
      { employee: teammate, relationship: 'Teammate' },
    ]);
  });
});
