import type { P1ChatConversationSummary } from '@aglit-ai/types';

export function hasRecurringTimeTrigger(value: unknown): boolean {
  return Array.isArray(value) && value.some(trigger => {
    if (!trigger || typeof trigger !== 'object') return false;
    const record = trigger as Record<string, unknown>;
    return record.type === 'time' &&
      typeof record.frequency === 'string' &&
      ['hourly', 'daily', 'weekly', 'monthly', 'custom'].includes(record.frequency);
  });
}

export function isRecurringTaskSummary(summary: P1ChatConversationSummary): boolean {
  const context = summary.sessionContext;
  if (!context || typeof context !== 'object') return false;
  const task = 'task' in context && context.task && typeof context.task === 'object'
    ? context.task as Record<string, unknown>
    : null;
  const contextTrigger = 'trigger' in context ? context.trigger : undefined;
  return hasRecurringTimeTrigger(task?.trigger ?? contextTrigger);
}

export function partitionRecurringTaskSummaries(summaries: P1ChatConversationSummary[]) {
  const recurring: P1ChatConversationSummary[] = [];
  const statusTasks: P1ChatConversationSummary[] = [];
  for (const summary of summaries) {
    (isRecurringTaskSummary(summary) ? recurring : statusTasks).push(summary);
  }
  return { recurring, statusTasks };
}