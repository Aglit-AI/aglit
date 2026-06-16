import type { P1ChatConversationSummary } from '@aglit-ai/types';

export type TaskStatusBucket = 'not-started' | 'in-progress' | 'blocked' | 'done' | 'recurring';

const getSummaryContext = (summary: P1ChatConversationSummary): Record<string, unknown> | null =>
  summary.sessionContext && typeof summary.sessionContext === 'object'
    ? (summary.sessionContext as Record<string, unknown>)
    : null;

export const hasReplyToUser = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const latestKind =
    typeof context?.recentPreviewLatestKind === 'string'
      ? context.recentPreviewLatestKind.trim().toLowerCase()
      : '';
  return latestKind === 'respond_to_user';
};

export const isRecurringTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  if (!context) {
    return false;
  }
  if (context.isRecurring === true || context.recurring === true || context.isScheduled === true) {
    return true;
  }
  for (const key of ['trigger', 'triggers', 'taskTrigger', 'taskTriggers', 'schedule']) {
    const value = context[key];
    if (Array.isArray(value) && value.length > 0) {
      return true;
    }
    if (value && typeof value === 'object') {
      return true;
    }
  }
  const task = context.task;
  if (task && typeof task === 'object') {
    const taskRecord = task as Record<string, unknown>;
    return Array.isArray(taskRecord.trigger) && taskRecord.trigger.length > 0;
  }
  return false;
};

export const isNotStartedTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const firstMessage =
    typeof context?.recentPreviewFirstMessage === 'string'
      ? context.recentPreviewFirstMessage.trim()
      : '';
  const latestMessage =
    typeof context?.recentPreviewLatestMessage === 'string'
      ? context.recentPreviewLatestMessage.trim()
      : '';
  return (summary.messageCount ?? 0) === 0 && !firstMessage && !latestMessage && !summary.preview;
};

export const isCompletedTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const status = typeof summary.status === 'string' ? summary.status.trim().toLowerCase() : '';
  const contextStatus =
    typeof context?.status === 'string' ? context.status.trim().toLowerCase() : '';
  const completedStatuses = new Set(['completed', 'complete', 'done', 'finished', 'ended']);
  if (completedStatuses.has(status) || completedStatuses.has(contextStatus)) {
    return true;
  }
  const record = summary as unknown as Record<string, unknown>;
  return Boolean(
    record.finishedAt ||
    record.completedAt ||
    context?.finishedAt ||
    context?.completedAt ||
    context?.endedAt
  );
};

export const getTaskStatusBucket = (summary: P1ChatConversationSummary): TaskStatusBucket => {
  if (isRecurringTaskSummary(summary)) {
    return 'recurring';
  }
  if (summary.hasErrors || summary.hasPendingApproval || summary.status === 'paused') {
    return 'blocked';
  }
  if (hasReplyToUser(summary) || isCompletedTaskSummary(summary)) {
    return 'done';
  }
  if (isNotStartedTaskSummary(summary)) {
    return 'not-started';
  }
  return 'in-progress';
};
