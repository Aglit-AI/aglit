import { getActiveTaskTriggers } from './taskTriggerActivity';

describe('persisted active task triggers', () => {
  const timed = { type: 'time', frequency: 'once' };
  const email = { type: 'email' };
  const webhook = { type: 'webhook' };

  it.each([null, undefined, '', 'not-a-date'])(
    'does not present a timed trigger without a valid next run (%s)',
    nextRunAt => {
      expect(getActiveTaskTriggers([timed], 'active', nextRunAt)).toEqual([]);
    }
  );

  it('retains scheduled one-time and overdue queued triggers without assuming they are consumed', () => {
    expect(getActiveTaskTriggers([timed], 'active', '2026-09-30T16:00:00Z')).toEqual([timed]);
  });

  it('keeps active event triggers and removes unscheduled timed siblings', () => {
    expect(
      getActiveTaskTriggers([timed, email, webhook, { type: 'unknown' }], 'active', null)
    ).toEqual([email, webhook]);
  });

  it.each(['draft', 'paused', 'completed', ''])(
    'never claims %s task triggers are active',
    status => {
      expect(
        getActiveTaskTriggers([timed, email, webhook], status, '2026-10-02T16:00:00Z')
      ).toEqual([]);
    }
  );
});
