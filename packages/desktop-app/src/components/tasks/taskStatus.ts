import type { P1ChatConversationSummary } from '@aglit-ai/types';

export type TaskStatusBucket = 'draft' | 'active' | 'paused' | 'completed';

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

const QUOTA_LIMIT_TOKENS = [
  'provider_quota_exceeded',
  'quota exceeded',
  'quota limit',
  'usage limit',
  'usage limits',
  'usage limit reached',
  'rate limit',
  'resource exhausted',
  'too many requests',
  'http 429',
  'status 429',
  'purchase more credits',
  'limit resets',
  'limit will reset',
  'try again at',
];

const LATEST_FAILURE_TOKENS = [
  'timed out waiting for final response',
  'tool execution failed',
  'provider request failed',
  'provider failure',
  'terminal failure',
  'production gate failed',
];

const collectQuotaSignalText = (
  value: unknown,
  output: string[],
  depth = 0,
  seen = new Set<unknown>()
): void => {
  if (depth > 3 || value == null) {
    return;
  }
  if (typeof value === 'string') {
    output.push(value);
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    output.push(String(value));
    return;
  }
  if (typeof value !== 'object' || seen.has(value)) {
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    value.slice(0, 12).forEach(item => collectQuotaSignalText(item, output, depth + 1, seen));
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of [
    'status',
    'type',
    'kind',
    'error',
    'message',
    'details',
    'metadata',
    'providerEventType',
    'recentPreviewLatestMessage',
    'lastError',
    'failureReason',
    'errorDetails',
    'cancelledReason',
    'blockedReason',
  ]) {
    collectQuotaSignalText(record[key], output, depth + 1, seen);
  }
};

const hasQuotaLimitSignal = (summary: P1ChatConversationSummary): boolean => {
  const candidates: string[] = [];
  collectQuotaSignalText(summary, candidates);
  collectQuotaSignalText(getSummaryContext(summary), candidates);
  const haystack = candidates.join('\n').toLowerCase();
  return QUOTA_LIMIT_TOKENS.some(token => haystack.includes(token));
};

const hasLatestFailureSignal = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  const latestEvidence = [
    context?.recentPreviewLatestMessage,
    context?.lastError,
    context?.failureReason,
    context?.errorDetails,
    task?.lastError,
    task?.failureReason,
    task?.errorDetails,
  ]
    .map(normalizeText)
    .filter(Boolean)
    .join('\n');
  return LATEST_FAILURE_TOKENS.some(token => latestEvidence.includes(token));
};

const hasBlockedTaskEvidence = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  const statusCandidates = [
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
  Boolean(summary.hasErrors) ||
  Boolean(summary.hasPendingApproval) ||
  hasQuotaLimitSignal(summary) ||
  hasLatestFailureSignal(summary) ||
  hasBlockedTaskEvidence(summary);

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

const hasTaskProgressSignal = (summary: P1ChatConversationSummary): boolean => {
  if ((summary.messageCount ?? 0) > 0 || Boolean(summary.preview)) {
    return true;
  }
  const context = getSummaryContext(summary);
  const task = getTaskRecord(summary);
  for (const value of [
    context?.recentPreviewFirstMessage,
    context?.recentPreviewLatestMessage,
    context?.latestRunStatus,
    context?.lastRunStatus,
    context?.latestRunStartedAt,
    context?.latestRunFinishedAt,
    context?.lastRunAt,
    context?.chatSessionId,
    context?.latestRunChatSessionId,
    task?.latestRunStatus,
    task?.lastRunStatus,
    task?.latestRunStartedAt,
    task?.latestRunFinishedAt,
    task?.lastRunAt,
    task?.chatSessionId,
    task?.latestRunChatSessionId,
    task?.latestRun,
    task?.lastRun,
    task?.taskRun,
    task?.latestTaskRun,
  ]) {
    if (typeof value === 'string' && value.trim()) {
      return true;
    }
    if (value && typeof value === 'object') {
      return true;
    }
  }
  return Boolean(getTodoSummary(summary));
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
  if (isActiveTaskSummary(summary)) {
    return false;
  }
  if (isTaskDefinitionSummary(summary)) {
    if (hasTaskProgressSignal(summary)) {
      return false;
    }
    const status = getTaskRecordStatus(summary);
    return status === 'draft' || status === 'pending' || status === 'not-started';
  }
  return (summary.messageCount ?? 0) === 0 && !firstMessage && !latestMessage && !summary.preview;
};

export const isCompletedTaskSummary = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const status = getSummaryStatus(summary);
  const contextStatus = getTaskRecordStatus(summary);
  const task = getTaskRecord(summary);
  const taskStatus = normalizeText(task?.status);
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
    if (!dependency || !isCompletedTaskSummary(dependency)) {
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
  if (isBlockedByIncompleteDependency(summary, options)) {
    return 'paused';
  }
  if (hasNeedsAttentionEvidence(summary)) {
    return 'paused';
  }
  if (hasUnresolvedTodos(summary, options?.conversationContext)) {
    return 'active';
  }
  if (hasTerminalTaskResolution(summary) || isCompletedTaskSummary(summary)) {
    return 'completed';
  }
  if (isTaskDefinition) {
    const persistedStatus = normalizeText(getTaskRecord(summary)?.status);
    if (persistedStatus === 'paused') {
      return 'paused';
    }
    if (isOnDemandTaskSummary(summary) && !hasTaskProgressSignal(summary)) {
      return 'draft';
    }
    if (persistedStatus === 'draft' || persistedStatus === 'pending') {
      return hasTaskProgressSignal(summary) ? 'active' : 'draft';
    }
    if (ACTIVE_STATUSES.has(persistedStatus)) {
      return 'active';
    }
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
): boolean => getTaskStatusBucket(summary, options) !== 'completed';
