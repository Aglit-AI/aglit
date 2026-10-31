import type { P1ChatConversationSummary } from '@aglit-ai/types';

const normalizeTaskFocusId = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
};

const addCandidate = (candidates: Set<string>, value: unknown): void => {
  const normalized = normalizeTaskFocusId(value);
  if (normalized) {
    candidates.add(normalized);
  }
};

const addRecordCandidates = (candidates: Set<string>, value: unknown): void => {
  if (!value || typeof value !== 'object') {
    return;
  }
  const record = value as Record<string, unknown>;
  addCandidate(candidates, record.id);
  addCandidate(candidates, record.taskId);
  addCandidate(candidates, record.task_id);
};

export const getTaskSummaryFocusCandidates = (summary: P1ChatConversationSummary): Set<string> => {
  const candidates = new Set<string>();
  addCandidate(candidates, summary.id);

  const summaryRecord = summary as unknown as Record<string, unknown>;
  addCandidate(candidates, summaryRecord.taskId);
  addCandidate(candidates, summaryRecord.task_id);
  addRecordCandidates(candidates, summaryRecord.task);

  const context =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? (summary.sessionContext as Record<string, unknown>)
      : null;
  if (context) {
    addCandidate(candidates, context.taskId);
    addCandidate(candidates, context.task_id);
    addCandidate(candidates, context.ticketId);
    addCandidate(candidates, context.ticket_id);
    if (typeof context.ticketNumber === 'number' && Number.isInteger(context.ticketNumber)) {
      addCandidate(candidates, String(context.ticketNumber));
    }
    addRecordCandidates(candidates, context.task);
    addRecordCandidates(candidates, context.taskDefinition);
    const task =
      context.task && typeof context.task === 'object'
        ? (context.task as Record<string, unknown>)
        : null;
    if (task) {
      addCandidate(candidates, task.ticketId);
      addCandidate(candidates, task.ticket_id);
      if (typeof task.ticketNumber === 'number' && Number.isInteger(task.ticketNumber)) {
        addCandidate(candidates, String(task.ticketNumber));
      }
    }
  }

  return candidates;
};

export const isTaskSummaryFocused = (
  summary: P1ChatConversationSummary,
  focusedTaskId: string | null | undefined
): boolean => {
  const normalizedFocus = normalizeTaskFocusId(focusedTaskId);
  if (!normalizedFocus) {
    return false;
  }
  return getTaskSummaryFocusCandidates(summary).has(normalizedFocus);
};
