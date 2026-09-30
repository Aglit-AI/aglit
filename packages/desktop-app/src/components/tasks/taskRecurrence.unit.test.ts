import { hasRecurringTimeTrigger } from './taskRecurrence';

describe('recurring task sections', () => {
  it('includes actual recurring time triggers but excludes one-off and non-time triggers', () => {
    for (const frequency of ['hourly', 'daily', 'weekly', 'monthly', 'custom']) {
      expect(hasRecurringTimeTrigger([{ type: 'time', frequency }])).toBe(true);
    }
    expect(hasRecurringTimeTrigger([{ type: 'time', frequency: 'once' }])).toBe(false);
    expect(hasRecurringTimeTrigger([{ type: 'email', frequency: 'daily' }])).toBe(false);
    expect(hasRecurringTimeTrigger([])).toBe(false);
  });
});