import { resolveTaskAdmissionBannerState } from './taskAdmissionBannerState';

describe('resolveTaskAdmissionBannerState', () => {
  it('explains that interrupted work is safe and will resume automatically', () => {
    expect(
      resolveTaskAdmissionBannerState({
        executionStatus: 'interrupted',
        queued: false,
        blockedForCapacity: false,
        blockedForResource: false,
      })
    ).toEqual({
      visible: true,
      title: 'Agent was interrupted',
      description:
        'This task is safe and will resume automatically when an agent slot is available.',
      tone: 'amber',
      showSpinner: false,
    });
  });

  it('shows active recovery separately from capacity waiting', () => {
    expect(
      resolveTaskAdmissionBannerState({
        executionStatus: 'resuming',
        queued: true,
        blockedForCapacity: true,
        blockedForResource: false,
      })
    ).toMatchObject({
      visible: true,
      title: 'Resuming task',
      tone: 'blue',
      showSpinner: true,
    });
  });

  it('preserves the existing capacity admission message', () => {
    expect(
      resolveTaskAdmissionBannerState({
        executionStatus: 'queued',
        queued: true,
        blockedForCapacity: true,
        blockedForResource: false,
      }).title
    ).toBe('Waiting for an employee task slot');
  });

  it('stays hidden for ordinary running work', () => {
    expect(
      resolveTaskAdmissionBannerState({
        executionStatus: 'running',
        queued: false,
        blockedForCapacity: false,
        blockedForResource: false,
      }).visible
    ).toBe(false);
  });

  it('hides stale admission state after the execution is running', () => {
    expect(
      resolveTaskAdmissionBannerState({
        executionStatus: 'running',
        queued: true,
        blockedForCapacity: false,
        blockedForResource: false,
      }).visible
    ).toBe(false);
  });
});
