import React from 'react';

import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Grid3X3,
  ListFilter,
  Loader2,
  Mail,
  Plus,
  Repeat,
  Search,
  Sparkles,
  Upload,
  Webhook,
  X,
} from 'lucide-react';

import { typedApi } from '../api/desktop-api';
import MarkdownRenderer from '../components/MarkdownRenderer';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import { RemoteWorkspaceDeviceSelector } from '../components/aglit/RemoteWorkspaceDeviceSelector';
import { RemoteWorkspaceHeader } from '../components/aglit/RemoteWorkspaceHeader';
import {
  type AglitWorkspace,
  deriveWorkspaceTaskIdPrefix,
  isDefaultWorkspace,
  normalizePrimaryAssistantAgentId,
} from '../components/aglit/aglitWorkspaceModel';
import { ChatInputPanel } from '../components/chat/shared/ChatInputPanel';
import { TaskBoardPanel, buildTaskIssueKeyMap } from '../components/tasks/TaskBoardPanel';
import { TaskListPanel } from '../components/tasks/TaskListPanel';
import {
  pickDistinctTaskUpdate,
  sanitizeTaskPresentationText,
} from '../components/tasks/taskPresentation';
import { withTaskProgressReviewTimeout } from '../components/tasks/taskProgressUpdate';
import {
  type TaskStatusBucket,
  getTaskDependencyIds,
  getTaskStatusBucket,
  isOnDemandTaskSummary,
  isUnfinishedTaskSummary,
} from '../components/tasks/taskStatus';
import { buildRemoteAccessViewPath } from '../config/api';
import { INITIAL_SESSION_HISTORY_PAGE_SIZE } from '../constants/sessionHistoryPagination';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import { useAuth } from '../hooks/useAuth';
import { useRemoteWorkspaceSelection } from '../hooks/useRemoteWorkspaceSelection';
import {
  type TaskSequenceGraph,
  type TaskTrigger,
  type Task as UITask,
  useCancelTask,
  useCreateTask,
  useRunTask,
  useTasks,
  useUpdateTask,
} from '../hooks/useTasks';
import { useToast } from '../hooks/useToast';
import { executeTool } from '../hooks/useToolsAPI';
import { useAgentConfigStore } from '../stores/agentConfigStore';
import {
  type PendingAttachmentState,
  normalizePendingAttachments,
  useAttachmentStore,
} from '../stores/attachmentStore';
import { usePageStore } from '../stores/pageStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import { useTasksSurfaceStore } from '../stores/tasksSurfaceStore';
import type { TasksSurfaceView } from '../stores/tasksSurfaceStore';
import { matchesWorkspace, resolveManagedTaskSource } from '../utils/aglitWorkspace';
import { navigateToRemoteScopedChatSession } from '../utils/remoteScopedNavigation';

const getSummaryContext = (summary: P1ChatConversationSummary): Record<string, unknown> | null =>
  summary.sessionContext && typeof summary.sessionContext === 'object'
    ? (summary.sessionContext as Record<string, unknown>)
    : null;

const readTrimmedString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const readContextValue = (context: Record<string, unknown>, key: string): unknown | undefined =>
  Object.prototype.hasOwnProperty.call(context, key) ? context[key] : undefined;

type CompanyUserRow = {
  userId: string;
  userEmail: string;
  roles: string[];
  scopes: Array<{
    scopeType: 'company' | 'organization' | 'team';
    scopeId: string;
    roleLabel: string;
  }>;
};

type CompanyOverviewResponse = {
  success?: boolean;
  users?: CompanyUserRow[];
};

type TaskNotificationRecipientOption = {
  userId: string;
  userEmail: string;
  roles: string[];
};

const DEFAULT_COMPANY_SCOPE_ID = 'Default';

const normalizeEmailList = (value: string[]): string[] =>
  Array.from(
    new Set(value.map(entry => entry.trim().toLowerCase()).filter(entry => entry.length > 0))
  );

const companyUserMatchesWorkspace = (
  user: CompanyUserRow,
  workspace: Pick<AglitWorkspace, 'organizationId' | 'teamId'>
): boolean => {
  const teamId = workspace.teamId?.trim();
  if (teamId) {
    return user.scopes.some(scope => scope.scopeType === 'team' && scope.scopeId === teamId);
  }
  const organizationId = workspace.organizationId?.trim();
  if (organizationId) {
    return user.scopes.some(
      scope =>
        (scope.scopeType === 'organization' || scope.scopeType === 'company') &&
        (scope.scopeId === organizationId || scope.scopeId === DEFAULT_COMPANY_SCOPE_ID)
    );
  }
  return true;
};

const TASK_DONE_STATUSES = new Set(['completed', 'complete', 'done', 'finished', 'ended']);

const getTaskRunRecords = (record: Record<string, unknown>): Record<string, unknown>[] =>
  [
    record.run,
    record.currentRun,
    record.latestRun,
    record.lastRun,
    record.taskRun,
    record.latestTaskRun,
  ].filter(
    (value): value is Record<string, unknown> =>
      Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  );

const getRecordStatus = (record: Record<string, unknown>): string | undefined =>
  readTrimmedString(record.status) ??
  readTrimmedString(record.runStatus) ??
  readTrimmedString(record.resultStatus) ??
  readTrimmedString(record.cancelledType) ??
  (readTrimmedString(record.cancelledReason) ? 'cancelled' : undefined) ??
  (readTrimmedString(record.blockedReason) ? 'blocked' : undefined);

const getTaskEffectiveStatus = (task: UITask): string => {
  const taskRecord = task as Record<string, unknown>;
  const runStatus = getTaskRunRecords(taskRecord).map(getRecordStatus).find(Boolean);
  return (
    getRecordStatus(taskRecord) ??
    readTrimmedString(taskRecord.status) ??
    runStatus ??
    readTrimmedString(taskRecord.latestRunStatus) ??
    readTrimmedString(taskRecord.lastRunStatus) ??
    task.status ??
    ''
  );
};

const normalizeTaskCategoryList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
    : [];

const isOnDemandTaskDefinition = (runMode: string | undefined, categories: string[]): boolean => {
  const normalizedRunMode = runMode?.trim().toLowerCase();
  if (normalizedRunMode === 'on_demand' || normalizedRunMode === 'on-demand') {
    return true;
  }
  return categories.some(category => {
    const normalized = category.trim().toLowerCase();
    return normalized === 'on-demand' || normalized === 'on_demand';
  });
};

const getSummaryTaskId = (summary: P1ChatConversationSummary): string | undefined => {
  const context = getSummaryContext(summary);
  const contextTask =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  const summaryRecord = summary as unknown as Record<string, unknown>;
  return (
    readTrimmedString(context?.taskId) ??
    readTrimmedString(context?.task_id) ??
    readTrimmedString(contextTask?.id) ??
    readTrimmedString(contextTask?.taskId) ??
    readTrimmedString(summaryRecord.taskId) ??
    readTrimmedString(summaryRecord.task_id)
  );
};

const getSummaryChatSessionId = (summary: P1ChatConversationSummary): string | undefined => {
  const context = getSummaryContext(summary);
  const contextTask =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  const runRecordCandidates = [
    context?.run,
    context?.currentRun,
    context?.latestRun,
    context?.lastRun,
    context?.taskRun,
  ].filter(
    (value): value is Record<string, unknown> =>
      Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  );
  return (
    readTrimmedString(context?.chatSessionId) ??
    readTrimmedString(context?.sessionId) ??
    readTrimmedString(contextTask?.chatSessionId) ??
    readTrimmedString(contextTask?.sessionId) ??
    runRecordCandidates
      .map(
        candidate =>
          readTrimmedString(candidate.chatSessionId) ?? readTrimmedString(candidate.sessionId)
      )
      .find(Boolean) ??
    readTrimmedString((summary as unknown as Record<string, unknown>).chatSessionId)
  );
};

const isGenericTaskTitle = (title: string | undefined): boolean => {
  const normalized = title?.trim().toLowerCase() ?? '';
  return (
    normalized.length === 0 ||
    normalized === 'untitled task' ||
    normalized === 'chat session task' ||
    normalized.startsWith('chat with ') ||
    normalized.startsWith('session ')
  );
};

const buildTitleFromMessage = (message: string | undefined): string | undefined => {
  const normalized = message?.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return undefined;
  }
  const withoutPunctuation = normalized.replace(/[.!?]+$/g, '').trim();
  const words = withoutPunctuation.split(' ').filter(Boolean).slice(0, 8);
  if (words.length === 0) {
    return undefined;
  }
  const title = words.join(' ');
  return title.length > 72 ? `${title.slice(0, 69).trim()}...` : title;
};

const isGenericChatTaskText = (value: string | undefined): boolean => {
  const normalized = value?.trim().toLowerCase() ?? '';
  return normalized === 'chat session task';
};

const getBetterTaskTitle = (
  taskSummary: P1ChatConversationSummary,
  sessionSummary: P1ChatConversationSummary,
  sessionFirstMessage?: string,
  sessionLatestMessage?: string
): string => {
  const taskTitle = taskSummary.title?.trim() || taskSummary.id;
  const sessionTitle = sessionSummary.title?.trim();
  if (
    sessionTitle &&
    !isGenericTaskTitle(sessionTitle) &&
    (isGenericTaskTitle(taskTitle) || taskTitle !== sessionTitle)
  ) {
    return sessionTitle;
  }
  const inferredTitle =
    buildTitleFromMessage(sessionFirstMessage) ?? buildTitleFromMessage(sessionLatestMessage);
  if (inferredTitle && isGenericTaskTitle(taskTitle)) {
    return inferredTitle;
  }
  return taskTitle;
};

const getLatestSummary = (
  current: P1ChatConversationSummary | undefined,
  candidate: P1ChatConversationSummary
): P1ChatConversationSummary => {
  if (!current) {
    return candidate;
  }
  const currentMs = Date.parse(String(current.lastActivity ?? ''));
  const candidateMs = Date.parse(String(candidate.lastActivity ?? ''));
  return (Number.isFinite(candidateMs) ? candidateMs : 0) >=
    (Number.isFinite(currentMs) ? currentMs : 0)
    ? candidate
    : current;
};

const buildSessionSummaryLookupByTaskId = (
  summaries: P1ChatConversationSummary[]
): Map<string, P1ChatConversationSummary> => {
  const byTaskId = new Map<string, P1ChatConversationSummary>();
  for (const summary of summaries) {
    const taskId = getSummaryTaskId(summary);
    if (!taskId) {
      continue;
    }
    byTaskId.set(taskId, getLatestSummary(byTaskId.get(taskId), summary));
  }
  return byTaskId;
};

const mergeTaskDefinitionWithSessionSummary = (
  taskSummary: P1ChatConversationSummary,
  sessionSummary: P1ChatConversationSummary
): P1ChatConversationSummary => {
  const taskContext = getSummaryContext(taskSummary) ?? {};
  const sessionContext = getSummaryContext(sessionSummary) ?? {};
  const taskLatestMessage = readTrimmedString(taskContext.recentPreviewLatestMessage);
  const sessionLatestMessage = readTrimmedString(sessionContext.recentPreviewLatestMessage);
  const taskFirstMessage = readTrimmedString(taskContext.recentPreviewFirstMessage);
  const sessionFirstMessage = readTrimmedString(sessionContext.recentPreviewFirstMessage);
  const meaningfulTaskLatestMessage = isGenericChatTaskText(taskLatestMessage)
    ? undefined
    : taskLatestMessage;
  const meaningfulTaskFirstMessage = isGenericChatTaskText(taskFirstMessage)
    ? undefined
    : taskFirstMessage;
  const taskLatestKind = readTrimmedString(taskContext.recentPreviewLatestKind);
  const sessionLatestKind = readTrimmedString(sessionContext.recentPreviewLatestKind);
  const taskPreviewFramePath = readTrimmedString(taskContext.recentPreviewFramePath);
  const sessionPreviewFramePath = readTrimmedString(sessionContext.recentPreviewFramePath);
  const sessionId = sessionSummary.id?.trim();
  const taskOwnedContextValue = (key: string) =>
    readContextValue(taskContext, key) ?? readContextValue(sessionContext, key);

  return {
    ...taskSummary,
    agentId: sessionSummary.agentId || taskSummary.agentId,
    agentName: sessionSummary.agentName || taskSummary.agentName,
    title: getBetterTaskTitle(
      taskSummary,
      sessionSummary,
      sessionFirstMessage,
      sessionLatestMessage
    ),
    lastActivity: sessionSummary.lastActivity || taskSummary.lastActivity,
    messageCount: sessionSummary.messageCount ?? taskSummary.messageCount,
    toolExecutionCount: sessionSummary.toolExecutionCount ?? taskSummary.toolExecutionCount,
    hasErrors: taskSummary.hasErrors || sessionSummary.hasErrors,
    hasPendingApproval: taskSummary.hasPendingApproval || sessionSummary.hasPendingApproval,
    preview:
      sessionSummary.preview?.trim() ||
      sessionLatestMessage ||
      sessionFirstMessage ||
      (isGenericChatTaskText(taskSummary.preview) ? undefined : taskSummary.preview),
    status: sessionSummary.status || taskSummary.status,
    sessionContext: {
      ...taskContext,
      ...sessionContext,
      taskId: taskOwnedContextValue('taskId'),
      task: taskOwnedContextValue('task'),
      status: taskOwnedContextValue('status'),
      trigger: taskOwnedContextValue('trigger'),
      runMode: taskOwnedContextValue('runMode'),
      categories: taskOwnedContextValue('categories'),
      isRecurring: taskOwnedContextValue('isRecurring'),
      isOnDemand: taskOwnedContextValue('isOnDemand'),
      createdAt: taskOwnedContextValue('createdAt'),
      updatedAt: taskOwnedContextValue('updatedAt'),
      parentTaskId: taskOwnedContextValue('parentTaskId'),
      blockedByTaskIds: taskOwnedContextValue('blockedByTaskIds'),
      todoSummary: taskOwnedContextValue('todoSummary'),
      repairMonitor: taskOwnedContextValue('repairMonitor'),
      repairMonitorSummary: taskOwnedContextValue('repairMonitorSummary'),
      ...(sessionId ? { chatSessionId: sessionId } : {}),
      recentPreviewFirstMessage: sessionFirstMessage || meaningfulTaskFirstMessage || '',
      recentPreviewLatestMessage: sessionLatestMessage || meaningfulTaskLatestMessage || '',
      recentPreviewLatestKind:
        sessionLatestKind ||
        (sessionPreviewFramePath || taskPreviewFramePath ? 'visual_proof' : taskLatestKind) ||
        '',
      ...(typeof sessionContext.recentPreviewLatestIsReasoning === 'boolean'
        ? { recentPreviewLatestIsReasoning: sessionContext.recentPreviewLatestIsReasoning }
        : {}),
      ...(sessionPreviewFramePath || taskPreviewFramePath
        ? { recentPreviewFramePath: sessionPreviewFramePath || taskPreviewFramePath }
        : {}),
    } as P1ChatConversationSummary['sessionContext'],
  };
};

const getTaskAgentId = (task: UITask, fallbackAgentId: string): string => {
  const directAgentId = (task as Record<string, unknown>).agentId;
  if (typeof directAgentId === 'string' && directAgentId.trim().length > 0) {
    return directAgentId.trim();
  }
  const sequence = (task as Record<string, unknown>).sequence;
  const nodes =
    sequence &&
    typeof sequence === 'object' &&
    Array.isArray((sequence as { nodes?: unknown }).nodes)
      ? ((sequence as { nodes: unknown[] }).nodes as Record<string, unknown>[])
      : [];
  for (const node of nodes) {
    const config = node.config;
    if (config && typeof config === 'object') {
      const agentId = (config as Record<string, unknown>).agentId;
      if (typeof agentId === 'string' && agentId.trim().length > 0) {
        return agentId.trim();
      }
    }
  }
  return fallbackAgentId;
};

const taskStatusToSummaryStatus = (task: UITask): P1ChatConversationSummary['status'] => {
  const normalizedStatus = getTaskEffectiveStatus(task).trim().toLowerCase();
  if (normalizedStatus === 'paused') {
    return 'paused';
  }
  return TASK_DONE_STATUSES.has(normalizedStatus) ? 'completed' : 'active';
};

const taskToSummary = (
  task: UITask,
  options: {
    fallbackAgentId: string;
    fallbackAgentName: string;
  }
): P1ChatConversationSummary => {
  const updatedAt = task.updatedAt || task.lastRunAt || task.createdAt || new Date().toISOString();
  const descriptionText = sanitizeTaskPresentationText(task.description);
  const previewSubtitle = sanitizeTaskPresentationText(task.preview?.subtitle);
  const previewText =
    isGenericChatTaskText(descriptionText) && previewSubtitle
      ? previewSubtitle
      : isGenericChatTaskText(descriptionText)
        ? ''
        : descriptionText || previewSubtitle;
  const taskRecord = task as Record<string, unknown>;
  const ticketId =
    typeof taskRecord.ticketId === 'string' && taskRecord.ticketId.trim()
      ? taskRecord.ticketId.trim()
      : undefined;
  const ticketNumber =
    typeof taskRecord.ticketNumber === 'number' && Number.isInteger(taskRecord.ticketNumber)
      ? taskRecord.ticketNumber
      : undefined;
  const workspaceId =
    typeof taskRecord.workspaceId === 'string' && taskRecord.workspaceId.trim()
      ? taskRecord.workspaceId.trim()
      : undefined;
  const chatSessionId =
    typeof taskRecord.chatSessionId === 'string' && taskRecord.chatSessionId.trim()
      ? taskRecord.chatSessionId.trim()
      : undefined;
  const parentTaskId =
    typeof taskRecord.parentTaskId === 'string' && taskRecord.parentTaskId.trim()
      ? taskRecord.parentTaskId.trim()
      : undefined;
  const requestedByEmail =
    typeof taskRecord.requestedByEmail === 'string' && taskRecord.requestedByEmail.trim()
      ? taskRecord.requestedByEmail.trim().toLowerCase()
      : typeof taskRecord.requestedBy === 'string' && taskRecord.requestedBy.trim()
        ? taskRecord.requestedBy.trim().toLowerCase()
        : undefined;
  const runRecords = getTaskRunRecords(taskRecord);
  const effectiveStatus = getTaskEffectiveStatus(task);
  const runPreviewFramePath = runRecords
    .map(
      run =>
        readTrimmedString(run.recentPreviewFramePath) ??
        readTrimmedString(run.previewFramePath) ??
        readTrimmedString(run.latestPreviewFramePath) ??
        readTrimmedString(run.latestFramePath) ??
        readTrimmedString(run.thumbnailPath) ??
        readTrimmedString(run.proofThumbnailPath) ??
        readTrimmedString(run.proofFramePath) ??
        readTrimmedString(run.screenshotPath)
    )
    .find(Boolean);
  const recentPreviewFramePath =
    readTrimmedString(taskRecord.recentPreviewFramePath) ??
    readTrimmedString(taskRecord.previewFramePath) ??
    readTrimmedString(taskRecord.latestPreviewFramePath) ??
    readTrimmedString(taskRecord.latestFramePath) ??
    readTrimmedString(taskRecord.thumbnailPath) ??
    readTrimmedString(taskRecord.proofThumbnailPath) ??
    readTrimmedString(taskRecord.proofFramePath) ??
    readTrimmedString(taskRecord.screenshotPath) ??
    runPreviewFramePath;
  const recentPreviewFirstMessage = readTrimmedString(taskRecord.recentPreviewFirstMessage);
  const recentPreviewLatestMessage = readTrimmedString(taskRecord.recentPreviewLatestMessage);
  const recentPreviewLatestKind = readTrimmedString(taskRecord.recentPreviewLatestKind);
  const runMode = readTrimmedString(taskRecord.runMode);
  const categories = normalizeTaskCategoryList(taskRecord.categories);
  const isOnDemand = isOnDemandTaskDefinition(runMode, categories);
  const recentPreviewLatestIsReasoning =
    typeof taskRecord.recentPreviewLatestIsReasoning === 'boolean'
      ? taskRecord.recentPreviewLatestIsReasoning
      : undefined;
  const blockedByTaskIds = Array.isArray(taskRecord.blockedByTaskIds)
    ? taskRecord.blockedByTaskIds
        .map(value => (typeof value === 'string' ? value.trim() : ''))
        .filter(Boolean)
    : [];
  return {
    id: task.id,
    agentId: getTaskAgentId(task, options.fallbackAgentId),
    agentName: options.fallbackAgentName,
    title:
      sanitizeTaskPresentationText(task.name) ||
      sanitizeTaskPresentationText(task.preview?.title) ||
      previewText ||
      task.id,
    lastActivity: updatedAt,
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    hasPendingApproval: false,
    preview: previewText,
    status: taskStatusToSummaryStatus(task),
    sessionContext: {
      taskId: task.id,
      ...(ticketId ? { ticketId } : {}),
      ...(ticketNumber ? { ticketNumber } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(chatSessionId ? { chatSessionId } : {}),
      ...(requestedByEmail ? { requestedByEmail } : {}),
      task,
      status: effectiveStatus || task.status,
      trigger: task.trigger,
      ...(runMode ? { runMode } : {}),
      ...(categories.length > 0 ? { categories } : {}),
      recentPreviewFirstMessage:
        sanitizeTaskPresentationText(recentPreviewFirstMessage) || previewText,
      recentPreviewLatestMessage: pickDistinctTaskUpdate(
        previewText,
        recentPreviewLatestMessage,
        task.preview?.subtitle
      ),
      recentPreviewLatestKind:
        recentPreviewLatestKind || (task.status === 'draft' ? 'draft_task' : 'task_definition'),
      ...(typeof recentPreviewLatestIsReasoning === 'boolean'
        ? { recentPreviewLatestIsReasoning }
        : {}),
      ...(recentPreviewFramePath ? { recentPreviewFramePath } : {}),
      isRecurring: isOnDemand || (Array.isArray(task.trigger) && task.trigger.length > 0),
      ...(isOnDemand ? { isOnDemand: true } : {}),
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds.length > 0 ? { blockedByTaskIds } : {}),
      ...(taskRecord.todoSummary && typeof taskRecord.todoSummary === 'object'
        ? { todoSummary: taskRecord.todoSummary }
        : {}),
      ...(taskRecord.repairMonitor && typeof taskRecord.repairMonitor === 'object'
        ? { repairMonitor: taskRecord.repairMonitor }
        : {}),
      ...(typeof taskRecord.repairMonitorSummary === 'string' &&
      taskRecord.repairMonitorSummary.trim()
        ? { repairMonitorSummary: taskRecord.repairMonitorSummary.trim() }
        : {}),
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    } as P1ChatConversationSummary['sessionContext'],
  };
};

const summaryMatchesSearch = (summary: P1ChatConversationSummary, query: string): boolean => {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return true;
  }
  const context = getSummaryContext(summary);
  const searchable = [
    summary.id,
    summary.title,
    summary.agentId,
    summary.agentName,
    summary.preview,
    typeof context?.recentPreviewFirstMessage === 'string' ? context.recentPreviewFirstMessage : '',
    typeof context?.recentPreviewLatestMessage === 'string'
      ? context.recentPreviewLatestMessage
      : '',
  ]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase();
  return searchable.includes(normalizedQuery);
};

const getSummaryWorkspaceId = (summary: P1ChatConversationSummary): string => {
  const context = getSummaryContext(summary);
  const workspaceId = context?.workspaceId;
  return typeof workspaceId === 'string' ? workspaceId.trim() : '';
};

const summaryMatchesWorkspace = (
  summary: P1ChatConversationSummary,
  selectedWorkspace: AglitWorkspace
): boolean => {
  const context = getSummaryContext(summary);
  const contextTaskSource = resolveManagedTaskSource(context?.task);
  if (contextTaskSource) {
    return matchesWorkspace(contextTaskSource, selectedWorkspace);
  }

  const workspaceId = getSummaryWorkspaceId(summary);
  if (workspaceId) {
    return !isDefaultWorkspace(selectedWorkspace) && workspaceId === selectedWorkspace.id;
  }

  return isDefaultWorkspace(selectedWorkspace);
};

const startOfWeek = (date: Date): Date => {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  const day = result.getDay();
  result.setDate(result.getDate() - day);
  return result;
};

const addWeeks = (date: Date, weeks: number): Date => {
  const result = new Date(date);
  result.setDate(result.getDate() + weeks * 7);
  return result;
};

const parseSummaryTimeMs = (value: unknown): number => {
  const parsed = value ? Date.parse(String(value)) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

const getSummaryActivityMs = (summary: P1ChatConversationSummary): number => {
  const context = getSummaryContext(summary);
  const task =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  const latestKind =
    typeof context?.recentPreviewLatestKind === 'string'
      ? context.recentPreviewLatestKind.trim().toLowerCase()
      : '';
  const definitionOnly = latestKind === 'task_definition' || latestKind === 'draft_task';
  const runActivityMs = Math.max(
    parseSummaryTimeMs(context?.lastRunAt),
    parseSummaryTimeMs(task?.lastRunAt),
    definitionOnly ? 0 : parseSummaryTimeMs(summary.lastActivity)
  );
  if (runActivityMs > 0) {
    return runActivityMs;
  }
  // Metadata edits and lifecycle reconciliation must not move old tasks into the current week.
  // Real chat/run activity is handled above; definition-only cards belong to their creation week.
  const definitionActivityMs = Math.max(
    parseSummaryTimeMs(context?.createdAt),
    parseSummaryTimeMs(task?.createdAt)
  );
  if (definitionActivityMs > 0) {
    return definitionActivityMs;
  }
  return parseSummaryTimeMs(summary.lastActivity);
};

const compareSummariesByActivityDesc = (
  a: P1ChatConversationSummary,
  b: P1ChatConversationSummary
): number => {
  const activityDelta = getSummaryActivityMs(b) - getSummaryActivityMs(a);
  if (activityDelta !== 0) {
    return activityDelta;
  }
  const fallbackDelta = parseSummaryTimeMs(b.lastActivity) - parseSummaryTimeMs(a.lastActivity);
  if (fallbackDelta !== 0) {
    return fallbackDelta;
  }
  return a.id.localeCompare(b.id);
};

const getSummaryWeekStartMs = (summary: P1ChatConversationSummary): number | null => {
  const activityMs = getSummaryActivityMs(summary);
  return activityMs > 0 ? startOfWeek(new Date(activityMs)).getTime() : null;
};

const isOnDemandTaskTemplateSummary = (summary: P1ChatConversationSummary): boolean => {
  const context = getSummaryContext(summary);
  const latestKind =
    typeof context?.recentPreviewLatestKind === 'string'
      ? context.recentPreviewLatestKind.trim().toLowerCase()
      : '';
  return (
    isOnDemandTaskSummary(summary) &&
    (latestKind === 'task_definition' || latestKind === 'draft_task')
  );
};

const compareTaskListSummaries = (
  a: P1ChatConversationSummary,
  b: P1ChatConversationSummary
): number => {
  const aIsOnDemandTemplate = isOnDemandTaskTemplateSummary(a);
  const bIsOnDemandTemplate = isOnDemandTaskTemplateSummary(b);
  if (aIsOnDemandTemplate !== bIsOnDemandTemplate) {
    return aIsOnDemandTemplate ? 1 : -1;
  }
  return compareSummariesByActivityDesc(a, b);
};

const formatWeekRange = (weekStartMs: number): string => {
  const start = new Date(weekStartMs);
  const end = addWeeks(start, 1);
  end.setDate(end.getDate() - 1);
  const sameYear = start.getFullYear() === end.getFullYear();
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
  const endFormatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return `${formatter.format(start)} - ${endFormatter.format(end)}`;
};

const formatTaskSummaryActivity = (activityMs: number): string => {
  if (!activityMs) {
    return 'No activity yet';
  }
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return formatter.format(new Date(activityMs));
};

const formatTaskReviewUpdatedAgo = (timestamp: number | null): string => {
  if (!timestamp) {
    return 'No update yet';
  }
  const diffMs = Math.max(0, Date.now() - timestamp);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diffMs < minute) {
    return 'Last update just now';
  }
  if (diffMs < hour) {
    return `Last update ${Math.floor(diffMs / minute)}m ago`;
  }
  if (diffMs < day) {
    return `Last update ${Math.floor(diffMs / hour)}h ago`;
  }
  return `Last update ${Math.floor(diffMs / day)}d ago`;
};

const TASK_STATUS_COLUMN_OPTIONS: Array<{ id: TaskStatusBucket; label: string }> = [
  { id: 'draft', label: 'Backlog' },
  { id: 'active', label: 'In Progress' },
  { id: 'paused', label: 'Needs Attention' },
  { id: 'completed', label: 'Done' },
];

const TASK_SESSION_HISTORY_LIMIT = INITIAL_SESSION_HISTORY_PAGE_SIZE;
const NEW_TASK_ATTACHMENT_SESSION_ID = 'new-task-dialog';
type NewTaskTriggerMode = 'once' | 'recurring' | 'email' | 'webhook';
type NewTaskFrequency = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';

type NewTaskAttachmentManifestItem = {
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'file';
  localUri?: string;
};

type NewTaskDraft = {
  name: string;
  description: string;
  requestedByEmail: string;
  allowedNotificationRecipientEmails: string[];
  categoriesText: string;
  parentTaskId: string;
  blockedByTaskIdsText: string;
  triggerMode: NewTaskTriggerMode;
  startDate: string;
  timeOfDay: string;
  timezone: string;
  frequency: NewTaskFrequency;
  cronExpression: string;
  emailMailbox: string;
  emailFrom: string;
  emailTo: string;
  emailSubjectIncludes: string;
  webhookEventType: string;
  securityProfileId: string;
  allowedToolsText: string;
  allowedWebsitesText: string;
  attachments?: NewTaskAttachmentManifestItem[];
};

const NEW_TASK_TRIGGER_OPTIONS: Array<{
  id: NewTaskTriggerMode;
  label: string;
  description: string;
  icon: typeof Clock;
}> = [
  { id: 'once', label: 'Run once', description: 'Start at a specific time.', icon: Clock },
  { id: 'recurring', label: 'Recurring', description: 'Repeat on a schedule.', icon: Repeat },
  { id: 'email', label: 'Email', description: 'Launch from matching mail.', icon: Mail },
  { id: 'webhook', label: 'Webhook', description: 'Launch from an event.', icon: Webhook },
];

const NEW_TASK_FREQUENCY_OPTIONS: Array<{ id: NewTaskFrequency; label: string }> = [
  { id: 'daily', label: 'Daily' },
  { id: 'hourly', label: 'Hourly' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'custom', label: 'Custom cron' },
];

const getDefaultNewTaskCategoriesText = (_columnId?: TaskStatusBucket | null): string => '';

const getNewTaskColumnLabel = (columnId?: TaskStatusBucket | null): string =>
  TASK_STATUS_COLUMN_OPTIONS.find(option => option.id === columnId)?.label ?? 'Backlog';

const padDatePart = (value: number): string => String(value).padStart(2, '0');

const getLocalDateInputValue = (date: Date): string =>
  `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`;

const getLocalTimeInputValue = (date: Date): string =>
  `${padDatePart(date.getHours())}:${padDatePart(date.getMinutes())}`;

const getDefaultNewTaskStart = (): { startDate: string; timeOfDay: string; timezone: string } => {
  const start = new Date(Date.now() + 5 * 60 * 1000);
  return {
    startDate: getLocalDateInputValue(start),
    timeOfDay: getLocalTimeInputValue(start),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
};

type TaskSummarySnapshotItem = {
  id: string;
  issueKey: string;
  title: string;
  activityMs: number;
  activityLabel: string;
  dependencyKeys: string[];
  preview: string;
};

type TaskSummarySnapshot = {
  total: number;
  visible: number;
  counts: Map<TaskStatusBucket, number>;
  active: TaskSummarySnapshotItem[];
  needsReview: TaskSummarySnapshotItem[];
  completed: TaskSummarySnapshotItem[];
};

const truncateTaskSummaryPreview = (value: string, maxLength = 180): string => {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, maxLength - 3).trim()}...`;
};

const getTaskReviewTransportStatusReason = (value: string): string | null => {
  const normalized = value.trim().toLowerCase();
  if (normalized.includes('quota') || normalized.includes('rate limit')) {
    return 'quota or rate limit interrupted the review chat';
  }
  if (normalized.includes('pending_execution') || normalized.includes('pending execution')) {
    return 'tool execution is still pending';
  }
  if (
    normalized.startsWith('tool chat did not finish') ||
    normalized.startsWith('tool p1_chat did not finish')
  ) {
    return 'review chat did not finish';
  }
  if (normalized.includes('no output captured yet')) {
    return 'no review output has been captured yet';
  }
  if (normalized.includes('process status: running')) {
    return 'review process is still running';
  }
  return null;
};

const TASK_REVIEW_STREAMING_TODOS = [
  'Inspecting in-progress tasks',
  'Checking needs-attention runs',
  'Reviewing completed handoffs',
  'Looking for flaky tools or quota blockers',
];

type PersistedTaskReviewUpdate = {
  text: string;
  markdown?: string;
  updatedAt: number;
};

const getTaskReviewStorageKey = (
  workspaceId?: string | null,
  agentId?: string | null,
  rangeStartMs?: number | null
): string =>
  `aglit:task-review-update:${workspaceId || 'workspace'}:${agentId || 'agent'}:${rangeStartMs ?? 'range'}`;

const readPersistedTaskReviewUpdate = (
  workspaceId?: string | null,
  agentId?: string | null,
  rangeStartMs?: number | null
): PersistedTaskReviewUpdate | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(
      getTaskReviewStorageKey(workspaceId, agentId, rangeStartMs)
    );
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<PersistedTaskReviewUpdate>;
    if (typeof parsed.text !== 'string' || !parsed.text.trim()) {
      return null;
    }
    return {
      text: parsed.text.trim(),
      markdown: typeof parsed.markdown === 'string' ? parsed.markdown : undefined,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
};

const persistTaskReviewUpdate = (
  workspaceId: string | null | undefined,
  agentId: string | null | undefined,
  rangeStartMs: number,
  update: PersistedTaskReviewUpdate
): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(
      getTaskReviewStorageKey(workspaceId, agentId, rangeStartMs),
      JSON.stringify(update)
    );
  } catch {
    // Header updates are best effort; localStorage failures should not break task pages.
  }
};

const extractTaskReviewStatusText = (value: string): string => {
  const lines = value
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const statusLine = lines.find(line => /^status\s*:/i.test(line));
  if (statusLine) {
    return statusLine.replace(/^status\s*:\s*/i, '').trim();
  }
  const firstNonTodo = lines.find(line => !/^[-*]\s*\[[ x-]\]/i.test(line));
  return firstNonTodo ?? value;
};

const readTaskReviewTextCandidate = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  for (const key of [
    'responseText',
    'finalMessage',
    'lastAssistantMessage',
    'message',
    'text',
    'content',
    'response',
    'result',
  ]) {
    const nested = readTaskReviewTextCandidate(record[key]);
    if (nested) {
      return nested;
    }
  }
  if (Array.isArray(record.content)) {
    for (const item of record.content) {
      const nested = readTaskReviewTextCandidate(item);
      if (nested) {
        return nested;
      }
    }
  }
  const meta = record._meta;
  if (meta && typeof meta === 'object') {
    const nested = readTaskReviewTextCandidate(meta);
    if (nested) {
      return nested;
    }
  }
  return null;
};

const formatTaskSummaryMarkdownList = (
  items: TaskSummarySnapshotItem[],
  emptyText: string
): string => {
  if (items.length === 0) {
    return `- ${emptyText}`;
  }
  return items
    .map(item => {
      const dependencyText =
        item.dependencyKeys.length > 0 ? ` Waiting on ${item.dependencyKeys.join(', ')}.` : '';
      const previewText = item.preview ? ` ${item.preview}` : '';
      return `- **${item.issueKey}** ${item.title} (${item.activityLabel}).${dependencyText}${previewText}`;
    })
    .join('\n');
};

const buildTaskHeaderUpdatePrompt = (input: {
  agentName: string;
  workspaceName: string;
  rangeLabel: string;
  activeTaskInventory: string;
  workspaceId?: string | null;
  deviceId?: string | null;
}): string => {
  const workspaceId = input.workspaceId?.trim();
  const deviceId = input.deviceId?.trim();
  return [
    `Review every active task and recent task chat for ${input.agentName} in the ${input.workspaceName || 'current'} workspace during ${input.rangeLabel}.`,
    'Return a detailed consolidated update covering every active task in the selected date range.',
    'For each active task, include its issue key/title, concrete progress, and any blocker, error, issue, or missing proof. Do not omit tasks to keep the answer short.',
    'Format exactly as:',
    'Status: one sentence under 180 characters',
    'Todos:',
    '- [x] Reviewed in-progress tasks',
    '- [ ] Follow-up item or blocker',
    'Blockers: one short sentence, or "None".',
    'Focus on what is stuck, why it is stuck, which tasks need attention, and which tools or flows looked flaky or slowed the agent down.',
    'Call out duplicate active tasks, stale in-progress work, completed-looking tasks without final user replies or proof, quota/rate-limit blockers, pending tool executions, missing browser/MCP/terminal capabilities, and unclear recovery hints when present.',
    'If a tool is flaky, name the tool/action and the operator-visible symptom, then recommend the next concrete recovery step.',
    'Mention completed work only if it changes the operator decision. Do not repeat status counts.',
    'Do not include markdown headings, raw tool output, or screenshots.',
    `Selected range: ${input.rangeLabel}`,
    'Active task inventory (every item must be addressed):',
    input.activeTaskInventory,
    workspaceId ? `Workspace ID: ${workspaceId}` : '',
    deviceId ? `Device ID: ${deviceId}` : '',
  ]
    .filter(Boolean)
    .join('\n');
};

const buildInitialNewTaskDraft = (
  currentUserEmail?: string | null,
  columnId?: TaskStatusBucket | null
): NewTaskDraft => {
  const defaultStart = getDefaultNewTaskStart();
  const normalizedRequesterEmail = currentUserEmail?.trim().toLowerCase() || '';
  return {
    name: '',
    description: '',
    requestedByEmail: normalizedRequesterEmail,
    allowedNotificationRecipientEmails: normalizedRequesterEmail ? [normalizedRequesterEmail] : [],
    categoriesText: getDefaultNewTaskCategoriesText(columnId),
    parentTaskId: '',
    blockedByTaskIdsText: '',
    triggerMode: 'once',
    startDate: defaultStart.startDate,
    timeOfDay: defaultStart.timeOfDay,
    timezone: defaultStart.timezone,
    frequency: 'daily',
    cronExpression: '',
    emailMailbox: '',
    emailFrom: '',
    emailTo: '',
    emailSubjectIncludes: '',
    webhookEventType: '',
    securityProfileId: '',
    allowedToolsText: '',
    allowedWebsitesText: '',
  };
};

const parseNewTaskListText = (value: string): string[] =>
  Array.from(
    new Set(
      value
        .split(',')
        .map(item => item.trim())
        .filter(Boolean)
    )
  );

const buildNewTaskTrigger = (draft: NewTaskDraft): TaskTrigger[] => {
  const startDate = draft.startDate || getDefaultNewTaskStart().startDate;
  const timeOfDay = draft.timeOfDay || getDefaultNewTaskStart().timeOfDay;
  const timezone = draft.timezone.trim() || getDefaultNewTaskStart().timezone;
  if (draft.triggerMode === 'email') {
    return [
      {
        type: 'email',
        mailbox: draft.emailMailbox.trim() || 'default',
        from: draft.emailFrom.trim() || undefined,
        to: draft.emailTo.trim() || undefined,
        subjectIncludes: draft.emailSubjectIncludes.trim() || undefined,
        allowPolicy: 'matched',
      } as unknown as TaskTrigger,
    ];
  }
  if (draft.triggerMode === 'webhook') {
    return [
      {
        type: 'webhook',
        eventType: draft.webhookEventType.trim() || 'task.triggered',
      } as TaskTrigger,
    ];
  }
  return [
    {
      type: 'time',
      frequency: draft.triggerMode === 'recurring' ? draft.frequency : 'once',
      startDate,
      timeOfDay,
      timezone,
      ...(draft.triggerMode === 'recurring' &&
      draft.frequency === 'custom' &&
      draft.cronExpression.trim()
        ? { cronExpression: draft.cronExpression.trim() }
        : {}),
      runOnNextAvailability: true,
    } as TaskTrigger,
  ];
};

const buildNewTaskAttachmentSummary = (
  attachments: NewTaskAttachmentManifestItem[] | undefined
): string => {
  if (!attachments || attachments.length === 0) {
    return '';
  }
  const lines = attachments.map(attachment => {
    const sizeLabel = Number.isFinite(attachment.size) ? `, ${attachment.size} bytes` : '';
    return `- ${attachment.name} (${attachment.mimeType || attachment.kind}${sizeLabel})`;
  });
  return ['Attached context files:', ...lines].join('\n');
};

const buildNewTaskMessage = (draft: NewTaskDraft): string =>
  [
    draft.description.trim() || draft.name.trim(),
    '',
    `Task title: ${draft.name.trim()}`,
    draft.categoriesText.trim() ? `Task tags: ${draft.categoriesText.trim()}` : '',
    buildNewTaskAttachmentSummary(draft.attachments),
    'Use this task title, description, tags, and attachment manifest as the canonical chat/task identity. Keep the chat title one-to-one with the task title unless you improve a vague title into a specific Linear/Jira-style outcome name that names the exact feature, symptom, artifact, or operational result. Do not rename recovery work to vague "Continue ..." titles. If this request contains multiple independent features, create separate clearly titled tasks. If a task depends on another task, record the dependency and wait for the prerequisite to complete before starting.',
    'Please complete this task end to end, verify the result whenever possible, and include proof such as screenshots, file paths, or URLs in the final response.',
  ]
    .filter(Boolean)
    .join('\n');

const buildNewTaskAttachmentManifestItem = (
  attachment: PendingAttachmentState
): NewTaskAttachmentManifestItem => {
  const mimeType = attachment.mimeType || attachment.file.type || 'application/octet-stream';
  return {
    name: attachment.name || attachment.file.name || 'attachment',
    mimeType,
    size: attachment.size ?? attachment.file.size,
    kind: mimeType.startsWith('image/') ? 'image' : 'file',
    ...(attachment.previewUrl ? { localUri: attachment.previewUrl } : {}),
  };
};

const buildNewTaskSequence = (
  draft: NewTaskDraft,
  agentId: string | undefined
): TaskSequenceGraph => {
  const allowedToolIds = parseNewTaskListText(draft.allowedToolsText);
  const allowedWebsites = parseNewTaskListText(draft.allowedWebsitesText);
  const securityProfileId = draft.securityProfileId.trim();
  const metadata: Record<string, unknown> = {
    suppressDesktopFocus: true,
    requiresVerificationProof: true,
  };
  if (draft.attachments && draft.attachments.length > 0) {
    metadata.attachmentManifest = draft.attachments;
  }
  if (securityProfileId) {
    metadata.securityProfileId = securityProfileId;
  }
  if (allowedToolIds.length > 0) {
    metadata.allowedToolIds = allowedToolIds;
  }
  if (allowedWebsites.length > 0) {
    metadata.allowedWebsites = allowedWebsites;
  }
  return {
    tool: {
      id: `create-chat-${Date.now()}`,
      type: 'call-tool',
      label: 'Create chat',
      description: 'Send the task request to an agent',
      config: {
        toolId: 'p1_chat',
        agentId: agentId?.trim() || 'root-agent',
        arguments: {
          action: 'send_message',
          message: buildNewTaskMessage(draft),
          ...(draft.attachments && draft.attachments.length > 0
            ? { attachments: draft.attachments }
            : {}),
          create_session_id: '{{workflow.runId}}',
        },
        metadata,
      },
    },
  } as TaskSequenceGraph;
};

type NewTaskDialogProps = {
  open: boolean;
  creating: boolean;
  agentName: string;
  workspaceName: string;
  currentUserEmail?: string | null;
  notificationRecipientOptions: TaskNotificationRecipientOption[];
  notificationRecipientsLoading: boolean;
  defaultColumnId?: TaskStatusBucket | null;
  onClose: () => void;
  onSubmit: (draft: NewTaskDraft) => void | Promise<void>;
};

const NEW_TASK_INPUT_CLASS =
  'h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10 disabled:cursor-not-allowed disabled:bg-neutral-100 disabled:text-neutral-400';

const NewTaskFieldLabel = ({ children }: { children: React.ReactNode }): React.ReactElement => (
  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
    {children}
  </span>
);

const NewTaskDialog = React.memo(function NewTaskDialog({
  open,
  creating,
  agentName,
  workspaceName,
  currentUserEmail,
  notificationRecipientOptions,
  notificationRecipientsLoading,
  defaultColumnId,
  onClose,
  onSubmit,
}: NewTaskDialogProps) {
  const [draft, setDraft] = React.useState<NewTaskDraft>(() =>
    buildInitialNewTaskDraft(currentUserEmail, defaultColumnId)
  );
  const pendingAttachments = useAttachmentStore(state =>
    normalizePendingAttachments(state.attachments[NEW_TASK_ATTACHMENT_SESSION_ID])
  );

  React.useEffect(() => {
    if (open) {
      setDraft(buildInitialNewTaskDraft(currentUserEmail, defaultColumnId));
      useAttachmentStore.getState().clearPendingAttachment(NEW_TASK_ATTACHMENT_SESSION_ID);
    }
  }, [currentUserEmail, defaultColumnId, open]);

  React.useEffect(() => {
    if (!open || typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !creating) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [creating, onClose, open]);

  if (!open) {
    return null;
  }

  const taskName = draft.name.trim();
  const taskDescription = draft.description.trim();
  const defaultColumnLabel = getNewTaskColumnLabel(defaultColumnId);
  const canCreateTask =
    taskName.length > 0 && (taskDescription.length > 0 || pendingAttachments.length > 0);
  const timeTriggerActive = draft.triggerMode === 'once' || draft.triggerMode === 'recurring';
  const requesterEmail = draft.requestedByEmail.trim().toLowerCase();
  const additionalRecipientOptions = notificationRecipientOptions.filter(
    option => option.userEmail !== requesterEmail
  );

  const toggleNotificationRecipient = (email: string) => {
    const normalizedEmail = email.trim().toLowerCase();
    setDraft(current => {
      const next = new Set(normalizeEmailList(current.allowedNotificationRecipientEmails));
      if (next.has(normalizedEmail)) {
        next.delete(normalizedEmail);
      } else {
        next.add(normalizedEmail);
      }
      if (requesterEmail) {
        next.add(requesterEmail);
      }
      return {
        ...current,
        requestedByEmail: requesterEmail,
        allowedNotificationRecipientEmails: Array.from(next),
      };
    });
  };

  const handleSubmit = async (event?: React.FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!canCreateTask || creating) {
      return;
    }
    const attachments =
      pendingAttachments.length > 0
        ? pendingAttachments.map(buildNewTaskAttachmentManifestItem)
        : undefined;
    await onSubmit({
      ...draft,
      name: taskName,
      description: taskDescription,
      requestedByEmail: requesterEmail,
      allowedNotificationRecipientEmails: normalizeEmailList([
        requesterEmail,
        ...draft.allowedNotificationRecipientEmails,
      ]),
      attachments,
      categoriesText: draft.categoriesText.trim(),
      parentTaskId: draft.parentTaskId.trim(),
      blockedByTaskIdsText: draft.blockedByTaskIdsText.trim(),
      cronExpression: draft.cronExpression.trim(),
      emailMailbox: draft.emailMailbox.trim(),
      emailFrom: draft.emailFrom.trim(),
      emailTo: draft.emailTo.trim(),
      emailSubjectIncludes: draft.emailSubjectIncludes.trim(),
      webhookEventType: draft.webhookEventType.trim(),
      securityProfileId: draft.securityProfileId.trim(),
      allowedToolsText: draft.allowedToolsText.trim(),
      allowedWebsitesText: draft.allowedWebsitesText.trim(),
    });
    useAttachmentStore.getState().clearPendingAttachment(NEW_TASK_ATTACHMENT_SESSION_ID);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 px-2 py-3 backdrop-blur-sm sm:px-4 sm:py-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-task-dialog-title"
        className="flex max-h-[calc(100vh-1rem)] w-full max-w-[1180px] flex-col overflow-hidden rounded-lg border border-neutral-200 bg-white text-neutral-950 shadow-2xl sm:max-h-[calc(100vh-2rem)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-neutral-100 px-4 py-3 sm:gap-4 sm:px-6 sm:py-5">
          <div className="min-w-0">
            <h2
              id="new-task-dialog-title"
              className="text-lg font-semibold leading-6 sm:text-xl sm:leading-7"
            >
              New task
            </h2>
            <p className="mt-1 text-xs leading-4 text-neutral-500 sm:text-sm sm:leading-5">
              Compose a task-backed chat for {agentName} in {workspaceName}. Target:{' '}
              {defaultColumnLabel}.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={creating}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-50"
            aria-label="Close new task dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-neutral-50 px-3 py-3 sm:space-y-5 sm:px-6 sm:py-5">
            <div className="rounded-lg border border-neutral-200 bg-white p-3 shadow-sm sm:p-4">
              <label className="block">
                <NewTaskFieldLabel>Title</NewTaskFieldLabel>
                <input
                  autoFocus
                  value={draft.name}
                  onChange={event =>
                    setDraft(current => ({ ...current, name: event.target.value }))
                  }
                  placeholder="Name the exact outcome"
                  className="h-11 w-full rounded-lg border border-neutral-200 bg-white px-3 text-base font-semibold text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10 sm:h-12 sm:text-lg"
                  disabled={creating}
                />
              </label>
              <div className="mt-4 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
                <NewTaskFieldLabel>Notifications</NewTaskFieldLabel>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                  <div>
                    <span className="block text-xs font-medium text-neutral-500">Requester</span>
                    <div className="mt-1 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm font-medium text-neutral-900">
                      {requesterEmail || currentUserEmail?.trim() || 'Sign in required'}
                    </div>
                    <p className="mt-1 text-xs text-neutral-500">
                      The requester is always included in task notifications.
                    </p>
                  </div>
                  <div>
                    <span className="block text-xs font-medium text-neutral-500">
                      Additional workspace members
                    </span>
                    <div className="mt-1 max-h-32 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-2">
                      {notificationRecipientsLoading ? (
                        <div className="flex items-center gap-2 px-1 py-2 text-xs text-neutral-500">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Loading workspace members
                        </div>
                      ) : additionalRecipientOptions.length === 0 ? (
                        <p className="px-1 py-2 text-xs text-neutral-500">
                          No additional scoped members available for this workspace.
                        </p>
                      ) : (
                        additionalRecipientOptions.map(option => {
                          const checked = draft.allowedNotificationRecipientEmails.includes(
                            option.userEmail
                          );
                          return (
                            <label
                              key={option.userId}
                              className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-neutral-50"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={creating}
                                onChange={() => toggleNotificationRecipient(option.userEmail)}
                                className="mt-0.5 h-4 w-4 rounded border-neutral-300 text-neutral-900 focus:ring-neutral-900"
                              />
                              <span className="min-w-0">
                                <span className="block truncate font-medium text-neutral-900">
                                  {option.userEmail}
                                </span>
                                {option.roles.length > 0 ? (
                                  <span className="block truncate text-xs text-neutral-500">
                                    {option.roles.join(', ')}
                                  </span>
                                ) : null}
                              </span>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              </div>
              <div className="mt-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    Detailed task description
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500">
                    <Upload className="h-3.5 w-3.5" />
                    Drop, paste, or attach files
                  </span>
                </div>
                <div className="rounded-lg border border-dashed border-neutral-300 bg-neutral-50 px-3 pb-1 pt-3 transition focus-within:border-neutral-400 focus-within:bg-white">
                  <ChatInputPanel
                    sessionId={NEW_TASK_ATTACHMENT_SESSION_ID}
                    showUnsafeWarning={false}
                    followUpMessage={draft.description}
                    placeholder="Describe the task in detail. Include acceptance criteria, context, links, and what the agent should verify."
                    onMessageChange={value =>
                      setDraft(current => ({ ...current, description: value }))
                    }
                    onSendClick={() => {
                      void handleSubmit();
                    }}
                    followUpDisabled={!canCreateTask || creating}
                    showEnqueueButtonOverride={false}
                    layout="inline"
                    voiceInputMode="dictation"
                    voiceModeActiveOverride={false}
                    isLoadingOverride={creating}
                    allowAppCapture={false}
                    allowCameraCapture={false}
                    allowAudioCapture={false}
                    allowVideoCapture={false}
                    allowSketchCapture={false}
                  />
                </div>
              </div>
            </div>
            <div className="rounded-lg border border-neutral-200 bg-white p-3 shadow-sm sm:p-4">
              <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
                <fieldset className="block">
                  <legend>
                    <NewTaskFieldLabel>Trigger</NewTaskFieldLabel>
                  </legend>
                  <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                    {NEW_TASK_TRIGGER_OPTIONS.map(option => {
                      const selected = draft.triggerMode === option.id;
                      const Icon = option.icon;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() =>
                            setDraft(current => ({
                              ...current,
                              triggerMode: option.id,
                            }))
                          }
                          disabled={creating}
                          className={`min-h-[4.25rem] rounded-lg border px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-[5rem] sm:px-3 ${
                            selected
                              ? 'border-neutral-950 bg-neutral-950 text-white shadow-sm'
                              : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 hover:bg-neutral-50'
                          }`}
                        >
                          <span className="mb-2 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-current/10">
                            <Icon className="h-4 w-4" />
                          </span>
                          <span className="block text-sm font-semibold leading-5">
                            {option.label}
                          </span>
                          <span
                            className={`mt-0.5 block text-xs leading-4 ${
                              selected ? 'text-white/70' : 'text-neutral-500'
                            }`}
                          >
                            {option.description}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
                <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3">
                  <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    <CalendarClock className="h-3.5 w-3.5" />
                    Start at
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="sr-only">Start date</span>
                      <input
                        type="date"
                        value={draft.startDate}
                        onChange={event =>
                          setDraft(current => ({ ...current, startDate: event.target.value }))
                        }
                        className={NEW_TASK_INPUT_CLASS}
                        disabled={creating || !timeTriggerActive}
                      />
                    </label>
                    <label className="block">
                      <span className="sr-only">Start time</span>
                      <input
                        type="time"
                        value={draft.timeOfDay}
                        onChange={event =>
                          setDraft(current => ({ ...current, timeOfDay: event.target.value }))
                        }
                        className={NEW_TASK_INPUT_CLASS}
                        disabled={creating || !timeTriggerActive}
                      />
                    </label>
                  </div>
                  {timeTriggerActive ? (
                    <label className="mt-2 block">
                      <span className="sr-only">Timezone</span>
                      <input
                        value={draft.timezone}
                        onChange={event =>
                          setDraft(current => ({ ...current, timezone: event.target.value }))
                        }
                        placeholder="America/Los_Angeles"
                        className={NEW_TASK_INPUT_CLASS}
                        disabled={creating}
                      />
                    </label>
                  ) : null}
                </div>
              </div>
              {draft.triggerMode === 'recurring' ? (
                <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                  <fieldset className="block">
                    <legend className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                      Frequency
                    </legend>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {NEW_TASK_FREQUENCY_OPTIONS.map(option => (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() =>
                            setDraft(current => ({
                              ...current,
                              frequency: option.id,
                            }))
                          }
                          disabled={creating}
                          className={`h-10 rounded-lg border px-3 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                            draft.frequency === option.id
                              ? 'border-neutral-950 bg-neutral-950 text-white shadow-sm'
                              : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 hover:bg-neutral-50'
                          }`}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                      Cron
                    </span>
                    <input
                      value={draft.cronExpression}
                      onChange={event =>
                        setDraft(current => ({ ...current, cronExpression: event.target.value }))
                      }
                      placeholder="Optional for custom schedules"
                      className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                      disabled={creating || draft.frequency !== 'custom'}
                    />
                  </label>
                </div>
              ) : null}
              {draft.triggerMode === 'email' ? (
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                      Mailbox
                    </span>
                    <input
                      value={draft.emailMailbox}
                      onChange={event =>
                        setDraft(current => ({ ...current, emailMailbox: event.target.value }))
                      }
                      placeholder="default"
                      className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                      disabled={creating}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                      Subject contains
                    </span>
                    <input
                      value={draft.emailSubjectIncludes}
                      onChange={event =>
                        setDraft(current => ({
                          ...current,
                          emailSubjectIncludes: event.target.value,
                        }))
                      }
                      placeholder="Optional"
                      className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                      disabled={creating}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                      From
                    </span>
                    <input
                      value={draft.emailFrom}
                      onChange={event =>
                        setDraft(current => ({ ...current, emailFrom: event.target.value }))
                      }
                      placeholder="Optional sender"
                      className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                      disabled={creating}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                      To
                    </span>
                    <input
                      value={draft.emailTo}
                      onChange={event =>
                        setDraft(current => ({ ...current, emailTo: event.target.value }))
                      }
                      placeholder="Optional recipient"
                      className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                      disabled={creating}
                    />
                  </label>
                </div>
              ) : null}
              {draft.triggerMode === 'webhook' ? (
                <label className="mt-3 block">
                  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    Event type
                  </span>
                  <input
                    value={draft.webhookEventType}
                    onChange={event =>
                      setDraft(current => ({ ...current, webhookEventType: event.target.value }))
                    }
                    placeholder="task.triggered"
                    className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                    disabled={creating}
                  />
                </label>
              ) : null}
            </div>
            <div className="rounded-lg border border-neutral-200 bg-white p-3 shadow-sm sm:p-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    Tags
                  </span>
                  <input
                    value={draft.categoriesText}
                    onChange={event =>
                      setDraft(current => ({ ...current, categoriesText: event.target.value }))
                    }
                    placeholder="on-demand, launch"
                    className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                    disabled={creating}
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    Parent
                  </span>
                  <input
                    value={draft.parentTaskId}
                    onChange={event =>
                      setDraft(current => ({ ...current, parentTaskId: event.target.value }))
                    }
                    placeholder="TASK-12 or task id"
                    className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                    disabled={creating}
                  />
                </label>
              </div>
              <label className="mt-4 block">
                <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                  Blocked by
                </span>
                <input
                  value={draft.blockedByTaskIdsText}
                  onChange={event =>
                    setDraft(current => ({ ...current, blockedByTaskIdsText: event.target.value }))
                  }
                  placeholder="Comma-separated task ids"
                  className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                  disabled={creating}
                />
              </label>
            </div>
            <details className="rounded-lg border border-neutral-200 bg-white shadow-sm">
              <summary className="cursor-pointer px-3 py-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">
                Advanced
              </summary>
              <div className="grid gap-4 border-t border-neutral-100 p-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    Security profile
                  </span>
                  <input
                    value={draft.securityProfileId}
                    onChange={event =>
                      setDraft(current => ({ ...current, securityProfileId: event.target.value }))
                    }
                    placeholder="default, browser-only, restricted"
                    className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                    disabled={creating}
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    Allowed tools
                  </span>
                  <input
                    value={draft.allowedToolsText}
                    onChange={event =>
                      setDraft(current => ({ ...current, allowedToolsText: event.target.value }))
                    }
                    placeholder="p1_chat, p1_browser"
                    className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                    disabled={creating}
                  />
                </label>
                <label className="block sm:col-span-2">
                  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    Allowed websites
                  </span>
                  <input
                    value={draft.allowedWebsitesText}
                    onChange={event =>
                      setDraft(current => ({
                        ...current,
                        allowedWebsitesText: event.target.value,
                      }))
                    }
                    placeholder="app.aglit.ai, github.com"
                    className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                    disabled={creating}
                  />
                </label>
              </div>
            </details>
          </div>
          <div className="flex items-center justify-stretch gap-2 border-t border-neutral-100 bg-neutral-50 px-3 py-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] sm:justify-end sm:px-5 sm:py-4 sm:pb-4">
            <button
              type="button"
              onClick={onClose}
              disabled={creating}
              className="inline-flex h-10 flex-1 items-center justify-center rounded-lg border border-neutral-200 bg-white px-4 text-sm font-semibold text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canCreateTask || creating}
              className="inline-flex h-10 flex-[1.2] items-center justify-center gap-2 rounded-lg bg-neutral-950 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-300 sm:flex-none"
            >
              {creating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              <span>Create task</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
});

type TaskSettingsPriority = '' | 'p0' | 'p1' | 'p2';

type TaskSettingsDraft = {
  name: string;
  description: string;
  status: TaskStatusBucket;
  priority: TaskSettingsPriority;
  categoriesText: string;
  parentTaskId: string;
  blockedByTaskIdsText: string;
};

const getTaskSettingsRecord = (summary: P1ChatConversationSummary): Record<string, unknown> => {
  const context = getSummaryContext(summary);
  return context?.task && typeof context.task === 'object'
    ? (context.task as Record<string, unknown>)
    : {};
};

const buildInitialTaskSettingsDraft = (summary: P1ChatConversationSummary): TaskSettingsDraft => {
  const context = getSummaryContext(summary);
  const task = getTaskSettingsRecord(summary);
  const priorityValue = readTrimmedString(task.priority) ?? readTrimmedString(context?.priority);
  const priority: TaskSettingsPriority =
    priorityValue === 'p0' || priorityValue === 'p1' || priorityValue === 'p2' ? priorityValue : '';
  const categories = normalizeTaskCategoryList(task.categories ?? context?.categories);
  const description =
    sanitizeTaskPresentationText(readTrimmedString(task.description)) ||
    sanitizeTaskPresentationText(readTrimmedString(context?.recentPreviewFirstMessage)) ||
    '';
  return {
    name:
      sanitizeTaskPresentationText(readTrimmedString(task.name)) ||
      sanitizeTaskPresentationText(summary.title) ||
      summary.id,
    description,
    status: getTaskStatusBucket(summary),
    priority,
    categoriesText: categories.join(', '),
    parentTaskId:
      readTrimmedString(task.parentTaskId) ?? readTrimmedString(context?.parentTaskId) ?? '',
    blockedByTaskIdsText: getTaskDependencyIds(summary).join(', '),
  };
};

type TaskSettingsDialogProps = {
  summary: P1ChatConversationSummary | null;
  issueKey?: string;
  busyAction: 'save' | 'cancel' | 'duplicate' | null;
  onClose: () => void;
  onSave: (draft: TaskSettingsDraft) => Promise<void>;
  onCancelTask: () => Promise<void>;
  onMarkDuplicate: () => Promise<void>;
};

const TaskSettingsDialog = React.memo(function TaskSettingsDialog({
  summary,
  issueKey,
  busyAction,
  onClose,
  onSave,
  onCancelTask,
  onMarkDuplicate,
}: TaskSettingsDialogProps) {
  const [draft, setDraft] = React.useState<TaskSettingsDraft | null>(null);
  React.useEffect(() => {
    setDraft(summary ? buildInitialTaskSettingsDraft(summary) : null);
  }, [summary]);
  React.useEffect(() => {
    if (!summary || typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyAction) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [busyAction, onClose, summary]);
  if (!summary || !draft) {
    return null;
  }
  const isBusy = busyAction != null;
  const taskLabel = issueKey || summary.id;
  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.name.trim() || isBusy) {
      return;
    }
    await onSave({
      ...draft,
      name: draft.name.trim(),
      description: draft.description.trim(),
      categoriesText: draft.categoriesText.trim(),
      parentTaskId: draft.parentTaskId.trim(),
      blockedByTaskIdsText: draft.blockedByTaskIdsText.trim(),
    });
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 px-2 py-3 backdrop-blur-sm sm:px-4 sm:py-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-settings-dialog-title"
        className="flex max-h-[calc(100vh-1rem)] w-full max-w-[900px] flex-col overflow-hidden rounded-lg border border-neutral-200 bg-white text-neutral-950 shadow-2xl sm:max-h-[calc(100vh-2rem)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-neutral-100 px-4 py-4 sm:px-6 sm:py-5">
          <div className="min-w-0">
            <h2
              id="task-settings-dialog-title"
              className="text-lg font-semibold leading-6 sm:text-xl"
            >
              Task settings
            </h2>
            <p className="mt-1 text-xs font-medium text-neutral-500 sm:text-sm">
              Configure {taskLabel}. Changes are saved to the task definition and its audit history.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 disabled:opacity-50"
            aria-label="Close task settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-neutral-50 px-3 py-4 sm:px-6 sm:py-5">
            <section className="rounded-lg border border-neutral-200 bg-white p-4 shadow-sm">
              <label className="block">
                <NewTaskFieldLabel>Title</NewTaskFieldLabel>
                <input
                  autoFocus
                  value={draft.name}
                  onChange={event =>
                    setDraft(current =>
                      current ? { ...current, name: event.target.value } : current
                    )
                  }
                  className="h-12 w-full rounded-lg border border-neutral-200 bg-white px-3 text-lg font-semibold text-neutral-950 outline-none transition focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                  disabled={isBusy}
                />
              </label>
              <label className="mt-4 block">
                <NewTaskFieldLabel>Description</NewTaskFieldLabel>
                <textarea
                  value={draft.description}
                  onChange={event =>
                    setDraft(current =>
                      current ? { ...current, description: event.target.value } : current
                    )
                  }
                  rows={5}
                  className="w-full resize-y rounded-lg border border-neutral-200 bg-white px-3 py-2.5 text-sm leading-6 text-neutral-900 outline-none transition focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                  placeholder="Describe the outcome and acceptance criteria"
                  disabled={isBusy}
                />
              </label>
            </section>
            <section className="grid gap-4 rounded-lg border border-neutral-200 bg-white p-4 shadow-sm sm:grid-cols-2">
              <label className="block">
                <NewTaskFieldLabel>Status</NewTaskFieldLabel>
                <select
                  value={draft.status}
                  onChange={event =>
                    setDraft(current =>
                      current
                        ? { ...current, status: event.target.value as TaskStatusBucket }
                        : current
                    )
                  }
                  className={NEW_TASK_INPUT_CLASS}
                  disabled={isBusy}
                >
                  {TASK_STATUS_COLUMN_OPTIONS.map(option => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <NewTaskFieldLabel>Priority</NewTaskFieldLabel>
                <select
                  value={draft.priority}
                  onChange={event =>
                    setDraft(current =>
                      current
                        ? { ...current, priority: event.target.value as TaskSettingsPriority }
                        : current
                    )
                  }
                  className={NEW_TASK_INPUT_CLASS}
                  disabled={isBusy}
                >
                  <option value="">Default</option>
                  <option value="p0">P0 — Urgent / blocking</option>
                  <option value="p1">P1 — Important</option>
                  <option value="p2">P2 — Normal follow-up</option>
                </select>
              </label>
              <label className="block sm:col-span-2">
                <NewTaskFieldLabel>Categories</NewTaskFieldLabel>
                <input
                  value={draft.categoriesText}
                  onChange={event =>
                    setDraft(current =>
                      current ? { ...current, categoriesText: event.target.value } : current
                    )
                  }
                  placeholder="Comma-separated categories"
                  className={NEW_TASK_INPUT_CLASS}
                  disabled={isBusy}
                />
              </label>
              <label className="block">
                <NewTaskFieldLabel>Parent task</NewTaskFieldLabel>
                <input
                  value={draft.parentTaskId}
                  onChange={event =>
                    setDraft(current =>
                      current ? { ...current, parentTaskId: event.target.value } : current
                    )
                  }
                  placeholder="Task or ticket ID"
                  className={NEW_TASK_INPUT_CLASS}
                  disabled={isBusy}
                />
              </label>
              <label className="block">
                <NewTaskFieldLabel>Blocked by</NewTaskFieldLabel>
                <input
                  value={draft.blockedByTaskIdsText}
                  onChange={event =>
                    setDraft(current =>
                      current ? { ...current, blockedByTaskIdsText: event.target.value } : current
                    )
                  }
                  placeholder="Comma-separated task or ticket IDs"
                  className={NEW_TASK_INPUT_CLASS}
                  disabled={isBusy}
                />
              </label>
            </section>
            <section className="rounded-lg border border-red-200 bg-red-50/70 p-4">
              <NewTaskFieldLabel>Resolve task</NewTaskFieldLabel>
              <p className="text-sm leading-5 text-neutral-600">
                Keep audit history while ending this task with an explicit resolution.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void onMarkDuplicate()}
                  disabled={isBusy}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-neutral-300 bg-white px-3 text-sm font-semibold text-neutral-700 transition hover:bg-neutral-50 disabled:opacity-50"
                >
                  {busyAction === 'duplicate' ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : null}
                  Mark as duplicate
                </button>
                <button
                  type="button"
                  onClick={() => void onCancelTask()}
                  disabled={isBusy}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-red-300 bg-white px-3 text-sm font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-50"
                >
                  {busyAction === 'cancel' ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : null}
                  Cancel task
                </button>
              </div>
            </section>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-neutral-100 bg-white px-4 py-3 sm:px-6 sm:py-4">
            <button
              type="button"
              onClick={onClose}
              disabled={isBusy}
              className="inline-flex h-10 items-center justify-center rounded-lg border border-neutral-200 bg-white px-4 text-sm font-semibold text-neutral-700 transition hover:bg-neutral-50 disabled:opacity-50"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={isBusy || !draft.name.trim()}
              className="inline-flex h-10 items-center justify-center rounded-lg bg-neutral-950 px-4 text-sm font-semibold text-white transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:bg-neutral-300"
            >
              {busyAction === 'save' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Save changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
});

export const TasksPage = React.memo(function TasksPage() {
  const tasksView = useTasksSurfaceStore(state => state.view);
  const setTasksView = useTasksSurfaceStore(state => state.setView);
  const focusedTaskId = useTasksSurfaceStore(state => state.focusedTaskId);
  const setFocusedTaskId = useTasksSurfaceStore(state => state.setFocusedTaskId);
  const hydrateTasksViewFromLocation = useTasksSurfaceStore(state => state.hydrateFromLocation);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const pendingTaskNavigation = usePageStore(state => state.pendingTaskNavigation);
  const consumeTaskNavigation = usePageStore(state => state.consumeTaskNavigation);
  const remoteHeaderDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const onRefreshRemoteHeaderDevices = useRemoteBootstrapStore(
    state => state.onRefreshRemoteHeaderDevices
  );
  const onSelectRemoteHeaderDevice = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderDevice
  );
  const onDeleteRemoteHeaderDevice = useRemoteBootstrapStore(
    state => state.onDeleteRemoteHeaderDevice
  );
  const onSelectRemoteHeaderWorkspace = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderWorkspace
  );
  const onSelectRemoteHeaderDeviceWorkspace = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderDeviceWorkspace
  );
  const replaceRemoteRoute = useRemoteRouteStore(state => state.replaceRoute);
  const pushRemoteRoute = useRemoteRouteStore(state => state.pushRoute);
  const taskSummaries = useSessionHistoryStore(state => state.summaries);
  const sessionTasksLoading = useSessionHistoryStore(state => state.loading);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const {
    selectedWorkspace,
    refreshWorkspaces,
    refreshing,
    setSelectedWorkspaceId,
    headerWorkspaces,
    selectedHeaderWorkspaceId,
    workspaceId: selectedWorkspaceTaskScopeId,
    deviceId: taskDeviceId,
    primaryAgentId: taskAgentId,
    primaryAgentName,
    isRemoteScopedPage,
  } = useRemoteWorkspaceSelection();
  const { user } = useAuth();
  const [taskSearch, setTaskSearch] = React.useState('');
  const [mobileTaskSearchOpen, setMobileTaskSearchOpen] = React.useState(false);
  const currentWeekStartMs = React.useMemo(() => startOfWeek(new Date()).getTime(), []);
  const [selectedWeekStartMs, setSelectedWeekStartMs] = React.useState(currentWeekStartMs);
  const [userSelectedWeek, setUserSelectedWeek] = React.useState(false);
  const [notificationRecipientOptions, setNotificationRecipientOptions] = React.useState<
    TaskNotificationRecipientOption[]
  >([]);
  const [notificationRecipientsLoading, setNotificationRecipientsLoading] = React.useState(false);
  const [taskSummaryOpen, setTaskSummaryOpen] = React.useState(false);
  const [refreshingTaskSummary, setRefreshingTaskSummary] = React.useState(false);
  const [taskReviewUpdateText, setTaskReviewUpdateText] = React.useState<string | null>(null);
  const [taskReviewMarkdown, setTaskReviewMarkdown] = React.useState<string | null>(null);
  const [taskReviewUpdatedAt, setTaskReviewUpdatedAt] = React.useState<number | null>(null);
  const [newTaskDialogOpen, setNewTaskDialogOpen] = React.useState(false);
  const [taskSettingsSummary, setTaskSettingsSummary] =
    React.useState<P1ChatConversationSummary | null>(null);
  const [taskSettingsBusyAction, setTaskSettingsBusyAction] = React.useState<
    'save' | 'cancel' | 'duplicate' | null
  >(null);
  const [newTaskDefaultColumnId, setNewTaskDefaultColumnId] =
    React.useState<TaskStatusBucket>('draft');
  const [creatingTask, setCreatingTask] = React.useState(false);
  const [runningTaskId, setRunningTaskId] = React.useState<string | null>(null);
  const createTaskMutation = useCreateTask();
  const updateTaskMutation = useUpdateTask();
  const cancelTaskMutation = useCancelTask();
  const runTaskMutation = useRunTask();
  const { success: showSuccess, error: showError } = useToast();
  const tasksAgentName = primaryAgentName?.trim() || 'Aglit AI';
  const currentUserEmail = user?.email?.trim().toLowerCase() || '';

  React.useEffect(() => {
    let cancelled = false;
    const companyId = selectedWorkspace.companyId?.trim() || '';
    const setFallbackOptions = () => {
      if (cancelled) {
        return;
      }
      setNotificationRecipientOptions(
        currentUserEmail
          ? [
              {
                userId: `self:${currentUserEmail}`,
                userEmail: currentUserEmail,
                roles: ['Requester'],
              },
            ]
          : []
      );
      setNotificationRecipientsLoading(false);
    };
    if (!newTaskDialogOpen) {
      return () => {
        cancelled = true;
      };
    }
    if (!companyId) {
      setFallbackOptions();
      return () => {
        cancelled = true;
      };
    }
    setNotificationRecipientsLoading(true);
    void typedApi
      .call<CompanyOverviewResponse>({
        method: 'GET',
        path: `/oauth/company/overview?${new URLSearchParams({
          companyId,
          limit: '100',
        }).toString()}`,
      })
      .then(response => {
        if (cancelled) {
          return;
        }
        const scopedUsers = Array.isArray(response.users)
          ? response.users.filter(entry => companyUserMatchesWorkspace(entry, selectedWorkspace))
          : [];
        const uniqueUsers = new Map<string, TaskNotificationRecipientOption>();
        for (const entry of scopedUsers) {
          const normalizedEmail = entry.userEmail.trim().toLowerCase();
          if (!normalizedEmail) {
            continue;
          }
          uniqueUsers.set(normalizedEmail, {
            userId: entry.userId,
            userEmail: normalizedEmail,
            roles: Array.isArray(entry.roles) ? entry.roles : [],
          });
        }
        if (currentUserEmail && !uniqueUsers.has(currentUserEmail)) {
          uniqueUsers.set(currentUserEmail, {
            userId: `self:${currentUserEmail}`,
            userEmail: currentUserEmail,
            roles: ['Requester'],
          });
        }
        setNotificationRecipientOptions(
          Array.from(uniqueUsers.values()).sort((left, right) =>
            left.userEmail.localeCompare(right.userEmail)
          )
        );
        setNotificationRecipientsLoading(false);
      })
      .catch(() => {
        setFallbackOptions();
      });
    return () => {
      cancelled = true;
    };
  }, [
    currentUserEmail,
    newTaskDialogOpen,
    selectedWorkspace,
    selectedWorkspace.companyId,
    selectedWorkspace.organizationId,
    selectedWorkspace.teamId,
  ]);

  React.useEffect(() => {
    const persisted = readPersistedTaskReviewUpdate(
      selectedWorkspaceTaskScopeId,
      taskAgentId,
      selectedWeekStartMs
    );
    setTaskReviewUpdateText(persisted?.text ?? null);
    setTaskReviewMarkdown(persisted?.markdown ?? null);
    setTaskReviewUpdatedAt(persisted?.updatedAt ?? null);
  }, [selectedWeekStartMs, selectedWorkspaceTaskScopeId, taskAgentId]);

  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const updateView = () => {
      hydrateTasksViewFromLocation();
    };
    window.addEventListener('popstate', updateView);
    window.addEventListener('aglit:remote-route-change', updateView as EventListener);
    return () => {
      window.removeEventListener('popstate', updateView);
      window.removeEventListener('aglit:remote-route-change', updateView as EventListener);
    };
  }, [hydrateTasksViewFromLocation]);

  React.useEffect(() => {
    if (!pendingTaskNavigation?.taskId) {
      return;
    }
    const taskNavigation = consumeTaskNavigation();
    if (taskNavigation?.taskId) {
      setFocusedTaskId(taskNavigation.taskId);
    }
  }, [consumeTaskNavigation, pendingTaskNavigation, setFocusedTaskId]);

  const fallbackHeaderDeviceId = taskDeviceId?.trim() || 'task-device';
  const headerSelectorDevices = React.useMemo<RemoteHeaderDeviceOption[]>(() => {
    if (remoteHeaderDevices.length > 0) {
      return [...remoteHeaderDevices];
    }
    return [
      {
        deviceId: fallbackHeaderDeviceId,
        deviceName:
          selectedWorkspace.primaryAssistantName?.trim() || selectedWorkspace.label || 'Aglit',
        platform: 'mac',
        enabled: true,
        isHealthy: true,
        registrationType: 'managed',
      },
    ];
  }, [
    fallbackHeaderDeviceId,
    remoteHeaderDevices,
    selectedWorkspace.label,
    selectedWorkspace.primaryAssistantName,
  ]);
  const headerSelectorSelectedDeviceId =
    taskDeviceId?.trim() || headerSelectorDevices[0]?.deviceId || fallbackHeaderDeviceId;
  const workspaceDeviceLabels = React.useMemo(
    () =>
      Object.fromEntries(
        headerWorkspaces.map(workspace => [
          workspace.id,
          workspace.primaryAssistantName?.trim() || workspace.label,
        ])
      ),
    [headerWorkspaces]
  );
  const workspaceDeviceDescriptions = React.useMemo(
    () =>
      Object.fromEntries(
        headerWorkspaces.map(workspace => [
          workspace.id,
          workspace.primaryAssistantShortDescription?.trim() || '',
        ])
      ),
    [headerWorkspaces]
  );
  const devicePreviewSrcs = React.useMemo(
    () =>
      Object.fromEntries(
        headerSelectorDevices
          .map(device => {
            const previewUrl =
              typeof device.lastDesktopFrameUrl === 'string'
                ? device.lastDesktopFrameUrl.trim()
                : '';
            return previewUrl ? [device.deviceId, previewUrl] : null;
          })
          .filter((entry): entry is [string, string] => entry !== null)
      ),
    [headerSelectorDevices]
  );
  const taskIssuePrefix = React.useMemo(
    () => deriveWorkspaceTaskIdPrefix(selectedWorkspace),
    [selectedWorkspace]
  );
  const remoteScopedAgentReady = !isRemoteScopedPage || Boolean(selectedWorkspaceTaskScopeId);
  const shouldLoadTasks = isRemoteScopedPage
    ? Boolean(remoteScopedAgentReady && taskAgentId && selectedWorkspaceTaskScopeId)
    : true;
  const tasksQuery = useTasks({
    enabled: shouldLoadTasks,
    live: true,
    workspaceId: selectedWorkspaceTaskScopeId,
    agentId: taskAgentId,
    deviceId: taskDeviceId,
  });
  const setAgentConfigTarget = useAgentConfigStore(state => state.setTarget);
  React.useEffect(() => {
    setAgentConfigTarget({ agentId: taskAgentId, agentName: tasksAgentName });
  }, [taskAgentId, tasksAgentName, setAgentConfigTarget]);
  const taskStreamingRefreshKey = useSessionStreamingStore(state => {
    const activeEntries = Object.entries(state.activeSessions)
      .filter(([, entry]) => !taskAgentId || entry.agentId === taskAgentId)
      .map(([sessionId, entry]) =>
        [
          sessionId,
          entry.lastActivity ?? entry.streamingUpdatedAt ?? entry.startedAt,
          entry.status ?? '',
          entry.isStreaming === true ? 'streaming' : '',
          entry.hasPendingApproval === true ? 'approval' : '',
          entry.awaitingUserMessage === true ? 'waiting' : '',
          entry.pausedAction?.id ?? '',
        ].join(':')
      );
    const endedEntries = Object.keys(state.endedSessions).map(sessionId => `ended:${sessionId}`);
    return [...activeEntries, ...endedEntries].sort().join('|');
  });
  const taskSessionHistoryLoadKeyRef = React.useRef<string | null>(null);
  const taskLoadingScopeKey = React.useMemo(() => {
    const workspaceKey = selectedWorkspaceTaskScopeId?.trim() || 'default-workspace';
    const deviceKey = taskDeviceId?.trim() || 'local-device';
    const agentKey = taskAgentId?.trim() || 'root-agent';
    return `${workspaceKey}:${deviceKey}:${agentKey}`;
  }, [selectedWorkspaceTaskScopeId, taskAgentId, taskDeviceId]);
  const [allowTaskHardLoading, setAllowTaskHardLoading] = React.useState(true);
  useActiveSessionsStream(
    shouldLoadTasks && Boolean(taskAgentId),
    taskAgentId,
    taskLoadingScopeKey
  );
  React.useEffect(() => {
    setAllowTaskHardLoading(true);
    const timeout = window.setTimeout(() => {
      setAllowTaskHardLoading(false);
    }, 5000);
    return () => window.clearTimeout(timeout);
  }, [taskLoadingScopeKey]);
  React.useEffect(() => {
    if (!shouldLoadTasks || !taskAgentId) {
      return;
    }
    const taskDefinitionCount = tasksQuery.data?.length ?? 0;
    const waitingForInitialTaskDefinitions =
      taskDefinitionCount === 0 && (tasksQuery.isLoading || tasksQuery.isFetching);
    if (waitingForInitialTaskDefinitions) {
      return;
    }
    const requestKey = taskLoadingScopeKey;
    if (taskSessionHistoryLoadKeyRef.current === requestKey) {
      return;
    }
    const delayMs = isRemoteScopedPage ? 0 : taskDefinitionCount > 0 ? 750 : 1500;
    const timeout = window.setTimeout(() => {
      taskSessionHistoryLoadKeyRef.current = requestKey;
      void loadRecentConversations(TASK_SESSION_HISTORY_LIMIT, taskAgentId, 0, {
        force: taskSummaries.length === 0,
      }).catch(error => {
        taskSessionHistoryLoadKeyRef.current = null;
        console.warn('[TasksPage] Failed to load task chat session summaries:', error);
      });
    }, delayMs);
    return () => window.clearTimeout(timeout);
  }, [
    isRemoteScopedPage,
    loadRecentConversations,
    selectedWorkspaceTaskScopeId,
    shouldLoadTasks,
    taskAgentId,
    taskLoadingScopeKey,
    taskSummaries.length,
    tasksQuery.data?.length,
    tasksQuery.isFetching,
    tasksQuery.isLoading,
  ]);
  const taskDefinitionSummaries = React.useMemo(() => {
    const hasSnapshotTasks = (tasksQuery.data?.length ?? 0) > 0;
    if (!shouldLoadTasks && !hasSnapshotTasks) {
      return [];
    }
    return (tasksQuery.data ?? []).map(task =>
      taskToSummary(task, {
        fallbackAgentId: taskAgentId,
        fallbackAgentName: primaryAgentName,
      })
    );
  }, [primaryAgentName, shouldLoadTasks, taskAgentId, tasksQuery.data]);
  const taskDefinitionSessionIds = React.useMemo(
    () =>
      new Set(
        taskDefinitionSummaries
          .map(summary => getSummaryChatSessionId(summary))
          .filter((sessionId): sessionId is string => Boolean(sessionId))
      ),
    [taskDefinitionSummaries]
  );
  const taskDefinitionIds = React.useMemo(
    () =>
      new Set(
        taskDefinitionSummaries
          .map(summary => getSummaryTaskId(summary) ?? summary.id)
          .filter((taskId): taskId is string => Boolean(taskId))
      ),
    [taskDefinitionSummaries]
  );
  const workspaceSessionSummaries = React.useMemo(
    () =>
      taskSummaries.filter(summary => {
        if (summaryMatchesWorkspace(summary, selectedWorkspace)) {
          return true;
        }
        const taskId = getSummaryTaskId(summary);
        if (taskId && taskDefinitionIds.has(taskId)) {
          return true;
        }
        return taskDefinitionSessionIds.has(summary.id);
      }),
    [selectedWorkspace, taskDefinitionIds, taskDefinitionSessionIds, taskSummaries]
  );
  const sessionSummaryByTaskId = React.useMemo(
    () => buildSessionSummaryLookupByTaskId(workspaceSessionSummaries),
    [workspaceSessionSummaries]
  );
  const sessionSummaryById = React.useMemo(
    () => new Map(workspaceSessionSummaries.map(summary => [summary.id, summary])),
    [workspaceSessionSummaries]
  );
  const combinedTaskSummaries = React.useMemo(() => {
    const mergedTaskDefinitionSummaries = taskDefinitionSummaries.map(taskSummary => {
      const chatSessionId = getSummaryChatSessionId(taskSummary);
      const matchingSession =
        sessionSummaryByTaskId.get(taskSummary.id) ??
        (chatSessionId ? sessionSummaryById.get(chatSessionId) : undefined);
      if (!matchingSession) {
        return taskSummary;
      }
      return mergeTaskDefinitionWithSessionSummary(taskSummary, matchingSession);
    });
    return mergedTaskDefinitionSummaries.sort(compareSummariesByActivityDesc);
  }, [sessionSummaryById, sessionSummaryByTaskId, taskDefinitionSummaries]);
  const issueKeyBySummaryId = React.useMemo(
    () => buildTaskIssueKeyMap(combinedTaskSummaries, taskIssuePrefix),
    [combinedTaskSummaries, taskIssuePrefix]
  );
  const taskStreamingRefreshLastKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!shouldLoadTasks || !taskAgentId || !taskStreamingRefreshKey) {
      return;
    }
    if (taskStreamingRefreshLastKeyRef.current === null) {
      taskStreamingRefreshLastKeyRef.current = taskStreamingRefreshKey;
      return;
    }
    if (taskStreamingRefreshLastKeyRef.current === taskStreamingRefreshKey) {
      return;
    }
    taskStreamingRefreshLastKeyRef.current = taskStreamingRefreshKey;
    const timeout = window.setTimeout(() => {
      void loadRecentConversations(TASK_SESSION_HISTORY_LIMIT, taskAgentId, 0, {
        force: true,
      }).catch(error => {
        console.warn(
          '[TasksPage] Failed to refresh task session summaries after stream update:',
          error
        );
      });
      if (!tasksQuery.isFetching && !tasksQuery.isLoading) {
        void tasksQuery.refetch();
      }
    }, 1000);
    return () => window.clearTimeout(timeout);
  }, [
    loadRecentConversations,
    shouldLoadTasks,
    taskAgentId,
    taskStreamingRefreshKey,
    tasksQuery.isFetching,
    tasksQuery.isLoading,
    tasksQuery.refetch,
  ]);
  const hasTaskRows = combinedTaskSummaries.length > 0;
  const tasksLoading =
    !hasTaskRows &&
    (!remoteScopedAgentReady ||
      (shouldLoadTasks &&
        allowTaskHardLoading &&
        (tasksQuery.isLoading || tasksQuery.isFetching || sessionTasksLoading)));
  const handleTaskClick = React.useCallback(
    (summary: P1ChatConversationSummary) => {
      const context = getSummaryContext(summary);
      const taskId = getSummaryTaskId(summary);
      const sessionId =
        getSummaryChatSessionId(summary) ??
        (taskId ? sessionSummaryByTaskId.get(taskId)?.id?.trim() : undefined) ??
        (!context?.task ? summary.id?.trim() : undefined);
      if (!sessionId) {
        return;
      }
      navigateToRemoteScopedChatSession(sessionId, {
        mode: 'text',
        agentId: summary.agentId?.trim() || undefined,
      });
      setCurrentView('new-chat');
    },
    [sessionSummaryByTaskId, setCurrentView]
  );

  const newChatHref = React.useMemo(() => {
    const deviceId = taskDeviceId?.trim();
    const workspaceId = selectedWorkspaceTaskScopeId?.trim();
    if (deviceId && workspaceId) {
      return buildRemoteAccessViewPath(deviceId, workspaceId, {
        page: 'new-chat',
        sessionId: null,
      });
    }
    if (deviceId) {
      return buildRemoteBrowserRoutePath('deviceChat', { deviceId });
    }
    return '/';
  }, [selectedWorkspaceTaskScopeId, taskDeviceId]);
  const handleOpenNewChatPage = React.useCallback(() => {
    replaceRemoteRoute({
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: null,
    });
    setCurrentView('new-chat');
  }, [replaceRemoteRoute, setCurrentView]);

  const handleNewTask = React.useCallback((columnId?: TaskStatusBucket) => {
    setNewTaskDefaultColumnId(columnId ?? 'draft');
    setNewTaskDialogOpen(true);
  }, []);
  const handleTasksChanged = React.useCallback(async () => {
    await Promise.all([
      tasksQuery.refetch(),
      taskAgentId
        ? loadRecentConversations(TASK_SESSION_HISTORY_LIMIT, taskAgentId, 0, { force: true })
        : Promise.resolve({ success: true }),
    ]);
  }, [loadRecentConversations, taskAgentId, tasksQuery]);
  const handleOpenTaskSettings = React.useCallback((summary: P1ChatConversationSummary) => {
    setTaskSettingsSummary(summary);
    setTaskSettingsBusyAction(null);
  }, []);
  const handleSaveTaskSettings = React.useCallback(
    async (draft: TaskSettingsDraft) => {
      if (!taskSettingsSummary || taskSettingsBusyAction) {
        return;
      }
      const taskId = getSummaryTaskId(taskSettingsSummary) ?? taskSettingsSummary.id;
      const context = getSummaryContext(taskSettingsSummary);
      const taskRecord = getTaskSettingsRecord(taskSettingsSummary);
      const workspaceId =
        readTrimmedString(taskRecord.workspaceId) ?? readTrimmedString(context?.workspaceId);
      const categories = draft.categoriesText
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
      const blockedByTaskIds = draft.blockedByTaskIdsText
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
      setTaskSettingsBusyAction('save');
      try {
        await updateTaskMutation.mutateAsync({
          taskId,
          updates: {
            name: draft.name,
            description: draft.description,
            status: draft.status,
            categories,
            parentTaskId: draft.parentTaskId,
            blockedByTaskIds,
            ...(draft.priority ? { priority: draft.priority } : {}),
            ...(workspaceId ? { workspaceId } : {}),
          },
        });
        await handleTasksChanged();
        setTaskSettingsSummary(null);
        showSuccess('Task settings saved.');
      } catch (error) {
        showError(error instanceof Error ? error.message : 'Failed to save task settings.');
      } finally {
        setTaskSettingsBusyAction(null);
      }
    },
    [
      handleTasksChanged,
      showError,
      showSuccess,
      taskSettingsBusyAction,
      taskSettingsSummary,
      updateTaskMutation,
    ]
  );
  const resolveTaskFromSettings = React.useCallback(
    async (resolution: 'cancelled' | 'duplicate') => {
      if (!taskSettingsSummary || taskSettingsBusyAction) {
        return;
      }
      const taskId = getSummaryTaskId(taskSettingsSummary) ?? taskSettingsSummary.id;
      const context = getSummaryContext(taskSettingsSummary);
      const taskRecord = getTaskSettingsRecord(taskSettingsSummary);
      const workspaceId =
        readTrimmedString(taskRecord.workspaceId) ?? readTrimmedString(context?.workspaceId);
      setTaskSettingsBusyAction(resolution === 'cancelled' ? 'cancel' : 'duplicate');
      try {
        if (resolution === 'cancelled') {
          await cancelTaskMutation.mutateAsync(taskId);
        }
        await updateTaskMutation.mutateAsync({
          taskId,
          updates: {
            status: 'completed',
            resolution,
            resolutionNote:
              resolution === 'duplicate'
                ? 'Marked as duplicate from task settings.'
                : 'Cancelled from task settings.',
            ...(workspaceId ? { workspaceId } : {}),
          },
          skipTouchId: resolution === 'cancelled',
        });
        await handleTasksChanged();
        setTaskSettingsSummary(null);
        showSuccess(resolution === 'duplicate' ? 'Task marked as duplicate.' : 'Task cancelled.');
      } catch (error) {
        showError(
          error instanceof Error
            ? error.message
            : resolution === 'duplicate'
              ? 'Failed to mark task as duplicate.'
              : 'Failed to cancel task.'
        );
      } finally {
        setTaskSettingsBusyAction(null);
      }
    },
    [
      cancelTaskMutation,
      handleTasksChanged,
      showError,
      showSuccess,
      taskSettingsBusyAction,
      taskSettingsSummary,
      updateTaskMutation,
    ]
  );
  const handleRefreshTaskSummary = React.useCallback(async () => {
    if (refreshingTaskSummary) {
      return;
    }
    setRefreshingTaskSummary(true);
    setTaskReviewUpdateText('Auditing task progress and blockers...');
    setTaskReviewMarkdown(
      [
        'Status: Auditing task progress and blockers...',
        'Todos:',
        ...TASK_REVIEW_STREAMING_TODOS.map(
          (todo, index) => `- [${index === 0 ? 'x' : ' '}] ${todo}`
        ),
        'Blockers: Waiting for the live audit to finish.',
      ].join('\n')
    );
    const rangeEndMs = addWeeks(new Date(selectedWeekStartMs), 1).getTime();
    const rangeSummaries = combinedTaskSummaries.filter(summary => {
      const activityMs = getSummaryActivityMs(summary);
      return activityMs >= selectedWeekStartMs && activityMs < rangeEndMs;
    });
    const activeTaskInventoryForReview =
      rangeSummaries
        .filter(summary =>
          isUnfinishedTaskSummary(summary, {
            summaries: combinedTaskSummaries,
            issueKeyBySummaryId,
          })
        )
        .map(summary => {
          const issueKey = issueKeyBySummaryId.get(summary.id) ?? summary.id;
          const preview = summary.preview?.trim();
          return `- ${issueKey}: ${summary.title || summary.id}${preview ? ` — ${preview}` : ''}`;
        })
        .join('\n') || '- No active tasks in this range.';
    const applyLocalProgressSnapshot = (reason?: string) => {
      const counts = new Map<TaskStatusBucket, number>(
        TASK_STATUS_COLUMN_OPTIONS.map(option => [option.id, 0])
      );
      const rows = rangeSummaries.map(summary => {
        const bucket = getTaskStatusBucket(summary, {
          summaries: combinedTaskSummaries,
          issueKeyBySummaryId,
        });
        counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
        return { summary, bucket };
      });
      const active = rows.filter(row => row.bucket !== 'completed');
      const blocked = rows.filter(row => row.bucket === 'paused');
      const done = rows.filter(row => row.bucket === 'completed');
      const status = `${active.length} active, ${blocked.length} blocked, and ${done.length} completed across ${rows.length} tasks in ${formatWeekRange(selectedWeekStartMs)}.`;
      const markdown = [
        `Status: ${status}`,
        'Todos:',
        ...active.map(row => {
          const issueKey = issueKeyBySummaryId.get(row.summary.id) ?? row.summary.id;
          const preview = row.summary.preview?.trim();
          return `- [ ] ${issueKey}: ${row.summary.title || row.summary.id}${preview ? ` — ${preview}` : ''}`;
        }),
        ...(active.length === 0 ? ['- [x] No tasks currently in progress'] : []),
        `Blockers: ${
          blocked.length > 0
            ? blocked.map(row => row.summary.title || row.summary.id).join(', ')
            : 'None'
        }.`,
        ...(reason ? [`Audit note: ${reason}. Showing the current persisted task snapshot.`] : []),
      ].join('\n');
      const updatedAt = Date.now();
      setTaskReviewUpdateText(status);
      setTaskReviewMarkdown(markdown);
      setTaskReviewUpdatedAt(updatedAt);
      persistTaskReviewUpdate(
        selectedWorkspaceTaskScopeId?.trim(),
        taskAgentId,
        selectedWeekStartMs,
        {
          text: status,
          markdown,
          updatedAt,
        }
      );
    };
    // Always publish useful, auditable progress immediately. The richer hidden
    // review may be delayed by provider/tool transport, but it must never leave
    // the header at "No update yet" or keep the action disabled indefinitely.
    applyLocalProgressSnapshot();
    try {
      const workspaceId = selectedWorkspaceTaskScopeId?.trim();
      const updatePrompt = buildTaskHeaderUpdatePrompt({
        agentName: tasksAgentName,
        workspaceName: selectedWorkspace.label || 'current workspace',
        rangeLabel: formatWeekRange(selectedWeekStartMs),
        activeTaskInventory: activeTaskInventoryForReview,
        workspaceId,
        deviceId: taskDeviceId,
      });
      const reviewSessionId = `workspace-task-review-${workspaceId || taskDeviceId || 'default'}-${Date.now()}`;
      const result = await withTaskProgressReviewTimeout(
        executeTool({
          toolName: 'p1_chat',
          agentId: taskAgentId || 'root-agent',
          workspaceId: workspaceId || undefined,
          args: {
            action: 'send_message',
            message: updatePrompt,
            create_session_id: reviewSessionId,
            await_response: true,
            focus: false,
            completion_mode: 'response',
            context: {
              timeoutMs: 90_000,
              workspaceTaskReviewHeader: true,
            },
          } as any,
          userHidden: true,
          hiddenFromConversation: true,
          source: 'system',
          x_aglit_ai_tool_reason: 'UI: Get workspace task review header update',
          x_aglit_ai_risk_score: 25,
        })
      );
      if (!result.success || result.isError) {
        throw new Error(result.error || 'Failed to get task update');
      }
      const nextText =
        readTaskReviewTextCandidate(result.data) ?? readTaskReviewTextCandidate(result.raw);
      if (!nextText) {
        throw new Error('The task update returned no text.');
      }
      const transportStatusReason = getTaskReviewTransportStatusReason(nextText);
      if (transportStatusReason) {
        applyLocalProgressSnapshot(transportStatusReason);
        await handleTasksChanged();
        return;
      }
      const nextUpdatedAt = Date.now();
      const nextHeaderText = truncateTaskSummaryPreview(extractTaskReviewStatusText(nextText), 220);
      setTaskReviewUpdateText(nextHeaderText);
      setTaskReviewMarkdown(nextText);
      setTaskReviewUpdatedAt(nextUpdatedAt);
      persistTaskReviewUpdate(workspaceId, taskAgentId, selectedWeekStartMs, {
        text: nextHeaderText,
        markdown: nextText,
        updatedAt: nextUpdatedAt,
      });
      await handleTasksChanged();
    } catch (error) {
      console.error('[TasksPage] Failed to refresh task update:', error);
      applyLocalProgressSnapshot(error instanceof Error ? error.message : 'Live audit unavailable');
      showError('Live audit unavailable; showing current task progress');
    } finally {
      setRefreshingTaskSummary(false);
    }
  }, [
    combinedTaskSummaries,
    handleTasksChanged,
    issueKeyBySummaryId,
    refreshingTaskSummary,
    selectedWorkspace.label,
    selectedWorkspaceTaskScopeId,
    selectedWeekStartMs,
    showError,
    showSuccess,
    taskAgentId,
    taskDeviceId,
    tasksAgentName,
  ]);
  const taskReviewRangeRef = React.useRef(selectedWeekStartMs);
  React.useEffect(() => {
    if (taskReviewRangeRef.current === selectedWeekStartMs) {
      return;
    }
    taskReviewRangeRef.current = selectedWeekStartMs;
    void handleRefreshTaskSummary();
  }, [handleRefreshTaskSummary, selectedWeekStartMs]);
  const handleRunTask = React.useCallback(
    async (summary: P1ChatConversationSummary) => {
      const taskId = getSummaryTaskId(summary);
      if (!taskId || runningTaskId) {
        return;
      }
      setRunningTaskId(taskId);
      try {
        const runResult = await runTaskMutation.mutateAsync({
          taskId,
          triggerSource: 'manual',
          ...(selectedWorkspaceTaskScopeId
            ? {
                workspaceId: selectedWorkspaceTaskScopeId,
                defaultWorkspaceId: selectedWorkspaceTaskScopeId,
              }
            : {}),
          executionContext: {
            suppressDesktopFocus: true,
          },
        });
        const sessionId = runResult.sessionId?.trim();
        if (sessionId) {
          navigateToRemoteScopedChatSession(sessionId, {
            mode: 'text',
            agentId: runResult.agentId || summary.agentId?.trim() || undefined,
          });
          setCurrentView('new-chat');
        }
        await handleTasksChanged();
      } catch (error) {
        console.error('[TasksPage] Failed to run task:', error);
        showError(`Failed to launch ${summary.title || taskId}`);
      } finally {
        setRunningTaskId(null);
      }
    },
    [
      handleTasksChanged,
      runTaskMutation,
      runningTaskId,
      selectedWorkspaceTaskScopeId,
      setCurrentView,
      showError,
    ]
  );
  const handleCreateTask = React.useCallback(
    async (draft: NewTaskDraft) => {
      if (creatingTask) {
        return;
      }
      setCreatingTask(true);
      try {
        const workspaceId = selectedWorkspaceTaskScopeId?.trim();
        const categories = parseNewTaskListText(draft.categoriesText);
        const blockedByTaskIds = parseNewTaskListText(draft.blockedByTaskIdsText);
        const parentTaskId = draft.parentTaskId.trim();
        const task = await createTaskMutation.mutateAsync({
          name: draft.name,
          ...(draft.description ? { description: draft.description } : {}),
          ...(categories.length > 0 ? { categories } : {}),
          status: 'draft',
          trigger: buildNewTaskTrigger(draft),
          sequence: buildNewTaskSequence(draft, taskAgentId),
          ...(parentTaskId ? { parentTaskId } : {}),
          ...(blockedByTaskIds.length > 0 ? { blockedByTaskIds } : {}),
          ...(workspaceId
            ? {
                workspaceId,
                defaultWorkspaceId: workspaceId,
                source: `workspace:${workspaceId}`,
              }
            : {}),
        });
        setNewTaskDialogOpen(false);
        setFocusedTaskId(task.id);
        await handleTasksChanged();
        showSuccess('Task created');
      } catch (error) {
        console.error('[TasksPage] Failed to create task:', error);
        showError('Failed to create task');
      } finally {
        setCreatingTask(false);
      }
    },
    [
      createTaskMutation,
      creatingTask,
      handleTasksChanged,
      selectedWorkspaceTaskScopeId,
      setFocusedTaskId,
      showError,
      showSuccess,
      taskAgentId,
    ]
  );
  const tasksBoardHref = React.useMemo(() => {
    const deviceId = taskDeviceId?.trim();
    const workspaceId = selectedWorkspaceTaskScopeId?.trim();
    if (deviceId && workspaceId) {
      return buildRemoteAccessViewPath(deviceId, workspaceId, {
        page: 'tasks',
        sessionId: null,
      });
    }
    if (deviceId) {
      return buildRemoteBrowserRoutePath('deviceTasks', { deviceId });
    }
    return '/tasks';
  }, [selectedWorkspaceTaskScopeId, taskDeviceId]);
  const tasksListHref = React.useMemo(
    () => `${tasksBoardHref}${tasksBoardHref.includes('?') ? '&' : '?'}view=list`,
    [tasksBoardHref]
  );
  const filteredTaskSummaries = React.useMemo(
    () => combinedTaskSummaries.filter(summary => summaryMatchesSearch(summary, taskSearch)),
    [combinedTaskSummaries, taskSearch]
  );
  const availableWeekStarts = React.useMemo(() => {
    const starts = new Set<number>();
    for (const summary of filteredTaskSummaries) {
      const weekStart = getSummaryWeekStartMs(summary);
      if (weekStart != null) {
        starts.add(weekStart);
      }
    }
    return Array.from(starts).sort((a, b) => a - b);
  }, [filteredTaskSummaries]);
  React.useEffect(() => {
    if (userSelectedWeek) {
      return;
    }
    if (availableWeekStarts.includes(currentWeekStartMs)) {
      setSelectedWeekStartMs(currentWeekStartMs);
      return;
    }
    const latestWeek = availableWeekStarts[availableWeekStarts.length - 1];
    if (latestWeek != null) {
      setSelectedWeekStartMs(latestWeek);
    }
  }, [availableWeekStarts, currentWeekStartMs, userSelectedWeek]);
  const selectedWeekEndMs = React.useMemo(
    () => addWeeks(new Date(selectedWeekStartMs), 1).getTime(),
    [selectedWeekStartMs]
  );
  const selectedWeekTaskSummaries = React.useMemo(
    () =>
      filteredTaskSummaries.filter(summary => {
        const activityMs = getSummaryActivityMs(summary);
        return activityMs >= selectedWeekStartMs && activityMs < selectedWeekEndMs;
      }),
    [filteredTaskSummaries, selectedWeekEndMs, selectedWeekStartMs]
  );
  const visibleTaskColumnIds = React.useMemo(
    () => TASK_STATUS_COLUMN_OPTIONS.map(option => option.id),
    []
  );
  const statusFilteredTaskSummaries = React.useMemo(() => {
    const sourceSummaries =
      tasksView === 'list' ? filteredTaskSummaries : selectedWeekTaskSummaries;
    return [...sourceSummaries].sort(
      tasksView === 'list' ? compareTaskListSummaries : compareSummariesByActivityDesc
    );
  }, [filteredTaskSummaries, selectedWeekTaskSummaries, tasksView]);
  const taskSummarySnapshot = React.useMemo<TaskSummarySnapshot>(() => {
    const counts = new Map<TaskStatusBucket, number>(
      TASK_STATUS_COLUMN_OPTIONS.map(option => [option.id, 0])
    );
    const rows = selectedWeekTaskSummaries.map(summary => {
      const bucket = getTaskStatusBucket(summary, {
        summaries: combinedTaskSummaries,
        issueKeyBySummaryId,
      });
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
      const issueKey =
        issueKeyBySummaryId.get(summary.id) ?? getSummaryTaskId(summary) ?? summary.id;
      const context = getSummaryContext(summary);
      const latestMessage =
        typeof context?.recentPreviewLatestMessage === 'string'
          ? context.recentPreviewLatestMessage.trim()
          : '';
      const dependencyKeys = getTaskDependencyIds(summary).map(dependencyId => {
        const dependency = combinedTaskSummaries.find(candidate => {
          if (candidate.id === dependencyId) {
            return true;
          }
          return issueKeyBySummaryId.get(candidate.id) === dependencyId;
        });
        return dependency ? (issueKeyBySummaryId.get(dependency.id) ?? dependencyId) : dependencyId;
      });
      const activityMs = getSummaryActivityMs(summary);
      return {
        bucket,
        item: {
          id: summary.id,
          issueKey,
          title: summary.title?.trim() || issueKey,
          activityMs,
          activityLabel: formatTaskSummaryActivity(activityMs),
          dependencyKeys,
          preview: latestMessage || summary.preview?.trim() || '',
        },
      };
    });
    return {
      total: selectedWeekTaskSummaries.length,
      visible: statusFilteredTaskSummaries.length,
      counts,
      active: rows
        .filter(row => row.bucket !== 'completed')
        .sort((a, b) => b.item.activityMs - a.item.activityMs)
        .map(row => row.item),
      needsReview: rows
        .filter(row => row.bucket === 'paused')
        .sort((a, b) => b.item.activityMs - a.item.activityMs)
        .map(row => row.item),
      completed: rows
        .filter(row => row.bucket === 'completed')
        .sort((a, b) => b.item.activityMs - a.item.activityMs)
        .slice(0, 5)
        .map(row => row.item),
    };
  }, [
    combinedTaskSummaries,
    issueKeyBySummaryId,
    selectedWeekTaskSummaries,
    statusFilteredTaskSummaries.length,
  ]);
  const taskSnapshotMarkdown = React.useMemo(() => {
    const statusLines = TASK_STATUS_COLUMN_OPTIONS.map(option => {
      const count = taskSummarySnapshot.counts.get(option.id) ?? 0;
      return `- **${option.label}:** ${count}`;
    }).join('\n');
    return [
      '# Task updates',
      '',
      taskReviewMarkdown
        ? ['## Latest workspace audit', taskReviewMarkdown].join('\n\n')
        : `${tasksAgentName} has ${taskSummarySnapshot.active.length} active task${
            taskSummarySnapshot.active.length === 1 ? '' : 's'
          }, ${taskSummarySnapshot.needsReview.length} needing attention, and ${
            taskSummarySnapshot.completed.length
          } recently completed in this view.`,
      '',
      '## Local snapshot',
      `**Workspace:** ${selectedWorkspace.label || 'Current workspace'}`,
      `**Visible:** ${taskSummarySnapshot.visible} of ${taskSummarySnapshot.total}`,
      '',
      '## Status',
      statusLines,
      '',
      '## In progress',
      formatTaskSummaryMarkdownList(taskSummarySnapshot.active, 'No active tasks'),
      '',
      '## Needs review',
      formatTaskSummaryMarkdownList(taskSummarySnapshot.needsReview, 'No tasks need review'),
      '',
      '## Completed',
      formatTaskSummaryMarkdownList(taskSummarySnapshot.completed, 'No completed tasks'),
    ].join('\n');
  }, [
    selectedWorkspace.label,
    taskSummarySnapshot.active,
    taskSummarySnapshot.completed,
    taskSummarySnapshot.counts,
    taskSummarySnapshot.needsReview,
    taskSummarySnapshot.total,
    taskSummarySnapshot.visible,
    taskReviewMarkdown,
    tasksAgentName,
  ]);
  const taskReviewHeaderText = taskReviewUpdateText;
  const taskReviewUpdatedLabel = formatTaskReviewUpdatedAgo(taskReviewUpdatedAt);
  const previousTaskWeekStart = React.useMemo(() => {
    const previous = availableWeekStarts.filter(weekStart => weekStart < selectedWeekStartMs);
    return previous[previous.length - 1] ?? null;
  }, [availableWeekStarts, selectedWeekStartMs]);
  const nextTaskWeekStart = React.useMemo(
    () => availableWeekStarts.find(weekStart => weekStart > selectedWeekStartMs) ?? null,
    [availableWeekStarts, selectedWeekStartMs]
  );
  const handleSelectWeek = React.useCallback((weekStart: number | null) => {
    if (weekStart == null) {
      return;
    }
    setUserSelectedWeek(true);
    setSelectedWeekStartMs(weekStart);
  }, []);
  const handleSelectCurrentWeek = React.useCallback(() => {
    setUserSelectedWeek(true);
    setSelectedWeekStartMs(currentWeekStartMs);
  }, [currentWeekStartMs]);
  const handleTasksViewChange = React.useCallback(
    (nextView: TasksSurfaceView) => {
      setTasksView(nextView);
      if (typeof window === 'undefined') {
        return;
      }
      const url = new URL(window.location.href);
      if (nextView === 'list') {
        url.searchParams.set('view', 'list');
      } else {
        url.searchParams.delete('view');
      }
      window.history.replaceState(
        window.history.state,
        '',
        `${url.pathname}${url.search}${url.hash}`
      );
    },
    [setTasksView]
  );
  const getHeaderWorkspacePrimaryAssistantId = React.useCallback(
    (workspaceId: string | null): string | null => {
      if (!workspaceId) {
        return null;
      }
      const workspace = headerWorkspaces.find(candidate => candidate.id === workspaceId);
      if (!workspace || isDefaultWorkspace(workspace)) {
        return null;
      }
      return normalizePrimaryAssistantAgentId(workspace.primaryAssistantAgentId) ?? null;
    },
    [headerWorkspaces]
  );
  const navigateHeaderSelectorDevice = React.useCallback(
    (deviceId: string, workspaceId?: string | null) => {
      const normalizedDeviceId = deviceId.trim();
      if (!normalizedDeviceId) {
        return;
      }
      const normalizedWorkspaceId =
        typeof workspaceId === 'string' && workspaceId.trim().length > 0
          ? workspaceId.trim()
          : selectedHeaderWorkspaceId &&
              selectedHeaderWorkspaceId.trim().toLowerCase() !== 'default'
            ? selectedHeaderWorkspaceId
            : null;
      const nextPrimaryAssistantId = getHeaderWorkspacePrimaryAssistantId(normalizedWorkspaceId);
      pushRemoteRoute({
        deviceId: normalizedDeviceId,
        workspaceId: normalizedWorkspaceId,
        view: 'tasks',
        sessionId: null,
        mode: 'text',
        agentId: nextPrimaryAssistantId,
        sessionInitAgentId: nextPrimaryAssistantId,
      });
      setCurrentView('tasks');
    },
    [
      getHeaderWorkspacePrimaryAssistantId,
      pushRemoteRoute,
      selectedHeaderWorkspaceId,
      setCurrentView,
    ]
  );
  const headerSelector = (
    <RemoteWorkspaceDeviceSelector
      devices={headerSelectorDevices}
      selectedDeviceId={headerSelectorSelectedDeviceId}
      onRefreshDevices={onRefreshRemoteHeaderDevices ?? undefined}
      onSelectDevice={deviceId => {
        onSelectRemoteHeaderDevice?.(deviceId);
        navigateHeaderSelectorDevice(deviceId);
      }}
      onDeleteDevice={deviceId => {
        void onDeleteRemoteHeaderDevice?.(deviceId);
      }}
      workspaces={headerWorkspaces}
      selectedWorkspaceId={selectedHeaderWorkspaceId}
      onSelectDeviceWorkspace={(deviceId, workspaceId) => {
        if (onSelectRemoteHeaderDeviceWorkspace) {
          onSelectRemoteHeaderDeviceWorkspace(deviceId, workspaceId);
          setSelectedWorkspaceId(workspaceId, { selectionMode: 'auto' });
          navigateHeaderSelectorDevice(deviceId, workspaceId);
          return;
        }
        onSelectRemoteHeaderDevice?.(deviceId);
        onSelectRemoteHeaderWorkspace?.(workspaceId);
        setSelectedWorkspaceId(workspaceId, { selectionMode: 'auto' });
        navigateHeaderSelectorDevice(deviceId, workspaceId);
      }}
      onSelectWorkspace={workspaceId => {
        onSelectRemoteHeaderWorkspace?.(workspaceId);
        setSelectedWorkspaceId(workspaceId, { selectionMode: 'auto' });
      }}
      onRefresh={refreshWorkspaces}
      refreshing={refreshing}
      flattenWorkspaces={true}
      workspaceDeviceLabels={workspaceDeviceLabels}
      workspaceDeviceDescriptions={workspaceDeviceDescriptions}
      devicePreviewSrcs={devicePreviewSrcs}
    />
  );
  const taskReviewSummary = (
    <div className="flex min-h-[58px] w-full min-w-0 items-center gap-3 overflow-hidden rounded-2xl border border-neutral-200 bg-white px-4 py-2.5 shadow-sm shadow-neutral-950/5 transition hover:border-neutral-300 sm:px-5">
      <button
        type="button"
        onClick={() => setTaskSummaryOpen(true)}
        className="flex min-w-0 flex-1 items-center justify-center gap-3 overflow-hidden rounded-xl px-1 text-left transition hover:bg-neutral-100 sm:justify-start"
        aria-label="Open task review summary"
      >
        <Sparkles className="h-5 w-5 shrink-0 text-neutral-950" aria-hidden="true" />
        <span className="min-w-0 overflow-hidden text-center sm:text-left">
          <span className="line-clamp-3 block text-[12px] font-semibold leading-4 text-slate-900 sm:text-[13px]">
            {taskReviewHeaderText || 'Get a task progress update'}
          </span>
          <span className="mt-0.5 block truncate text-[10.5px] font-medium leading-3 text-slate-500">
            {refreshingTaskSummary
              ? `Streaming audit - 1/${TASK_REVIEW_STREAMING_TODOS.length} todos`
              : taskReviewUpdatedLabel}
          </span>
        </span>
        <span className="hidden shrink-0 text-neutral-500 sm:inline" aria-hidden="true">
          ›
        </span>
      </button>
      <button
        type="button"
        onClick={handleRefreshTaskSummary}
        disabled={refreshingTaskSummary}
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-neutral-950 bg-neutral-950 px-0 text-xs font-semibold text-white shadow-sm transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 sm:w-auto sm:px-3"
        aria-label="Get task status update"
        title="Get task status update"
      >
        {refreshingTaskSummary ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Sparkles className="h-3.5 w-3.5" />
        )}
        <span className="hidden sm:inline">Get Update</span>
      </button>
    </div>
  );
  return (
    <div className="aglit-new-chat-surface aglit-tasks-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950">
      <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
      <div className="relative z-20 flex h-full min-h-0 w-full min-w-0 max-w-full flex-col overflow-hidden px-3 pb-3 pt-3 sm:px-7 sm:pb-7 sm:pt-4">
        <RemoteWorkspaceHeader
          selector={headerSelector}
          chatsOpen={false}
          tasksOpen={true}
          todoCount={0}
          chatMode="new"
          showChatToggle={false}
          onToggleTasks={() => undefined}
          tasksHref={tasksBoardHref}
          brandHref={newChatHref}
          onBrandClick={handleOpenNewChatPage}
          onNewChat={handleOpenNewChatPage}
          newChatHref={newChatHref}
        />
        <main className="relative flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-hidden pt-3 sm:pt-4">
          <div className="aglit-tasks-header flex shrink-0 flex-col gap-3 pb-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4 sm:pb-5">
            <div className="hidden min-w-0 flex-1 sm:block">
              <h1 className="text-[22px] font-semibold leading-7 text-neutral-950 sm:text-[28px] sm:leading-8">
                Tasks
              </h1>
              <p className="mt-1 line-clamp-2 text-[13px] font-medium leading-5 text-slate-700 sm:text-[15px] sm:leading-6">
                Track work across {tasksAgentName}. Manage recurring work, scheduled work, and ad
                hoc work.
              </p>
            </div>
            <div className="aglit-tasks-actions flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => handleSelectWeek(previousTaskWeekStart)}
                disabled={previousTaskWeekStart == null}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:border-neutral-100 disabled:bg-neutral-50 disabled:text-neutral-300 disabled:shadow-none sm:h-10 sm:w-10"
                aria-label="Previous week"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleSelectCurrentWeek}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-semibold text-neutral-900 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 sm:h-10 sm:px-3 sm:text-sm"
              >
                <span className="sm:hidden">{formatWeekRange(selectedWeekStartMs)}</span>
                <span className="hidden sm:inline">This week</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectWeek(nextTaskWeekStart)}
                disabled={nextTaskWeekStart == null}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:border-neutral-100 disabled:bg-neutral-50 disabled:text-neutral-300 disabled:shadow-none sm:h-10 sm:w-10"
                aria-label="Next week"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <span className="hidden min-w-0 flex-1 truncate px-1 text-xs font-medium text-slate-500 sm:inline sm:flex-none sm:px-2 sm:text-sm">
                {formatWeekRange(selectedWeekStartMs)}
              </span>
              <button
                type="button"
                onClick={() => setMobileTaskSearchOpen(open => !open)}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border shadow-sm transition sm:hidden ${
                  mobileTaskSearchOpen || taskSearch
                    ? 'border-neutral-950 bg-neutral-950 text-white'
                    : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 hover:bg-neutral-50'
                }`}
                aria-label={mobileTaskSearchOpen ? 'Close task search' : 'Search tasks'}
                aria-expanded={mobileTaskSearchOpen}
                title={mobileTaskSearchOpen ? 'Close task search' : 'Search tasks'}
              >
                {mobileTaskSearchOpen ? (
                  <X className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Search className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
              <label className="hidden h-10 min-w-[220px] items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm focus-within:ring-2 focus-within:ring-neutral-900/10 sm:inline-flex">
                <Search className="h-4 w-4 text-neutral-500" aria-hidden="true" />
                <input
                  value={taskSearch}
                  onChange={event => setTaskSearch(event.target.value)}
                  placeholder="Search tasks"
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-neutral-400"
                  aria-label="Search tasks"
                />
              </label>
              {mobileTaskSearchOpen ? (
                <label className="order-10 inline-flex h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm focus-within:ring-2 focus-within:ring-neutral-900/10 sm:hidden">
                  <Search className="h-4 w-4 shrink-0 text-neutral-500" aria-hidden="true" />
                  <input
                    value={taskSearch}
                    onChange={event => setTaskSearch(event.target.value)}
                    placeholder="Search tasks"
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-neutral-400"
                    aria-label="Search tasks"
                    autoFocus
                  />
                </label>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setTaskSummaryOpen(true);
                  void handleRefreshTaskSummary();
                }}
                disabled={refreshingTaskSummary}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-950 bg-neutral-950 text-white shadow-sm transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 sm:hidden"
                aria-label="Get task status update"
                title="Get task status update"
                data-mobile-task-update-button="true"
              >
                {refreshingTaskSummary ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
              <a
                href={tasksView === 'board' ? tasksListHref : tasksBoardHref}
                onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                    return;
                  }
                  event.preventDefault();
                  handleTasksViewChange(tasksView === 'board' ? 'list' : 'board');
                }}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 sm:h-10 sm:w-10"
                aria-label={tasksView === 'board' ? 'Switch to list view' : 'Switch to board view'}
                title={tasksView === 'board' ? 'Switch to list view' : 'Switch to board view'}
              >
                {tasksView === 'board' ? (
                  <ListFilter className="h-4 w-4" />
                ) : (
                  <Grid3X3 className="h-4 w-4" />
                )}
              </a>
            </div>
          </div>
          <div className="hidden shrink-0 pb-5 sm:block" data-task-review-summary="true">
            {taskReviewSummary}
          </div>
          <section className="relative min-h-0 min-w-0 max-w-full flex-1 overflow-hidden">
            {tasksView === 'board' ? (
              <TaskBoardPanel
                issuePrefix={taskIssuePrefix}
                agentName={tasksAgentName}
                issueKeyBySummaryId={issueKeyBySummaryId}
                focusedTaskId={focusedTaskId}
                onTaskClick={handleTaskClick}
                onTaskSettings={handleOpenTaskSettings}
                onRunTask={handleRunTask}
                runningTaskId={runningTaskId}
                summaries={statusFilteredTaskSummaries}
                dependencySummaries={combinedTaskSummaries}
                visibleColumnIds={visibleTaskColumnIds}
                loading={tasksLoading}
                searchQuery=""
                showHeader={false}
                onNewTask={handleNewTask}
                onTasksChanged={handleTasksChanged}
              />
            ) : (
              <TaskListPanel
                focusedTaskId={focusedTaskId}
                onTaskClick={handleTaskClick}
                onTaskSettings={handleOpenTaskSettings}
                onRunTask={handleRunTask}
                runningTaskId={runningTaskId}
                summaries={statusFilteredTaskSummaries}
                issuePrefix={taskIssuePrefix}
                issueKeyBySummaryId={issueKeyBySummaryId}
                loading={tasksLoading}
              />
            )}
          </section>
        </main>
      </div>
      <NewTaskDialog
        open={newTaskDialogOpen}
        creating={creatingTask}
        agentName={tasksAgentName}
        workspaceName={selectedWorkspace.label || 'this workspace'}
        currentUserEmail={currentUserEmail}
        notificationRecipientOptions={notificationRecipientOptions}
        notificationRecipientsLoading={notificationRecipientsLoading}
        defaultColumnId={newTaskDefaultColumnId}
        onClose={() => setNewTaskDialogOpen(false)}
        onSubmit={handleCreateTask}
      />
      <TaskSettingsDialog
        summary={taskSettingsSummary}
        issueKey={
          taskSettingsSummary
            ? (issueKeyBySummaryId.get(taskSettingsSummary.id) ?? taskSettingsSummary.id)
            : undefined
        }
        busyAction={taskSettingsBusyAction}
        onClose={() => {
          if (!taskSettingsBusyAction) {
            setTaskSettingsSummary(null);
          }
        }}
        onSave={handleSaveTaskSettings}
        onCancelTask={() => resolveTaskFromSettings('cancelled')}
        onMarkDuplicate={() => resolveTaskFromSettings('duplicate')}
      />
      {taskSummaryOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 px-4 py-6 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="task-summary-dialog-title"
            className="flex max-h-[min(760px,92vh)] w-full max-w-[760px] flex-col overflow-hidden rounded-lg border border-neutral-200 bg-white text-neutral-950 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4 border-b border-neutral-100 px-5 py-4">
              <div className="min-w-0">
                <h2 id="task-summary-dialog-title" className="text-lg font-semibold leading-6">
                  Task snapshot
                </h2>
                <p className="mt-1 text-sm font-medium leading-5 text-neutral-500">
                  Local counts only. Use Get status update to ask {tasksAgentName} for an audit.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTaskSummaryOpen(false)}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900"
                aria-label="Close task summary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
              <MarkdownRenderer
                content={taskSnapshotMarkdown}
                className="prose prose-neutral prose-sm max-w-none"
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});
