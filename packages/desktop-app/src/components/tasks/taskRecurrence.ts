export function hasRecurringTimeTrigger(value: unknown): boolean {
  return Array.isArray(value) && value.some(trigger => {
    if (!trigger || typeof trigger !== 'object') return false;
    const record = trigger as Record<string, unknown>;
    return record.type === 'time' &&
      typeof record.frequency === 'string' &&
      ['hourly', 'daily', 'weekly', 'monthly', 'custom'].includes(record.frequency);
  });
}