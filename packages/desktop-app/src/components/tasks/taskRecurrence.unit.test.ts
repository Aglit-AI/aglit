import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { hasRecurringTimeTrigger, partitionRecurringTaskSummaries } from './taskRecurrence';

describe('recurring task sections', () => {
  it('partitions repeating schedules once without changing status or treating one-off schedules as recurring', () => {
    const summaries = [
      { id: 'hourly', sessionContext: { task: {
        status: 'paused', trigger: [{ type: 'time', frequency: 'hourly' }],
      } } },
      { id: 'once', sessionContext: { task: {
        status: 'active', trigger: [{ type: 'time', frequency: 'once' }],
      } } },
      { id: 'manual', sessionContext: { isRecurring: true, trigger: [] } },
    ] as P1ChatConversationSummary[];
    const result = partitionRecurringTaskSummaries(summaries);
    expect(result.recurring.map(task => task.id)).toEqual(['hourly']);
    expect(result.statusTasks.map(task => task.id)).toEqual(['once', 'manual']);
    expect(result.recurring[0]).toBe(summaries[0]);
    expect(result.recurring[0].sessionContext?.task).toEqual({
      status: 'paused', trigger: [{ type: 'time', frequency: 'hourly' }],
    });
  });

  it('includes actual recurring time triggers but excludes one-off and non-time triggers', () => {
    for (const frequency of ['hourly', 'daily', 'weekly', 'monthly', 'custom']) {
      expect(hasRecurringTimeTrigger([{ type: 'time', frequency }])).toBe(true);
    }
    expect(hasRecurringTimeTrigger([{ type: 'time', frequency: 'once' }])).toBe(false);
    expect(hasRecurringTimeTrigger([{ type: 'email', frequency: 'daily' }])).toBe(false);
    expect(hasRecurringTimeTrigger([])).toBe(false);
  });
});