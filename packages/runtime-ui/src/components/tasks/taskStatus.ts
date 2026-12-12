import type { P1ChatConversationSummary, SessionTodoItem, Task } from '@aglit-ai/types';

export const taskReviewCompletion = {
  status: 'completed', resolution: 'completed', resolutionNote: 'Accepted after review.',
} as const;

/** Cancelled-only and empty checklists have no work for a human to review. */
export const hasReviewableTodos = (items: readonly Pick<SessionTodoItem, 'type' | 'status'>[]): boolean => {
  const todos = items.filter(item => !item.type || item.type === 'todo');
  return todos.some(item => item.status === 'completed') &&
    todos.every(item => item.status === 'completed' || item.status === 'cancelled');
};

export type TaskStatusBucket = 'draft' | 'active' | 'paused' | 'ready_for_review' | 'completed' | 'cancelled';
export const getTaskBoardColumnId = (status: TaskStatusBucket): TaskStatusBucket =>
  status === 'ready_for_review' ? 'paused' : status;

export const isTerminalTaskBucket = (status: TaskStatusBucket): boolean =>
  status === 'completed' || status === 'cancelled';

const getSummaryContext = (summary: P1ChatConversationSummary): Record<string, unknown> | null =>
  summary.sessionContext && typeof summary.sessionContext === 'object'
    ? (summary.sessionContext as Record<string, unknown>)
    : null;

const getTaskRecord = (summary: P1ChatConversationSummary): Record<string, unknown> | null => {
  const context = getSummaryContext(summary);
  return context?.task && typeof context.task === 'object'
    ? (context.task as Record<string, unknown>)
    : null;
};

const getTodoSummary = (
  summary: P1ChatConversationSummary,
  supplementalContext?: Record<string, unknown> | null
): Record<string, unknown> | null => {
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  const candidate =
    supplementalContext?.todoSummary && typeof supplementalContext.todoSummary === 'object'
      ? supplementalContext.todoSummary
      : context?.todoSummary && typeof context.todoSummary === 'object'
        ? context.todoSummary
        : task?.todoSummary && typeof task.todoSummary === 'object'
          ? task.todoSummary
          : null;
  return candidate ? (candidate as Record<string, unknown>) : null;
};

const getTaskDefinitionKind = (summary: P1ChatConversationSummary): string => {
  const context = getSummaryContext(summary);
  return typeof context?.recentPreviewLatestKind === 'string'
    ? context.recentPreviewLatestKind.trim().toLowerCase()
    : '';
};

const normalizeText = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const toCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const hasUnresolvedTodos = (
  summary: P1ChatConversationSummary,
  supplementalContext?: Record<string, unknown> | null
): boolean => {
  const todoSummary = getTodoSummary(summary, supplementalContext);
  if (!todoSummary) {
    return false;
  }
  if (todoSummary.allResolved === false) {
    return true;
  }
  const unresolved = toCount(todoSummary.unresolved);
  if (unresolved > 0) {
    return true;
  }
  const unresolvedIds = todoSummary.unresolvedIds;
  if (Array.isArray(unresolvedIds) && unresolvedIds.length > 0) {
    return true;
  }
  const total = toCount(todoSummary.total);
  const resolved = toCount(todoSummary.completed) + toCount(todoSummary.cancelled);
  if (total > 0 && resolved < total) {
    return true;
  }
  return (
    toCount(todoSummary.pending) +
      toCount(todoSummary.inProgress) +
      toCount(todoSummary.processing) >
    0
  );
};

const hasOnDemandCategory = (value: unknown): boolean => {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.some(item => {
    const normalized = normalizeText(item);
    return normalized === 'on-demand' || normalized === 'on_demand';
  });
};

const isTaskDefinitionSummary = (summary: P1ChatConversationSummary): boolean => {
  const latestKind = getTaskDefinitionKind(summary);
  return (
    latestKind === 'task_definition' ||
    latestKind === 'draft_task' ||
    Boolean(getTaskRecord(summary))
  );
};

const getNestedRunStatus = (value: unknown): string => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return '';
  }
  const record = value as Record<string, unknown>;
  return normalizeText(record.status ?? record.runStatus ?? record.resultStatus);
};

const getFailedGraphNodeStatus = (value: unknown): string => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return '';
  }
  const record = value as Record<string, unknown>;
  const candidates = [record.nodes, record.graphNodes, record.taskGraphNodes, record.sequenceNodes];
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) {
      continue;
    }
    for (const node of candidate) {
      const status = getNestedRunStatus(node);
      if (BLOCKED_STATUSES.has(status)) {
        return status;
      }
    }
  }
  return '';
};

const getTaskRecordStatus = (summary: P1ChatConversationSummary): string => {
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  const status =
    normalizeText(task?.status) ||
    normalizeText(context?.status) ||
    normalizeText(task?.latestRunStatus) ||
    normalizeText(task?.lastRunStatus) ||
    getNestedRunStatus(task?.latestRun) ||
    getNestedRunStatus(task?.lastRun) ||
    getNestedRunStatus(task?.taskRun) ||
    getNestedRunStatus(task?.latestTaskRun) ||
    normalizeText(context?.latestRunStatus) ||
    normalizeText(context?.lastRunStatus) ||
    getNestedRunStatus(context?.latestRun) ||
    getNestedRunStatus(context?.lastRun) ||
    getNestedRunStatus(context?.taskRun) ||
    getNestedRunStatus(context?.latestTaskRun) ||
    getFailedGraphNodeStatus(task?.sequence) ||
    getFailedGraphNodeStatus(task?.graph) ||
    getFailedGraphNodeStatus(context?.sequence) ||
    getFailedGraphNodeStatus(context?.graph) ||
    normalizeText(summary.status);
  return status;
};

const getSummaryStatus = (summary: P1ChatConversationSummary): string =>
  typeof summary.status === 'string' ? summary.status.trim().toLowerCase() : '';

export const getTaskExecution = (
  summary: P1ChatConversationSummary
): Task['latestRunExecution'] => {
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  const value = task?.latestRunExecution ?? context?.latestRunExecution;
  return value && typeof value === 'object' ? (value as Task['latestRunExecution']) : undefined;
};

const isAwaitingUserInput = (summary: P1ChatConversationSummary): boolean =>
  summary.awaitingUserMessage === true ||
  getSummaryContext(summary)?.awaitingUserMessage === true ||
  (summary.pausedAction?.type === 'manual' && summary.pausedAction.status === 'pending');

export const getTaskPendingAction = (summary: P1ChatConversationSummary) => {
  const execution = getTaskExecution(summary);
  const waitingReason = execution?.state === 'paused' ? execution.reason : undefined;
  if (isAwaitingUserInput(summary)) return { reason: 'question', label: 'Needs input' } as const;
  if (summary.hasPendingApproval || waitingReason === 'approval') {
    return { reason: 'approval', label: 'Approval needed' } as const;
  }
  if (waitingReason === 'reply') return { reason: 'reply', label: 'Needs input' } as const;
  return null;
};

export const getTaskExecutionLabel = (summary: P1ChatConversationSummary): string => {
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  const taskStatus = normalizeText(task?.status ?? context?.status);
  if (isCancelledTaskSummary(summary)) return 'Cancelled';
  if (taskStatus === 'completed') return 'Completed';
  const pendingAction = getTaskPendingAction(summary);
  if (pendingAction) return pendingAction.label;
  if (taskStatus === 'ready_for_review') return 'Ready for review';
  if (taskStatus === 'paused') return 'Paused';
  const execution = getTaskExecution(summary);
  if (execution?.state === 'paused') return 'Paused';
  if (execution?.isActive && ['starting', 'running'].includes(execution.state)) {
    return 'In Progress';
  }
  if (execution?.state === 'waiting') return 'Queued';
  const runStatus = normalizeText(task?.latestRunStatus ?? context?.latestRunStatus);
  const executionState = normalizeText(execution?.state);
  if (executionState === 'failed' || runStatus === 'failed') return 'Run failed';
  if (['cancelled', 'canceled'].includes(executionState) || ['cancelled', 'canceled'].includes(runStatus)) {
    return 'Run cancelled';
  }
  if (COMPLETED_STATUSES.has(executionState) || COMPLETED_STATUSES.has(runStatus)) return 'Run finished';
  if (runStatus === 'pending') return 'Queued';
  if (runStatus === 'running') return 'Execution unavailable';
  return 'Not Started';
};

// A reply pause leaves an unfinished run and stays in the active lifecycle bucket.
// Execution labels/spinners use the separate authoritative projection above.
const hasUnfinishedTaskRun = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  return [
    task?.latestRunStatus,
    context?.latestRunStatus,
    getNestedRunStatus(task?.latestRun),
    getNestedRunStatus(context?.latestRun),
  ].some(status => normalizeText(status) === 'running');
};

const ACTIVE_STATUSES = new Set(['active', 'running', 'in-progress', 'in_progress']);
const COMPLETED_STATUSES = new Set([
  'completed',
  'complete',
  'done',
  'finished',
  'ended',
  'succeeded',
]);
const BLOCKED_STATUSES = new Set([
  'blocked',
  'cancelled',
  'canceled',
  'failed',
  'failure',
  'error',
  'not_possible',
  'not-possible',
]);
const TERMINAL_RESOLUTIONS = new Set([
  'completed',
  'cancelled',
  'canceled',
  'duplicate',
  'wont_do',
  'not_reproducible',
  'merged',
  'other',
]);

const hasBlockedTaskEvidence = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  const statusCandidates = [
    getTaskExecution(summary)?.state,
    summary.status,
    context?.status,
    context?.latestRunStatus,
    context?.lastRunStatus,
    task?.status,
    task?.latestRunStatus,
    task?.lastRunStatus,
    getNestedRunStatus(context?.latestRun),
    getNestedRunStatus(context?.lastRun),
    getNestedRunStatus(context?.taskRun),
    getNestedRunStatus(context?.latestTaskRun),
    getNestedRunStatus(task?.latestRun),
    getNestedRunStatus(task?.lastRun),
    getNestedRunStatus(task?.taskRun),
    getNestedRunStatus(task?.latestTaskRun),
    getFailedGraphNodeStatus(context?.sequence),
    getFailedGraphNodeStatus(context?.graph),
    getFailedGraphNodeStatus(task?.sequence),
    getFailedGraphNodeStatus(task?.graph),
  ];
  if (statusCandidates.some(value => BLOCKED_STATUSES.has(normalizeText(value)))) {
    return true;
  }
  return Boolean(
    normalizeText(context?.blockedReason) ||
    normalizeText(context?.failureReason) ||
    normalizeText(task?.blockedReason) ||
    normalizeText(task?.failureReason)
  );
};

const hasNeedsAttentionEvidence = (summary: P1ChatConversationSummary): boolean =>
  Boolean(getTaskPendingAction(summary)) ||
  Boolean(getTaskAttentionReason(summary)) ||
  (Boolean(summary.hasErrors) &&
    !(
      hasTerminalTaskResolution(summary) && COMPLETED_STATUSES.has(getTaskRecordStatus(summary))
    )) ||
  hasBlockedTaskEvidence(summary);

export const getTaskAttentionReason = (summary: P1ChatConversationSummary): string | null => {
  const task = getTaskRecord(summary);
  const value =
    task && Object.prototype.hasOwnProperty.call(task, 'attentionReason')
      ? task.attentionReason
      : getSummaryContext(summary)?.attentionReason;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

const isActiveTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  const taskStatus = getTaskRecordStatus(summary);
  if (taskStatus) {
    return ACTIVE_STATUSES.has(taskStatus);
  }
  return ACTIVE_STATUSES.has(getSummaryStatus(summary));
};

const hasTerminalTaskResolution = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  for (const value of [
    task?.resolution,
    task?.completionReason,
    task?.completedReason,
    task?.cancelledType,
    context?.resolution,
    context?.completionReason,
    context?.completedReason,
    context?.cancelledType,
  ]) {
    const normalized = normalizeText(value).replace(/[\s-]+/g, '_');
    if (TERMINAL_RESOLUTIONS.has(normalized)) {
      return true;
    }
  }
  return false;
};

export const hasReplyToUser = (summary: P1ChatConversationSummary): boolean => {
  return getTaskDefinitionKind(summary) === 'respond_to_user';
};

export const isRecurringTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  if (!context) {
    return false;
  }
  if (isOnDemandTaskSummary(summary)) {
    return true;
  }
  if (context.isRecurring === true || context.recurring === true || context.isScheduled === true) {
    return true;
  }
  const taskRecord = getTaskRecord(summary);
  if (taskRecord) {
    for (const key of ['trigger', 'triggers', 'taskTrigger', 'taskTriggers']) {
      const value = context[key] ?? taskRecord[key];
      if (Array.isArray(value) && value.length > 0) {
        return true;
      }
    }
    return false;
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
  return false;
};

export const isOnDemandTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  if (!context) {
    return false;
  }
  if (context.isOnDemand === true) {
    return true;
  }
  const taskRecord = getTaskRecord(summary);
  const runMode = normalizeText(context.runMode ?? taskRecord?.runMode);
  if (runMode === 'on_demand' || runMode === 'on-demand') {
    return true;
  }
  return hasOnDemandCategory(context.categories) || hasOnDemandCategory(taskRecord?.categories);
};

// A task moved back to an open status drops its resolution; a stale summary must not keep it cancelled.
const OPEN_TASK_STATUSES = new Set(['draft', 'active', 'paused', 'ready_for_review']);
const getTaskResolution = (summary: P1ChatConversationSummary): string => {
  const task = getTaskRecord(summary);
  if (OPEN_TASK_STATUSES.has(normalizeText(task?.status))) return '';
  return normalizeText(task?.resolution ?? getSummaryContext(summary)?.resolution);
};

export const taskCancellationReasons = [
  { resolution: 'duplicate', label: 'Duplicate' },
  { resolution: 'wont_do', label: 'Not Needed' },
] as const;

export type TaskCancellationResolution = 'cancelled' | (typeof taskCancellationReasons)[number]['resolution'];

export const getTaskCancellationTag = (summary: P1ChatConversationSummary): string | null => {
  const resolution = getTaskResolution(summary);
  return taskCancellationReasons.find(reason => reason.resolution === resolution)?.label ?? null;
};

const isCancelledTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  const task = getTaskRecord(summary);
  return normalizeText(task?.status ?? getSummaryContext(summary)?.status) === 'cancelled' ||
    getTaskResolution(summary) === 'cancelled' || getTaskCancellationTag(summary) !== null;
};

export const isNotStartedTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  if (isCancelledTaskSummary(summary)) return false;
  if (isTaskDefinitionSummary(summary)) {
    return !hasUnfinishedTaskRun(summary) && !isCompletedTaskSummary(summary);
  }
  const context = getSummaryContext(summary);
  const firstMessage =
    typeof context?.recentPreviewFirstMessage === 'string'
      ? context.recentPreviewFirstMessage.trim()
      : '';
  const latestMessage =
    typeof context?.recentPreviewLatestMessage === 'string'
      ? context.recentPreviewLatestMessage.trim()
      : '';
  if (isActiveTaskSummary(summary)) {
    return false;
  }
  return (summary.messageCount ?? 0) === 0 && !firstMessage && !latestMessage && !summary.preview;
};

export const isCompletedTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  if (isCancelledTaskSummary(summary)) return false;
  const context = getSummaryContext(summary);
  const status = getSummaryStatus(summary);
  const contextStatus = getTaskRecordStatus(summary);
  const task = getTaskRecord(summary);
  const taskStatus = normalizeText(task?.status);
  // The saved task lifecycle takes precedence over run or conversation history.
  if (['completed', 'ready_for_review', 'active', 'paused', 'draft'].includes(taskStatus)) {
    return taskStatus === 'completed';
  }
  if (hasUnresolvedTodos(summary)) {
    return false;
  }
  if (hasNeedsAttentionEvidence(summary)) {
    return false;
  }
  if (hasTerminalTaskResolution(summary)) {
    return true;
  }
  if (isTaskDefinitionSummary(summary)) {
    if (taskStatus === 'completed') {
      return true;
    }
    if (hasReplyToUser(summary)) {
      return true;
    }
  }
  if (BLOCKED_STATUSES.has(status) || BLOCKED_STATUSES.has(contextStatus)) {
    return false;
  }
  if (COMPLETED_STATUSES.has(status) || COMPLETED_STATUSES.has(contextStatus)) {
    return true;
  }
  if (ACTIVE_STATUSES.has(taskStatus) || taskStatus === 'draft' || taskStatus === 'pending') {
    return false;
  }
  if (!hasReplyToUser(summary)) {
    return false;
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

const normalizeTaskIdList = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
  }
  return [];
};

export const getTaskDependencyIds = (summary: P1ChatConversationSummary): string[] => {
  const context = getSummaryContext(summary);
  const task =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  return Array.from(
    new Set([
      ...normalizeTaskIdList(context?.blockedByTaskIds),
      ...normalizeTaskIdList(context?.blockedBy),
      ...normalizeTaskIdList(context?.dependsOnTaskIds),
      ...normalizeTaskIdList(task?.blockedByTaskIds),
      ...normalizeTaskIdList(task?.blockedBy),
      ...normalizeTaskIdList(task?.dependsOnTaskIds),
    ])
  );
};

export const getTaskParentId = (summary: P1ChatConversationSummary): string | null => {
  const context = getSummaryContext(summary);
  const task =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  for (const value of [
    context?.parentTaskId,
    context?.parentSessionId,
    context?.parentTicketId,
    task?.parentTaskId,
    task?.parentSessionId,
    task?.parentTicketId,
  ]) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return null;
};

const isBlockedByIncompleteDependency = (
  summary: P1ChatConversationSummary,
  options?: {
    summaries?: P1ChatConversationSummary[];
    issueKeyBySummaryId?: Map<string, string>;
  }
): boolean => {
  const dependencyIds = getTaskDependencyIds(summary);
  if (dependencyIds.length === 0) {
    return false;
  }
  const summaries = options?.summaries ?? [];
  const issueKeyBySummaryId = options?.issueKeyBySummaryId ?? new Map<string, string>();
  for (const dependencyId of dependencyIds) {
    if (dependencyId === summary.id || issueKeyBySummaryId.get(summary.id) === dependencyId) {
      continue;
    }
    const dependency = summaries.find(candidate => {
      if (candidate.id === dependencyId) {
        return true;
      }
      return issueKeyBySummaryId.get(candidate.id) === dependencyId;
    });
    if (!dependency || !(isCompletedTaskSummary(dependency) || isCancelledTaskSummary(dependency))) {
      return true;
    }
  }
  return false;
};

export const getTaskStatusBucket = (
  summary: P1ChatConversationSummary,
  options?: {
    summaries?: P1ChatConversationSummary[];
    issueKeyBySummaryId?: Map<string, string>;
    conversationContext?: Record<string, unknown> | null;
  }
): TaskStatusBucket => {
  const isTaskDefinition = isTaskDefinitionSummary(summary);
  const task = getTaskRecord(summary);
  const taskStatus = normalizeText(task?.status);
  if (isCancelledTaskSummary(summary)) {
    return 'cancelled';
  }
  if (taskStatus === 'completed') {
    return 'completed';
  }
  if (getTaskPendingAction(summary)) return 'paused';
  if (taskStatus === 'ready_for_review') return 'ready_for_review';
  if (isBlockedByIncompleteDependency(summary, options)) {
    return 'paused';
  }
  if (hasNeedsAttentionEvidence(summary)) {
    return 'paused';
  }
  // An explicit lifecycle pause remains paused even while its todos are unfinished.
  if (normalizeText(getTaskRecord(summary)?.status) === 'paused') {
    return 'paused';
  }
  // A recurring definition stays in Backlog; its occurrence has a separate
  // execution label. A long-lived chat or stale run must not move the schedule
  // into In Progress indefinitely between checks.
  const triggers = getTaskRecord(summary)?.trigger;
  if (taskStatus === 'active' && Array.isArray(triggers) && triggers.some(trigger => {
    if (!trigger || typeof trigger !== 'object') return false;
    const value = trigger as Record<string, unknown>;
    return value.type === 'time' && typeof value.frequency === 'string' &&
      value.frequency !== 'once';
  })) {
    return 'draft';
  }
  if (taskStatus === 'active' || taskStatus === 'draft') {
    return taskStatus;
  }
  if (hasUnresolvedTodos(summary, options?.conversationContext)) {
    return isTaskDefinition ? (hasUnfinishedTaskRun(summary) ? 'active' : 'draft') : 'active';
  }
  if ((!taskStatus && hasTerminalTaskResolution(summary)) || isCompletedTaskSummary(summary)) {
    return 'completed';
  }
  if (isTaskDefinition) {
    return hasUnfinishedTaskRun(summary) ? 'active' : 'draft';
  }
  if (isNotStartedTaskSummary(summary)) {
    return 'draft';
  }
  if (isActiveTaskSummary(summary)) {
    return 'active';
  }
  return 'draft';
};

export const isUnfinishedTaskSummary = (
  summary: P1ChatConversationSummary,
  options?: {
    summaries?: P1ChatConversationSummary[];
    issueKeyBySummaryId?: Map<string, string>;
  }
): boolean => !isTerminalTaskBucket(getTaskStatusBucket(summary, options));
