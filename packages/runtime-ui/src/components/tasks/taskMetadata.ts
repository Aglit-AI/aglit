import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { getTaskExecution } from './taskStatus';

export type TaskPriority = 'p0' | 'p1' | 'p2';

export type TaskTodoProgress = {
  completed: number;
  total: number;
  percent: number;
  latestTodoUpdate: number;
};

const getSummaryContext = (summary: P1ChatConversationSummary): Record<string, unknown> | null =>
  summary.sessionContext && typeof summary.sessionContext === 'object'
    ? (summary.sessionContext as Record<string, unknown>)
    : null;

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const readNonNegativeCount = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.floor(value);
};

export const getTaskTodoProgress = (
  summary: P1ChatConversationSummary,
  conversation?: { sessionContext?: unknown }
): TaskTodoProgress | null => {
  const context = getSummaryContext(summary);
  const task = asRecord(context?.task);
  const conversationContext = asRecord(conversation?.sessionContext);
  const candidates = [
    asRecord(conversationContext?.todoSummary),
    asRecord(context?.todoSummary),
    asRecord(task?.todoSummary),
  ].filter((candidate): candidate is Record<string, unknown> => Boolean(candidate));
  const todoSummary = candidates.reduce<Record<string, unknown> | undefined>((latest, candidate) => {
    if (!latest) return candidate;
    return (readNonNegativeCount(candidate.latestTodoUpdate) ?? 0) >
      (readNonNegativeCount(latest.latestTodoUpdate) ?? 0) ? candidate : latest;
  }, undefined);
  if (!todoSummary) {
    return null;
  }

  const completed = readNonNegativeCount(todoSummary.completed) ?? 0;
  const cancelled = readNonNegativeCount(todoSummary.cancelled) ?? 0;
  const fallbackTotal = [
    todoSummary.pending,
    todoSummary.inProgress,
    todoSummary.processing,
    todoSummary.completed,
    todoSummary.cancelled,
  ].reduce<number>((sum, value) => sum + (readNonNegativeCount(value) ?? 0), 0);
  const total = readNonNegativeCount(todoSummary.total) ?? fallbackTotal;
  if (total <= 0) {
    return null;
  }

  // Cancelled todos are terminal/resolved work items in the backend summary. Counting only the
  // literal completed bucket made a terminal task with valid cancellations render as 1/4 and
  // forced it back into the In Progress column even though both the task and run were complete.
  const boundedCompleted = Math.min(completed + cancelled, total);
  return {
    completed: boundedCompleted,
    total,
    percent: Math.round((boundedCompleted / total) * 100),
    latestTodoUpdate: readNonNegativeCount(todoSummary.latestTodoUpdate) ?? 0,
  };
};

const normalizeTaskPriority = (value: unknown): TaskPriority | null => {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2) {
    return `p${value}` as TaskPriority;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'p0' || normalized === '0') {
    return 'p0';
  }
  if (normalized === 'p1' || normalized === '1') {
    return 'p1';
  }
  if (normalized === 'p2' || normalized === '2') {
    return 'p2';
  }
  return null;
};

export const getTaskPriority = (summary: P1ChatConversationSummary): TaskPriority | null => {
  const context = getSummaryContext(summary);
  const task = asRecord(context?.task);
  for (const value of [
    context?.priority,
    context?.taskPriority,
    context?.priorityLevel,
    task?.priority,
    task?.taskPriority,
    task?.priorityLevel,
  ]) {
    const priority = normalizeTaskPriority(value);
    if (priority) {
      return priority;
    }
  }
  return null;
};

export const getTaskWaitingReason = (summary: P1ChatConversationSummary): string | null => {
  const context = getSummaryContext(summary);
  const task = asRecord(context?.task);
  for (const value of [context?.waitingReason, task?.waitingReason]) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return null;
};

const ACTIVE_RUN_STATUSES = new Set(['queued', 'pending', 'running', 'in_progress', 'processing']);

export const isTaskRunActive = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const task = asRecord(context?.task);
  if (task?.status === 'paused' || task?.status === 'completed' || task?.status === 'cancelled') return false;
  const execution = getTaskExecution(summary);
  if (execution) {
    return execution.isActive && (execution.state === 'starting' || execution.state === 'running');
  }
  if (task?.latestRunStatus === 'running') return false;
  const runCandidates = [
    asRecord(context?.run),
    asRecord(context?.currentRun),
    asRecord(context?.latestRun),
    asRecord(task?.run),
    asRecord(task?.currentRun),
    asRecord(task?.latestRun),
  ];
  const statusCandidates = [
    context?.latestRunStatus,
    context?.runStatus,
    task?.latestRunStatus,
    task?.runStatus,
    ...runCandidates.map(run => run?.status),
  ];

  return statusCandidates.some(
    status => typeof status === 'string' && ACTIVE_RUN_STATUSES.has(status.trim().toLowerCase())
  );
};
