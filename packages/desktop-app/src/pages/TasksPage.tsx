/* eslint-disable max-lines */
import React from 'react';

import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import {
  CalendarClock,
  Clock,
  Grid3X3,
  ListFilter,
  Loader2,
  Mail,
  Plus,
  Repeat,
  Search,
  Upload,
  Webhook,
  X,
} from 'lucide-react';

import { typedApi } from '../api/desktop-api';
import { getRuntimeAPI } from '../api/runtime-api';
import { RecentConversationsPanel } from '../components/RecentConversationsPanel';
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
import { resolveTaskRecordProofPath } from '../components/tasks/taskProofPreview';
import { hasRecurringTimeTrigger } from '../components/tasks/taskRecurrence';
import {
  type TaskStatusBucket,
  getTaskDependencyIds,
  getTaskStatusBucket,
  isOnDemandTaskSummary,
} from '../components/tasks/taskStatus';
import {
  getLatestTaskActivity,
  shouldPreferTaskDefinition,
} from '../components/tasks/taskSummaryFreshness';
import {
  planningCycleDate,
  shiftPlanningCycle,
  timelineDayKey,
} from '../components/tasks/taskTimelineDate';
import { buildRemoteAccessViewPath } from '../config/api';
import { isFloatingChatViewport } from '../constants/responsiveLayout';
import { INITIAL_SESSION_HISTORY_PAGE_SIZE } from '../constants/sessionHistoryPagination';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import { useAuth } from '../hooks/useAuth';
import { useRemoteWorkspaceSelection } from '../hooks/useRemoteWorkspaceSelection';
import { useTaskEmployeeDirectory } from '../hooks/useTaskEmployeeDirectory';
import {
  type TaskSequenceGraph,
  type TaskTrigger,
  type Task as UITask,
  useCancelTask,
  useCreateTask,
  useOpenProjectChat,
  useRunTask,
  useTasks,
  useUpdateTask,
} from '../hooks/useTasks';
import { useToast } from '../hooks/useToast';
import { useAgentConfigStore } from '../stores/agentConfigStore';
import { useAgentStore } from '../stores/agentStore';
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
import { useTaskChatReturnStore } from '../stores/taskChatReturnStore';
import { useTasksSurfaceStore } from '../stores/tasksSurfaceStore';
import type { TasksSurfaceView } from '../stores/tasksSurfaceStore';
import { resolveMiniChatTitle, useWebChatDockStore } from '../stores/webChatDockStore';
import { matchesWorkspace, resolveManagedTaskSource } from '../utils/aglitWorkspace';
import {
  formatTaskConversationTitle,
  isGenericConversationTitle,
} from '../utils/conversationDisplayTitle';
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
    isGenericConversationTitle(title) ||
    normalized === 'untitled task' ||
    normalized === 'chat session task' ||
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
  if (!isGenericTaskTitle(taskTitle)) {
    return taskTitle;
  }
  const sessionTitle = sessionSummary.title?.trim();
  if (sessionTitle && !isGenericTaskTitle(sessionTitle)) {
    return sessionTitle;
  }
  const inferredTitle =
    buildTitleFromMessage(sessionFirstMessage) ?? buildTitleFromMessage(sessionLatestMessage);
  if (inferredTitle) {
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
  const sessionPreviewFramePath = resolveTaskRecordProofPath(sessionContext);
  const sessionId = sessionSummary.id?.trim();
  const preferTaskDefinition = shouldPreferTaskDefinition(
    taskSummary.lastActivity,
    sessionSummary.lastActivity
  );
  const preferredLatestMessage = preferTaskDefinition
    ? meaningfulTaskLatestMessage || sessionLatestMessage
    : sessionLatestMessage || meaningfulTaskLatestMessage;
  const preferredFirstMessage = preferTaskDefinition
    ? meaningfulTaskFirstMessage || sessionFirstMessage
    : sessionFirstMessage || meaningfulTaskFirstMessage;
  const preferredLatestKind = preferTaskDefinition
    ? taskLatestKind || sessionLatestKind
    : sessionLatestKind || taskLatestKind;
  const preferredPreviewFramePath = preferTaskDefinition
    ? taskPreviewFramePath || sessionPreviewFramePath
    : sessionPreviewFramePath || taskPreviewFramePath;
  const preferredContext = preferTaskDefinition ? taskContext : sessionContext;
  const fallbackContext = preferTaskDefinition ? sessionContext : taskContext;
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
    lastActivity:
      getLatestTaskActivity(taskSummary.lastActivity, sessionSummary.lastActivity) ||
      taskSummary.lastActivity,
    messageCount: sessionSummary.messageCount ?? taskSummary.messageCount,
    toolExecutionCount: sessionSummary.toolExecutionCount ?? taskSummary.toolExecutionCount,
    hasErrors: taskSummary.hasErrors || sessionSummary.hasErrors,
    hasPendingApproval: taskSummary.hasPendingApproval || sessionSummary.hasPendingApproval,
    preview: preferTaskDefinition
      ? (isGenericChatTaskText(taskSummary.preview) ? undefined : taskSummary.preview) ||
        preferredLatestMessage ||
        preferredFirstMessage
      : sessionSummary.preview?.trim() ||
        preferredLatestMessage ||
        preferredFirstMessage ||
        (isGenericChatTaskText(taskSummary.preview) ? undefined : taskSummary.preview),
    status: taskSummary.status || sessionSummary.status,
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
      ticketId: taskOwnedContextValue('ticketId'),
      ticketNumber: taskOwnedContextValue('ticketNumber'),
      ...(sessionId ? { chatSessionId: sessionId } : {}),
      recentPreviewFirstMessage: preferredFirstMessage || '',
      recentPreviewLatestMessage: preferredLatestMessage || '',
      recentPreviewLatestKind:
        preferredLatestKind || (preferredPreviewFramePath ? 'visual_proof' : '') || '',
      ...(typeof preferredContext.recentPreviewLatestIsReasoning === 'boolean'
        ? {
            recentPreviewLatestIsReasoning: preferredContext.recentPreviewLatestIsReasoning,
          }
        : typeof fallbackContext.recentPreviewLatestIsReasoning === 'boolean'
          ? {
              recentPreviewLatestIsReasoning: fallbackContext.recentPreviewLatestIsReasoning,
            }
          : {}),
      recentPreviewFramePath: preferredPreviewFramePath,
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
    typeof taskRecord.__remoteWorkspaceId === 'string' && taskRecord.__remoteWorkspaceId.trim()
      ? taskRecord.__remoteWorkspaceId.trim()
      : typeof taskRecord.workspaceId === 'string' && taskRecord.workspaceId.trim()
        ? taskRecord.workspaceId.trim()
        : undefined;
  const deviceId =
    typeof taskRecord.__remoteDeviceId === 'string' && taskRecord.__remoteDeviceId.trim()
      ? taskRecord.__remoteDeviceId.trim()
      : undefined;
  const remoteAgentId =
    typeof taskRecord.__remoteAgentId === 'string' && taskRecord.__remoteAgentId.trim()
      ? taskRecord.__remoteAgentId.trim()
      : undefined;
  const remoteAgentName =
    typeof taskRecord.__remoteAgentName === 'string' && taskRecord.__remoteAgentName.trim()
      ? taskRecord.__remoteAgentName.trim()
      : undefined;
  const chatSessionId =
    task.chatTarget?.sessionId ||
    (typeof taskRecord.chatSessionId === 'string' && taskRecord.chatSessionId.trim()
      ? taskRecord.chatSessionId.trim()
      : undefined);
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
  const taskProofFramePath = resolveTaskRecordProofPath(taskRecord);
  const recentPreviewFramePath =
    taskProofFramePath ?? runRecords.map(resolveTaskRecordProofPath).find(Boolean);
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
    agentId: getTaskAgentId(task, remoteAgentId || options.fallbackAgentId),
    agentName: remoteAgentName || options.fallbackAgentName,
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
      ...(deviceId ? { deviceId } : {}),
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

const TASK_STATUS_COLUMN_OPTIONS: Array<{
  id: TaskStatusBucket;
  label: string;
}> = [
  { id: 'draft', label: 'Not Started' },
  { id: 'active', label: 'In Progress' },
  { id: 'paused', label: 'Needs Attention' },
  { id: 'completed', label: 'Done' },
];

const TASK_SESSION_HISTORY_LIMIT = INITIAL_SESSION_HISTORY_PAGE_SIZE;
const NEW_TASK_ATTACHMENT_SESSION_ID = 'new-task-dialog';
const MAX_TASK_IMAGE_ATTACHMENTS = 4;
const MAX_TASK_IMAGE_BYTES = 5 * 1024 * 1024;
const TASK_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
type TaskImageMimeType = (typeof TASK_IMAGE_MIME_TYPES)[number];
const isTaskImageMimeType = (value: string): value is TaskImageMimeType =>
  TASK_IMAGE_MIME_TYPES.some(mimeType => mimeType === value);
type NewTaskTriggerMode = 'once' | 'recurring' | 'email' | 'webhook';
type NewTaskFrequency = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';

type NewTaskAttachmentManifestItem = {
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'file';
  localUri?: string;
  dataUrl?: string;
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
  {
    id: 'once',
    label: 'Run once',
    description: 'Start at a specific time.',
    icon: Clock,
  },
  {
    id: 'recurring',
    label: 'Recurring',
    description: 'Repeat on a schedule.',
    icon: Repeat,
  },
  {
    id: 'email',
    label: 'Email',
    description: 'Launch from matching mail.',
    icon: Mail,
  },
  {
    id: 'webhook',
    label: 'Webhook',
    description: 'Launch from an event.',
    icon: Webhook,
  },
];

const NEW_TASK_FREQUENCY_OPTIONS: Array<{
  id: NewTaskFrequency;
  label: string;
}> = [
  { id: 'daily', label: 'Daily' },
  { id: 'hourly', label: 'Hourly' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'custom', label: 'Custom cron' },
];

const getDefaultNewTaskCategoriesText = (_columnId?: TaskStatusBucket | null): string => '';

const getNewTaskColumnLabel = (columnId?: TaskStatusBucket | null): string =>
  TASK_STATUS_COLUMN_OPTIONS.find(option => option.id === columnId)?.label ?? 'Not Started';

const padDatePart = (value: number): string => String(value).padStart(2, '0');

const getLocalDateInputValue = (date: Date): string =>
  `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`;

const getLocalTimeInputValue = (date: Date): string =>
  `${padDatePart(date.getHours())}:${padDatePart(date.getMinutes())}`;

const getDefaultNewTaskStart = (): {
  startDate: string;
  timeOfDay: string;
  timezone: string;
} => {
  const start = new Date(Date.now() + 5 * 60 * 1000);
  return {
    startDate: getLocalDateInputValue(start),
    timeOfDay: getLocalTimeInputValue(start),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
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
    'Use this task title, description, tags, and attachment manifest as the canonical chat/task identity. Treat attached images as scoped visual context for the task and inspect them before acting. Keep the chat title one-to-one with the task title unless you improve a vague title into a specific Linear/Jira-style outcome name that names the exact feature, symptom, artifact, or operational result. Do not rename recovery work to vague "Continue ..." titles. If this request contains multiple independent features, create separate clearly titled tasks. If a task depends on another task, record the dependency and wait for the prerequisite to complete before starting.',
    'Please complete this task end to end, verify the result whenever possible, and include proof such as screenshots, file paths, or URLs in the final response.',
  ]
    .filter(Boolean)
    .join('\n');

const readAttachmentDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read task image.'));
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Failed to encode task image.'));
    reader.readAsDataURL(file);
  });

const buildNewTaskAttachmentManifestItem = async (
  attachment: PendingAttachmentState
): Promise<NewTaskAttachmentManifestItem> => {
  const mimeType = attachment.mimeType || attachment.file.type || 'application/octet-stream';
  const kind = mimeType.startsWith('image/') ? 'image' : 'file';
  if (kind === 'image' && !isTaskImageMimeType(mimeType)) {
    throw new Error('Task images must be PNG, JPEG, WebP, or GIF files.');
  }
  if (kind === 'image' && attachment.file.size > MAX_TASK_IMAGE_BYTES) {
    throw new Error('Task images must be 5 MiB or smaller.');
  }
  return {
    name: attachment.name || attachment.file.name || 'attachment',
    mimeType,
    size: attachment.size ?? attachment.file.size,
    kind,
    ...(attachment.previewUrl ? { localUri: attachment.previewUrl } : {}),
    ...(kind === 'image' ? { dataUrl: await readAttachmentDataUrl(attachment.file) } : {}),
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
  projects: UITask[];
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
  projects,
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
  const imageAttachmentCount = pendingAttachments.filter(attachment =>
    (attachment.mimeType || attachment.file.type || '').startsWith('image/')
  ).length;
  const imageLimitExceeded = imageAttachmentCount > MAX_TASK_IMAGE_ATTACHMENTS;
  const canCreateTask =
    !imageLimitExceeded &&
    taskName.length > 0 &&
    (taskDescription.length > 0 || pendingAttachments.length > 0);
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
        ? await Promise.all(pendingAttachments.map(buildNewTaskAttachmentManifestItem))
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
                    setDraft(current => ({
                      ...current,
                      name: event.target.value,
                    }))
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
                      setDraft(current => ({
                        ...current,
                        description: value,
                      }))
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
                  {imageLimitExceeded ? (
                    <p className="pb-2 text-xs font-medium text-red-600" role="alert">
                      Tasks support at most {MAX_TASK_IMAGE_ATTACHMENTS} images. Remove{' '}
                      {imageAttachmentCount - MAX_TASK_IMAGE_ATTACHMENTS} to continue.
                    </p>
                  ) : null}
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
                          setDraft(current => ({
                            ...current,
                            startDate: event.target.value,
                          }))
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
                          setDraft(current => ({
                            ...current,
                            timeOfDay: event.target.value,
                          }))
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
                          setDraft(current => ({
                            ...current,
                            timezone: event.target.value,
                          }))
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
                        setDraft(current => ({
                          ...current,
                          cronExpression: event.target.value,
                        }))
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
                        setDraft(current => ({
                          ...current,
                          emailMailbox: event.target.value,
                        }))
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
                        setDraft(current => ({
                          ...current,
                          emailFrom: event.target.value,
                        }))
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
                        setDraft(current => ({
                          ...current,
                          emailTo: event.target.value,
                        }))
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
                      setDraft(current => ({
                        ...current,
                        webhookEventType: event.target.value,
                      }))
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
                      setDraft(current => ({
                        ...current,
                        categoriesText: event.target.value,
                      }))
                    }
                    placeholder="on-demand, launch"
                    className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                    disabled={creating}
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    Project
                  </span>
                  <select
                    value={draft.parentTaskId}
                    onChange={event =>
                      setDraft(current => ({
                        ...current,
                        parentTaskId: event.target.value,
                      }))
                    }
                    className="h-10 w-full rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-950 outline-none transition placeholder:text-neutral-400 focus:border-neutral-400 focus:ring-2 focus:ring-neutral-900/10"
                    disabled={creating}
                  >
                    <option value="">No project</option>
                    {projects.map(project => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="mt-4 block">
                <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-neutral-500">
                  Blocked by
                </span>
                <input
                  value={draft.blockedByTaskIdsText}
                  onChange={event =>
                    setDraft(current => ({
                      ...current,
                      blockedByTaskIdsText: event.target.value,
                    }))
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
                      setDraft(current => ({
                        ...current,
                        securityProfileId: event.target.value,
                      }))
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
                      setDraft(current => ({
                        ...current,
                        allowedToolsText: event.target.value,
                      }))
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
                    placeholder="console.aglit.ai, github.com"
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
  complexity: 'low' | 'medium' | 'high';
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

const getTaskTriggerRows = (trigger: Record<string, unknown>): Array<[string, string]> => {
  const value = (key: string): string | undefined => {
    const entry = trigger[key];
    if (typeof entry === 'string') return entry.trim() || undefined;
    if (typeof entry === 'boolean') return entry ? 'Yes' : 'No';
    if (Array.isArray(entry)) return entry.map(String).join(', ') || undefined;
    return undefined;
  };
  const fields: Array<[string, string]> = [];
  const add = (label: string, key: string) => {
    const entry = value(key);
    if (entry) fields.push([label, entry]);
  };
  if (trigger.type === 'email') {
    add('Provider', 'provider');
    add('Mailbox', 'mailbox');
    add('Recipient', 'to');
    add('Sender', 'from');
    add('Allowed senders', 'allowedFromEmailPatterns');
    add('Allowed recipients', 'allowedToEmailPatterns');
    add('Access policy', 'allowPolicy');
    add('Subject contains', 'subjectIncludes');
  } else if (trigger.type === 'time') {
    add('Frequency', 'frequency');
    add('Start date', 'startDate');
    add('Time', 'timeOfDay');
    add('Time zone', 'timezone');
    add('Days of week', 'daysOfWeek');
    add('Cron expression', 'cronExpression');
    add('Run after missed time', 'runOnNextAvailability');
  } else if (trigger.type === 'webhook') {
    add('Event type', 'eventType');
  } else {
    for (const [key, entry] of Object.entries(trigger)) {
      if (/secret|token|password|credential|key/i.test(key)) continue;
      if (key === 'type') continue;
      if (typeof entry === 'string' || typeof entry === 'boolean' || Array.isArray(entry)) {
        add(key, key);
      }
    }
  }
  return fields;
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
    complexity:
      task.complexity === 'low' || task.complexity === 'high' ? task.complexity : 'medium',
    categoriesText: categories.join(', '),
    parentTaskId:
      readTrimmedString(task.parentTaskId) ?? readTrimmedString(context?.parentTaskId) ?? '',
    blockedByTaskIdsText: getTaskDependencyIds(summary).join(', '),
  };
};

type TaskSettingsDialogProps = {
  summary: P1ChatConversationSummary | null;
  projects: UITask[];
  issueKey?: string;
  busyAction: 'save' | 'cancel' | 'duplicate' | null;
  onClose: () => void;
  onSave: (draft: TaskSettingsDraft) => Promise<void>;
  onCancelTask: () => Promise<void>;
  onMarkDuplicate: () => Promise<void>;
};

const TaskSettingsDialog = React.memo(function TaskSettingsDialog({
  summary,
  projects,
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
  const taskRecord = getTaskSettingsRecord(summary);
  const isSystemTask = taskRecord.isSystemTask === true;
  const triggers = Array.isArray(taskRecord.trigger)
    ? taskRecord.trigger.filter(
        (entry): entry is Record<string, unknown> =>
          Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry)
      )
    : [];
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
              <NewTaskFieldLabel>Triggers</NewTaskFieldLabel>
              {triggers.length === 0 ? (
                <p className="mt-2 text-sm text-neutral-600">No automatic trigger.</p>
              ) : (
                <div className="mt-2 space-y-3">
                  {triggers.map((trigger, index) => (
                    <div key={index} className="rounded-lg border border-neutral-200 p-3">
                      <p className="text-sm font-semibold capitalize text-neutral-950">
                        {readTrimmedString(trigger.type) || 'Other'} trigger
                      </p>
                      <dl className="mt-2 grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
                        {getTaskTriggerRows(trigger).map(([label, value]) => (
                          <div key={label}>
                            <dt className="text-xs font-medium text-neutral-500">{label}</dt>
                            <dd className="break-words text-neutral-900">{value}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  ))}
                </div>
              )}
            </section>
            {!isSystemTask ? (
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
            ) : null}
            <section className="grid gap-4 rounded-lg border border-neutral-200 bg-white p-4 shadow-sm sm:grid-cols-2">
              <label className="block">
                <NewTaskFieldLabel>Status</NewTaskFieldLabel>
                <select
                  value={draft.status}
                  onChange={event =>
                    setDraft(current =>
                      current
                        ? {
                            ...current,
                            status: event.target.value as TaskStatusBucket,
                          }
                        : current
                    )
                  }
                  className={NEW_TASK_INPUT_CLASS}
                  disabled={isBusy}
                >
                  {TASK_STATUS_COLUMN_OPTIONS.map(option => (
                    <option key={option.id} value={option.id}>
                      {taskRecord.isSystemTask && option.id === 'paused'
                        ? 'Paused'
                        : taskRecord.isSystemTask && option.id === 'active'
                          ? 'Active'
                          : option.label}
                    </option>
                  ))}
                </select>
              </label>
              {!isSystemTask ? (
                <>
                  <label className="block">
                    <NewTaskFieldLabel>Priority</NewTaskFieldLabel>
                    <select
                      value={draft.priority}
                      onChange={event =>
                        setDraft(current =>
                          current
                            ? {
                                ...current,
                                priority: event.target.value as TaskSettingsPriority,
                              }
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
                  {typeof getTaskSettingsRecord(summary).complexity === 'string' && (
                    <label className="block sm:col-span-2">
                      <NewTaskFieldLabel>Complexity</NewTaskFieldLabel>
                      <select
                        value={draft.complexity}
                        onChange={event =>
                          setDraft(current =>
                            current
                              ? {
                                  ...current,
                                  complexity: event.target.value as TaskSettingsDraft['complexity'],
                                }
                              : current
                          )
                        }
                        className={NEW_TASK_INPUT_CLASS}
                        disabled={isBusy}
                      >
                        <option value="low">Low — Straightforward work (default)</option>
                        <option value="medium">Medium — Complicated reasoning</option>
                        <option value="high">High — Frontier research and novel concepts</option>
                      </select>
                      <p className="mt-1 text-xs text-slate-400">
                        Low covers routine features and summaries across websites. Medium covers
                        difficult bugs and proofs. High is for original research. Split large
                        projects into smaller tasks at every level.
                      </p>
                    </label>
                  )}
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
                    <NewTaskFieldLabel>Project</NewTaskFieldLabel>
                    <select
                      value={draft.parentTaskId}
                      onChange={event =>
                        setDraft(current =>
                          current ? { ...current, parentTaskId: event.target.value } : current
                        )
                      }
                      className={NEW_TASK_INPUT_CLASS}
                      disabled={isBusy}
                    >
                      <option value="">No project</option>
                      {draft.parentTaskId &&
                      !projects.some(project => project.id === draft.parentTaskId) ? (
                        <option value={draft.parentTaskId}>
                          Existing project ({draft.parentTaskId})
                        </option>
                      ) : null}
                      {projects.map(project => (
                        <option key={project.id} value={project.id}>
                          {project.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <NewTaskFieldLabel>Blocked by</NewTaskFieldLabel>
                    <input
                      value={draft.blockedByTaskIdsText}
                      onChange={event =>
                        setDraft(current =>
                          current
                            ? {
                                ...current,
                                blockedByTaskIdsText: event.target.value,
                              }
                            : current
                        )
                      }
                      placeholder="Comma-separated task or ticket IDs"
                      className={NEW_TASK_INPUT_CLASS}
                      disabled={isBusy}
                    />
                  </label>
                </>
              ) : null}
            </section>
            {!isSystemTask ? (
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
            ) : null}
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
              {isSystemTask ? 'Save status' : 'Save changes'}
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
    deviceId: routeTaskDeviceId,
    primaryAgentId: routeTaskAgentId,
    primaryAgentName,
    isRemoteScopedPage,
  } = useRemoteWorkspaceSelection();
  const employeeDirectory = useTaskEmployeeDirectory(
    {
      deviceId: routeTaskDeviceId || '',
      workspaceId: selectedWorkspaceTaskScopeId || '',
      agentId: routeTaskAgentId || '',
    },
    isRemoteScopedPage
  );
  const taskDeviceId = employeeDirectory.collectionScope.deviceId || routeTaskDeviceId;
  const taskAgentId = employeeDirectory.collectionScope.agentId || routeTaskAgentId;
  const employeeSelectionKey = JSON.stringify([
    taskDeviceId,
    selectedWorkspaceTaskScopeId,
    taskAgentId,
  ]);
  const employeeSelection = useTasksSurfaceStore(state => state.employeeSelection);
  const setEmployeeSelection = useTasksSurfaceStore(state => state.setEmployeeSelection);
  const selectedEmployeeId =
    employeeSelection?.scopeKey === employeeSelectionKey
      ? employeeSelection.employeeId
      : employeeDirectory.sourceEmployee &&
          employeeDirectory.sourceEmployee.employeeId !== employeeDirectory.owner?.employeeId
        ? employeeDirectory.sourceEmployee.employeeId
        : null;
  React.useEffect(() => {
    if (
      employeeDirectory.ready &&
      employeeDirectory.owner &&
      employeeSelection?.scopeKey !== employeeSelectionKey
    ) {
      setEmployeeSelection({
        scopeKey: employeeSelectionKey,
        employeeId: selectedEmployeeId,
      });
    }
  }, [
    employeeDirectory.ready,
    employeeDirectory.owner,
    employeeSelection?.scopeKey,
    employeeSelectionKey,
    selectedEmployeeId,
    setEmployeeSelection,
  ]);
  const selectedTaskEmployee = employeeDirectory.employees.find(
    employee => employee.employeeId === selectedEmployeeId
  );
  const selectTaskEmployeeDevice = (deviceId: string): boolean => {
    if (isRemoteScopedPage && !employeeDirectory.ready) return true;
    if (!employeeDirectory.owner) return false;
    const employee = employeeDirectory.employees.find(candidate => candidate.deviceId === deviceId);
    if (employee)
      setEmployeeSelection({
        scopeKey: employeeSelectionKey,
        employeeId:
          employee.employeeId === employeeDirectory.owner.employeeId ? null : employee.employeeId,
      });
    return true;
  };
  const { user } = useAuth();
  const [taskSearch, setTaskSearch] = React.useState('');
  const [selectedProjectId, setSelectedProjectId] = React.useState('all');
  const [selectedTaskTag, setSelectedTaskTag] = React.useState('all');
  const [selectedCycleStartDate, setSelectedCycleStartDate] = React.useState('all');
  const [showTasksWithoutCycle, setShowTasksWithoutCycle] = React.useState(false);
  const [planningClock, setPlanningClock] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = window.setInterval(() => setPlanningClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const [taskFiltersOpen, setTaskFiltersOpen] = React.useState(false);
  const [taskDateScope, setTaskDateScope] = React.useState<'all' | 'week'>('all');
  const [taskStatusScope, setTaskStatusScope] = React.useState<'active' | 'completed' | 'all'>(
    'active'
  );
  const [chatsOpen, setChatsOpen] = React.useState(false);
  const openMiniChat = useWebChatDockStore(state => state.openChat);
  const newMiniChatPromiseRef = React.useRef<Promise<void> | null>(null);
  const [mobileTaskSearchOpen, setMobileTaskSearchOpen] = React.useState(false);
  const currentWeekStartMs = React.useMemo(() => startOfWeek(new Date()).getTime(), []);
  const currentCycleStartDate = React.useMemo(() => {
    return planningCycleDate(new Date(planningClock));
  }, [planningClock]);
  const [selectedWeekStartMs, setSelectedWeekStartMs] = React.useState(currentWeekStartMs);
  const selectedWeekEndMs = React.useMemo(
    () => addWeeks(new Date(selectedWeekStartMs), 1).getTime(),
    [selectedWeekStartMs]
  );
  const [notificationRecipientOptions, setNotificationRecipientOptions] = React.useState<
    TaskNotificationRecipientOption[]
  >([]);
  const [notificationRecipientsLoading, setNotificationRecipientsLoading] = React.useState(false);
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
  const taskMutationScope = isRemoteScopedPage
    ? {
        deviceId: taskDeviceId || '',
        workspaceId: selectedWorkspaceTaskScopeId || '',
        agentId: taskAgentId,
      }
    : undefined;
  const createTaskMutation = useCreateTask(taskMutationScope, employeeDirectory.ready);
  const openProjectChatMutation = useOpenProjectChat(taskMutationScope, employeeDirectory.ready);
  const updateTaskMutation = useUpdateTask(taskMutationScope, employeeDirectory.ready);
  const cancelTaskMutation = useCancelTask(taskMutationScope, employeeDirectory.ready);
  const runTaskMutation = useRunTask(taskMutationScope, employeeDirectory.ready);
  const { success: showSuccess, error: showError } = useToast();
  const tasksAgentName = employeeDirectory.owner?.name || primaryAgentName?.trim() || 'Aglit AI';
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
    if (employeeDirectory.owner) {
      return employeeDirectory.employees.map(employee => {
        const device = remoteHeaderDevices.find(
          candidate => candidate.deviceId === employee.deviceId
        );
        const managedWorkspace = device?.managedWorkspaces?.find(
          workspace => workspace.workspaceId === selectedWorkspaceTaskScopeId
        );
        return {
          ...device,
          deviceId: employee.deviceId,
          deviceName: employee.name,
          managedWorkspaces: [
            {
              ...managedWorkspace,
              workspaceId: selectedWorkspaceTaskScopeId || undefined,
              displayName: selectedWorkspace.label,
              primaryAssistantAgentId: employee.agentId,
              primaryAssistantName: employee.name,
            },
          ],
        };
      });
    }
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
    employeeDirectory.owner,
    employeeDirectory.employees,
    selectedWorkspaceTaskScopeId,
    fallbackHeaderDeviceId,
    remoteHeaderDevices,
    selectedWorkspace.label,
    selectedWorkspace.primaryAssistantName,
  ]);
  const headerSelectorSelectedDeviceId =
    selectedTaskEmployee?.deviceId ||
    taskDeviceId?.trim() ||
    headerSelectorDevices[0]?.deviceId ||
    fallbackHeaderDeviceId;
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
  const remoteScopedAgentReady =
    !isRemoteScopedPage || Boolean(taskDeviceId && taskAgentId && selectedWorkspaceTaskScopeId);
  const shouldLoadTasks = remoteScopedAgentReady && employeeDirectory.tasksReady;
  const taskEmployeeScopes = React.useMemo(
    () =>
      isRemoteScopedPage && selectedWorkspaceTaskScopeId
        ? [
            {
              deviceId: employeeDirectory.sourceScope.deviceId,
              workspaceId: selectedWorkspaceTaskScopeId,
              agentId: employeeDirectory.sourceScope.agentId,
              agentName: employeeDirectory.sourceEmployee?.name || primaryAgentName,
            },
            ...employeeDirectory.employees.map(employee => ({
              deviceId: employee.deviceId,
              workspaceId: selectedWorkspaceTaskScopeId,
              agentId: employee.agentId,
              agentName: employee.name,
            })),
          ]
        : undefined,
    [
      employeeDirectory.employees,
      employeeDirectory.sourceScope.deviceId,
      employeeDirectory.sourceScope.agentId,
      employeeDirectory.sourceEmployee?.name,
      primaryAgentName,
      isRemoteScopedPage,
      selectedWorkspaceTaskScopeId,
    ]
  );
  const tasksQuery = useTasks({
    enabled: shouldLoadTasks,
    live: true,
    workspaceId: selectedWorkspaceTaskScopeId,
    agentId: isRemoteScopedPage ? taskAgentId : null,
    deviceId: taskDeviceId,
    scopes: taskEmployeeScopes,
    dateField: 'activity',
  });
  const projectScopes = React.useMemo(() => {
    if (!isRemoteScopedPage || !selectedWorkspaceTaskScopeId || !taskDeviceId || !taskAgentId) {
      return taskEmployeeScopes;
    }
    return [
      {
        deviceId: taskDeviceId,
        workspaceId: selectedWorkspaceTaskScopeId,
        agentId: taskAgentId,
      },
      ...(taskEmployeeScopes ?? []),
    ];
  }, [
    isRemoteScopedPage,
    selectedWorkspaceTaskScopeId,
    taskAgentId,
    taskDeviceId,
    taskEmployeeScopes,
  ]);
  const projectsQuery = useTasks({
    enabled: shouldLoadTasks,
    live: true,
    workspaceId: selectedWorkspaceTaskScopeId,
    agentId: isRemoteScopedPage ? taskAgentId : null,
    deviceId: taskDeviceId,
    scopes: projectScopes,
    kind: 'project',
  });
  const projects = React.useMemo(() => {
    const unique = new Map<string, UITask>();
    for (const task of projectsQuery.data ?? []) {
      if (task.kind === 'project' && !unique.has(task.id)) unique.set(task.id, task);
    }
    return [...unique.values()].sort((first, second) => first.name.localeCompare(second.name));
  }, [projectsQuery.data]);
  const projectLabels = React.useMemo(
    () =>
      new Map<string, { name: string; color: string }>(
        projects.map(project => [
          project.id,
          {
            name: project.name,
            color: /^#[0-9A-Fa-f]{6}$/.test(project.projectColor ?? '')
              ? project.projectColor!
              : '#6366f1',
          },
        ])
      ),
    [projects]
  );
  const assigneeNames = React.useMemo(
    () =>
      new Map(
        employeeDirectory.employees.map(employee => [
          `${employee.deviceId}:${employee.agentId}`,
          employee.name,
        ])
      ),
    [employeeDirectory.employees]
  );
  const openAgentConfigForTarget = useAgentConfigStore(state => state.openForTarget);
  const agents = useAgentStore(state => state.agents);
  const taskStreamingRefreshKey = useSessionStreamingStore(state => {
    const activeEntries = Object.entries(state.activeSessions)
      .filter(([, entry]) => !taskAgentId || entry.agentId === taskAgentId)
      .map(([sessionId, entry]) =>
        [
          sessionId,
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
  const sessionHistoryMatchesCollection = !isRemoteScopedPage || routeTaskDeviceId === taskDeviceId;
  const taskSessionHistoryLoadKeyRef = React.useRef<string | null>(null);
  const taskLoadingScopeKey = React.useMemo(() => {
    const workspaceKey = selectedWorkspaceTaskScopeId?.trim() || 'default-workspace';
    const deviceKey = taskDeviceId?.trim() || 'local-device';
    const agentKey = taskAgentId?.trim() || 'root-agent';
    return `${workspaceKey}:${deviceKey}:${agentKey}`;
  }, [selectedWorkspaceTaskScopeId, taskAgentId, taskDeviceId]);
  useActiveSessionsStream(
    shouldLoadTasks && sessionHistoryMatchesCollection && Boolean(taskAgentId)
  );
  React.useEffect(() => {
    if (!shouldLoadTasks || !taskAgentId || !sessionHistoryMatchesCollection) {
      return;
    }
    const requestKey = taskLoadingScopeKey;
    if (taskSessionHistoryLoadKeyRef.current === requestKey) {
      return;
    }
    const timeout = window.setTimeout(() => {
      taskSessionHistoryLoadKeyRef.current = requestKey;
      void loadRecentConversations(TASK_SESSION_HISTORY_LIMIT, taskAgentId, 0, {
        force: taskSummaries.length === 0,
      }).catch(error => {
        taskSessionHistoryLoadKeyRef.current = null;
        console.warn('[TasksPage] Failed to load task chat session summaries:', error);
      });
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [
    loadRecentConversations,
    selectedWorkspaceTaskScopeId,
    shouldLoadTasks,
    taskAgentId,
    taskLoadingScopeKey,
    sessionHistoryMatchesCollection,
    taskSummaries.length,
  ]);
  const taskDefinitionSummaries = React.useMemo(() => {
    if (!employeeDirectory.ready) return [];
    const hasSnapshotTasks = (tasksQuery.data?.length ?? 0) > 0;
    if (!shouldLoadTasks && !hasSnapshotTasks) {
      return [];
    }
    return (tasksQuery.data ?? [])
      .filter(task => {
        if (task.kind === 'project') return false;
        if (taskDateScope === 'all' || task.isSystemTask) return true;
        const activityAt = Date.parse(task.lastRunAt || task.createdAt);
        return activityAt >= selectedWeekStartMs && activityAt < selectedWeekEndMs;
      })
      .map(task =>
        taskToSummary(task, {
          fallbackAgentId: taskAgentId,
          fallbackAgentName: tasksAgentName,
        })
      );
  }, [
    employeeDirectory.ready,
    taskDateScope,
    selectedWeekEndMs,
    selectedWeekStartMs,
    tasksAgentName,
    shouldLoadTasks,
    taskAgentId,
    tasksQuery.data,
  ]);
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
      (sessionHistoryMatchesCollection ? taskSummaries : []).filter(summary => {
        if (summaryMatchesWorkspace(summary, selectedWorkspace)) {
          return true;
        }
        const taskId = getSummaryTaskId(summary);
        if (taskId && taskDefinitionIds.has(taskId)) {
          return true;
        }
        return taskDefinitionSessionIds.has(summary.id);
      }),
    [
      sessionHistoryMatchesCollection,
      selectedWorkspace,
      taskDefinitionIds,
      taskDefinitionSessionIds,
      taskSummaries,
    ]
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
      const task = getSummaryContext(taskSummary)?.task as UITask | undefined;
      if (task?.delegatedExecution) return taskSummary;
      const chatSessionId = getSummaryChatSessionId(taskSummary);
      const matchingSession =
        (chatSessionId ? sessionSummaryById.get(chatSessionId) : undefined) ??
        sessionSummaryByTaskId.get(taskSummary.id);
      if (!matchingSession) {
        return taskSummary;
      }
      return mergeTaskDefinitionWithSessionSummary(taskSummary, matchingSession);
    });
    return mergedTaskDefinitionSummaries.sort(compareSummariesByActivityDesc);
  }, [sessionSummaryById, sessionSummaryByTaskId, taskDefinitionSummaries]);
  const canonicalTasksById = React.useMemo(
    () => new Map((tasksQuery.data ?? []).map(task => [task.id, task])),
    [tasksQuery.data]
  );
  const parentTaskLabels = React.useMemo(() => {
    const labels = new Map<string, { name: string; color?: string }>(projectLabels);
    for (const task of canonicalTasksById.values()) {
      if (task.workspaceId !== selectedWorkspaceTaskScopeId) continue;
      labels.set(task.id, {
        name: task.name,
        color: projectLabels.get(task.id)?.color,
      });
    }
    return labels;
  }, [canonicalTasksById, projectLabels, selectedWorkspaceTaskScopeId]);
  const visibleTaskSummaries = combinedTaskSummaries;
  const issueKeyBySummaryId = React.useMemo(
    () => buildTaskIssueKeyMap(visibleTaskSummaries, taskIssuePrefix),
    [taskIssuePrefix, visibleTaskSummaries]
  );
  const authoritativeTaskChatEntries = React.useMemo(
    () =>
      combinedTaskSummaries.flatMap(summary => {
        const canonicalTask = canonicalTasksById.get(summary.id);
        const chatTarget = canonicalTask?.chatTarget;
        const sessionId =
          chatTarget?.sessionId ??
          (canonicalTask?.delegatedExecution ? undefined : getSummaryChatSessionId(summary));
        if (!sessionId) {
          return [];
        }
        const taskId = getSummaryTaskId(summary) ?? summary.id;
        const taskLabel = issueKeyBySummaryId.get(summary.id) ?? taskId;
        const context = getSummaryContext(summary) ?? {};
        return [
          {
            summary: {
              ...summary,
              id: sessionId,
              ...(chatTarget ? { agentId: chatTarget.agentId } : {}),
              title: formatTaskConversationTitle(taskLabel, summary.title),
              sessionContext: {
                ...context,
                taskId,
                ticketId: taskLabel,
                chatSessionId: sessionId,
                ...(chatTarget?.workspaceId ? { workspaceId: chatTarget.workspaceId } : {}),
                ...(chatTarget ? { deviceId: chatTarget.deviceId } : {}),
              } as P1ChatConversationSummary['sessionContext'],
            },
            context: { source: 'custom' as const },
          },
        ];
      }),
    [canonicalTasksById, combinedTaskSummaries, issueKeyBySummaryId]
  );
  const tasksQueryRef = React.useRef(tasksQuery);
  tasksQueryRef.current = tasksQuery;
  const taskStreamingRefreshLastKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (
      !shouldLoadTasks ||
      !taskAgentId ||
      !taskStreamingRefreshKey ||
      !sessionHistoryMatchesCollection
    ) {
      return;
    }
    if (taskStreamingRefreshLastKeyRef.current === null) {
      taskStreamingRefreshLastKeyRef.current = taskStreamingRefreshKey;
      return;
    }
    if (taskStreamingRefreshLastKeyRef.current === taskStreamingRefreshKey) {
      return;
    }
    const timeout = window.setTimeout(() => {
      taskStreamingRefreshLastKeyRef.current = taskStreamingRefreshKey;
      void loadRecentConversations(TASK_SESSION_HISTORY_LIMIT, taskAgentId, 0, {
        force: true,
      }).catch(error => {
        console.warn(
          '[TasksPage] Failed to refresh task session summaries after stream update:',
          error
        );
      });
      void tasksQueryRef.current.refetch();
    }, 1000);
    return () => window.clearTimeout(timeout);
  }, [
    sessionHistoryMatchesCollection,
    loadRecentConversations,
    shouldLoadTasks,
    taskAgentId,
    taskStreamingRefreshKey,
  ]);
  const hasTaskRows = visibleTaskSummaries.length > 0;
  const tasksLoading =
    !hasTaskRows &&
    (!remoteScopedAgentReady ||
      (!employeeDirectory.ready && !employeeDirectory.error) ||
      (shouldLoadTasks && (tasksQuery.isLoading || tasksQuery.isFetching || sessionTasksLoading)));
  const handleTaskClick = React.useCallback(
    (summary: P1ChatConversationSummary) => {
      const context = getSummaryContext(summary);
      const taskId = getSummaryTaskId(summary);
      const canonicalTask = canonicalTasksById.get(taskId || summary.id);
      const delegatedExecution = canonicalTask?.delegatedExecution;
      const chatTarget = canonicalTask?.chatTarget;
      const sessionId = delegatedExecution
        ? chatTarget?.sessionId
        : (chatTarget?.sessionId ??
          getSummaryChatSessionId(summary) ??
          (taskId ? sessionSummaryByTaskId.get(taskId)?.id?.trim() : undefined) ??
          (!context?.task ? summary.id?.trim() : undefined));
      if (!sessionId) {
        return;
      }
      const resolvedAgentId = chatTarget?.agentId || summary.agentId?.trim() || taskAgentId;
      const resolvedAgentName =
        employeeDirectory.employees.find(
          employee => employee.employeeId === delegatedExecution?.employeeId
        )?.name ||
        summary.agentName?.trim() ||
        tasksAgentName ||
        'Assistant';
      const resolvedWorkspaceId =
        chatTarget?.workspaceId ||
        readTrimmedString(context?.workspaceId) ||
        selectedWorkspaceTaskScopeId;
      const resolvedDeviceId =
        chatTarget?.deviceId || readTrimmedString(context?.deviceId) || taskDeviceId;
      // The manager dock is device-scoped and cannot display an employee-device chat.
      // Navigate delegated work to its explicit device/session instead of hiding a new dock entry.
      if (!delegatedExecution && typeof window !== 'undefined' && isFloatingChatViewport(window)) {
        const nextTitle = resolveMiniChatTitle(summary.title, summary.sessionContext, { taskId });
        openMiniChat({
          sessionId,
          agentId: resolvedAgentId,
          title: nextTitle.title,
          hasExplicitTitle: nextTitle.hasExplicitTitle,
          participants: [
            {
              id: resolvedAgentId,
              name: resolvedAgentName,
            },
          ],
          taskId,
          workspaceId: resolvedWorkspaceId,
          deviceId: resolvedDeviceId,
          returnView: 'tasks',
        });
        return;
      }
      if (
        employeeDirectory.ready &&
        employeeDirectory.owner &&
        taskDeviceId &&
        taskAgentId &&
        selectedWorkspaceTaskScopeId &&
        resolvedDeviceId &&
        resolvedAgentId &&
        resolvedWorkspaceId === selectedWorkspaceTaskScopeId
      ) {
        useTaskChatReturnStore.getState().setContext({
          collection: {
            deviceId: taskDeviceId,
            workspaceId: selectedWorkspaceTaskScopeId,
            agentId: taskAgentId,
          },
          chat: {
            deviceId: resolvedDeviceId,
            workspaceId: resolvedWorkspaceId,
            agentId: resolvedAgentId,
            sessionId,
          },
        });
      }
      navigateToRemoteScopedChatSession(sessionId, {
        mode: 'text',
        agentId: resolvedAgentId,
        workspaceId: resolvedWorkspaceId,
        deviceId: resolvedDeviceId,
      });
      setCurrentView('new-chat');
    },
    [
      canonicalTasksById,
      employeeDirectory.employees,
      employeeDirectory.ready,
      employeeDirectory.owner,
      openMiniChat,
      selectedWorkspaceTaskScopeId,
      sessionSummaryByTaskId,
      setCurrentView,
      taskAgentId,
      taskDeviceId,
      tasksAgentName,
    ]
  );
  const handleOpenParentTask = React.useCallback(
    (parentId: string) => {
      const parent = canonicalTasksById.get(parentId);
      if (!parent || parent.workspaceId !== selectedWorkspaceTaskScopeId) return;
      handleTaskClick(
        taskToSummary(parent, {
          fallbackAgentId: taskAgentId,
          fallbackAgentName: tasksAgentName,
        })
      );
    },
    [canonicalTasksById, handleTaskClick, selectedWorkspaceTaskScopeId, taskAgentId, tasksAgentName]
  );
  const handleRecentChatClick = React.useCallback(
    (summary: P1ChatConversationSummary) => {
      setChatsOpen(false);
      handleTaskClick(summary);
    },
    [handleTaskClick]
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
      return buildRemoteBrowserRoutePath('deviceChat', {
        employeeId: deviceId,
      });
    }
    return '/';
  }, [selectedWorkspaceTaskScopeId, taskDeviceId]);
  const handleOpenNewChatPage = React.useCallback(
    (openEmptyChat = true) => {
      pushRemoteRoute({
        view: 'new-chat',
        sessionId: null,
        mode: 'text',
        agentId: null,
      });
      setCurrentView('new-chat');
      if (
        openEmptyChat &&
        typeof window !== 'undefined' &&
        isFloatingChatViewport(window) &&
        taskAgentId
      ) {
        if (newMiniChatPromiseRef.current) {
          return;
        }
        const promise = getRuntimeAPI()
          .initSession({
            agentId: taskAgentId,
            ...(selectedWorkspaceTaskScopeId ? { workspaceId: selectedWorkspaceTaskScopeId } : {}),
            userInitiated: true,
            focus: false,
          })
          .then(result => {
            const sessionId = result.sessionId?.trim();
            if (!result.success || !sessionId) {
              throw new Error(result.error || 'Failed to initialize chat session');
            }
            const sessionAgentId = result.agentId?.trim() || taskAgentId;
            openMiniChat({
              sessionId,
              agentId: sessionAgentId,
              title: '',
              hasExplicitTitle: false,
              participants: [{ id: sessionAgentId, name: tasksAgentName }],
              workspaceId: selectedWorkspaceTaskScopeId,
              deviceId: taskDeviceId,
              returnView: 'new-chat',
            });
          })
          .catch(error => {
            console.error('[TasksPage] Failed to open empty mini chat:', error);
            showError('Failed to start a new mini chat.');
          })
          .finally(() => {
            newMiniChatPromiseRef.current = null;
          });
        newMiniChatPromiseRef.current = promise;
        return;
      }
    },
    [
      openMiniChat,
      pushRemoteRoute,
      selectedWorkspaceTaskScopeId,
      setCurrentView,
      showError,
      taskAgentId,
      taskDeviceId,
      tasksAgentName,
    ]
  );

  const handleNewTask = React.useCallback((columnId?: TaskStatusBucket) => {
    setNewTaskDefaultColumnId(columnId ?? 'draft');
    setNewTaskDialogOpen(true);
  }, []);
  const handleTasksChanged = React.useCallback(async () => {
    await Promise.all([
      tasksQuery.refetch(),
      taskAgentId && sessionHistoryMatchesCollection
        ? loadRecentConversations(TASK_SESSION_HISTORY_LIMIT, taskAgentId, 0, {
            force: true,
          })
        : Promise.resolve({ success: true }),
    ]);
  }, [sessionHistoryMatchesCollection, loadRecentConversations, taskAgentId, tasksQuery]);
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
      const deviceId = readTrimmedString(context?.deviceId);
      const agentId = readTrimmedString(taskRecord.__remoteAgentId) ?? taskSettingsSummary.agentId;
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
          updates:
            taskRecord.isSystemTask === true
              ? { status: draft.status }
              : {
                  name: draft.name,
                  description: draft.description,
                  status: draft.status,
                  categories,
                  parentTaskId: draft.parentTaskId || null,
                  blockedByTaskIds,
                  ...(typeof taskRecord.complexity === 'string'
                    ? { complexity: draft.complexity }
                    : {}),
                  ...(draft.priority ? { priority: draft.priority } : {}),
                  ...(workspaceId ? { workspaceId } : {}),
                },
          ...(deviceId ? { deviceId } : {}),
          ...(agentId ? { agentId } : {}),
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
          ...(draft.attachments?.some(attachment => attachment.kind === 'image')
            ? {
                images: draft.attachments
                  .filter(
                    attachment =>
                      attachment.kind === 'image' &&
                      typeof attachment.dataUrl === 'string' &&
                      isTaskImageMimeType(attachment.mimeType)
                  )
                  .map(attachment => ({
                    dataUrl: attachment.dataUrl!,
                    name: attachment.name,
                    mimeType: attachment.mimeType as TaskImageMimeType,
                  })),
              }
            : {}),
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
      return buildRemoteBrowserRoutePath('deviceTasks', {
        employeeId: deviceId,
      });
    }
    return '/tasks';
  }, [selectedWorkspaceTaskScopeId, taskDeviceId]);
  const availableCycleStartDates = React.useMemo(
    () =>
      [
        ...new Set(
          visibleTaskSummaries
            .map(summary => readTrimmedString(getTaskSettingsRecord(summary).cycleStartDate))
            .filter((date): date is string => Boolean(date))
        ),
      ]
        .sort()
        .reverse(),
    [visibleTaskSummaries]
  );
  const availableTaskTags = React.useMemo(
    () =>
      [
        ...new Set(
          visibleTaskSummaries.flatMap(summary =>
            normalizeTaskCategoryList(getTaskSettingsRecord(summary).categories)
          )
        ),
      ].sort((first, second) => first.localeCompare(second)),
    [visibleTaskSummaries]
  );
  const filteredTaskSummaries = React.useMemo(() => {
    const source =
      selectedProjectId === 'all'
        ? visibleTaskSummaries
        : visibleTaskSummaries.filter(summary => {
            const parentId = readTrimmedString(getTaskSettingsRecord(summary).parentTaskId);
            return selectedProjectId === 'unassigned' ? !parentId : parentId === selectedProjectId;
          });
    return source.filter(
      summary =>
        summaryMatchesSearch(summary, taskSearch) &&
        (selectedTaskTag === 'all' ||
          normalizeTaskCategoryList(getTaskSettingsRecord(summary).categories).includes(
            selectedTaskTag
          )) &&
        (selectedCycleStartDate === 'all' ||
          (selectedCycleStartDate === 'backlog'
            ? !readTrimmedString(getTaskSettingsRecord(summary).cycleStartDate)
            : (showTasksWithoutCycle &&
                !readTrimmedString(getTaskSettingsRecord(summary).cycleStartDate)) ||
              readTrimmedString(getTaskSettingsRecord(summary).cycleStartDate) ===
                (selectedCycleStartDate === 'current'
                  ? currentCycleStartDate
                  : selectedCycleStartDate))) &&
        (taskStatusScope === 'all' ||
          (getTaskStatusBucket(summary) === 'completed') === (taskStatusScope === 'completed'))
    );
  }, [
    currentCycleStartDate,
    selectedCycleStartDate,
    showTasksWithoutCycle,
    selectedProjectId,
    selectedTaskTag,
    taskSearch,
    taskStatusScope,
    visibleTaskSummaries,
  ]);
  const visibleTaskColumnIds = React.useMemo(
    () => TASK_STATUS_COLUMN_OPTIONS.map(option => option.id),
    []
  );
  const statusFilteredTaskSummaries = React.useMemo(() => {
    const sourceSummaries = filteredTaskSummaries;
    return [...sourceSummaries].sort(
      tasksView === 'list' ? compareTaskListSummaries : compareSummariesByActivityDesc
    );
  }, [filteredTaskSummaries, tasksView]);
  const recurringTaskSummaries = React.useMemo(
    () =>
      statusFilteredTaskSummaries.filter(summary =>
        hasRecurringTimeTrigger(getTaskSettingsRecord(summary).trigger)
      ),
    [statusFilteredTaskSummaries]
  );
  const nonRecurringTaskSummaries = React.useMemo(() => {
    const recurringIds = new Set(recurringTaskSummaries.map(summary => summary.id));
    return statusFilteredTaskSummaries.filter(summary => !recurringIds.has(summary.id));
  }, [recurringTaskSummaries, statusFilteredTaskSummaries]);
  const boardProjectGroups = React.useMemo(() => {
    const groups = new Map<
      string,
      { name: string; color: string; summaries: P1ChatConversationSummary[] }
    >();
    for (const project of projects) {
      if (selectedProjectId !== 'all' && selectedProjectId !== project.id) continue;
      groups.set(project.id, {
        name: project.name,
        color: /^#[0-9A-Fa-f]{6}$/.test(project.projectColor ?? '')
          ? project.projectColor!
          : '#6366f1',
        summaries: [],
      });
    }
    for (const summary of nonRecurringTaskSummaries) {
      const parentId = readTrimmedString(getTaskSettingsRecord(summary).parentTaskId);
      const groupId = parentId ?? 'unassigned';
      if (!groups.has(groupId)) {
        groups.set(groupId, {
          name: parentId ? 'Project unavailable' : 'No Project',
          color: '#9ca3af',
          summaries: [],
        });
      }
      groups.get(groupId)!.summaries.push(summary);
    }
    if (groups.size === 0) {
      groups.set('unassigned', {
        name: 'No Project',
        color: '#9ca3af',
        summaries: [],
      });
    }
    return [...groups.entries()];
  }, [projects, selectedProjectId, nonRecurringTaskSummaries]);
  const timelineGroups = React.useMemo(() => {
    const dated = new Map<string, P1ChatConversationSummary[]>();
    const undated: P1ChatConversationSummary[] = [];
    for (const summary of statusFilteredTaskSummaries) {
      const task = getTaskSettingsRecord(summary);
      const cycleStartDate = readTrimmedString(task.cycleStartDate);
      const key = cycleStartDate ? timelineDayKey(cycleStartDate) : null;
      if (!key) {
        undated.push(summary);
        continue;
      }
      dated.set(key, [...(dated.get(key) ?? []), summary]);
    }
    return [
      ...[...dated.entries()].sort(([first], [second]) => first.localeCompare(second)),
      ...(undated.length ? [['Backlog', undated] as const] : []),
    ];
  }, [statusFilteredTaskSummaries]);
  const timelineCycleStartDate =
    selectedCycleStartDate !== 'all' &&
    selectedCycleStartDate !== 'current' &&
    selectedCycleStartDate !== 'backlog'
      ? selectedCycleStartDate
      : currentCycleStartDate;
  const changeTimelineWeek = (weeks: number) => {
    setSelectedCycleStartDate(shiftPlanningCycle(timelineCycleStartDate, weeks));
  };
  const timelineDays = React.useMemo(() => {
    const firstDay = new Date(`${timelineCycleStartDate}T12:00:00Z`);
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(firstDay);
      date.setUTCDate(date.getUTCDate() + index);
      return date.toISOString().slice(0, 10);
    });
  }, [timelineCycleStartDate]);
  const timelineRows = React.useMemo(
    () =>
      timelineGroups.flatMap(([day, summaries]) =>
        day === 'Backlog' ? [] : summaries.map(summary => ({ day, summary }))
      ),
    [timelineGroups]
  );
  const backlogTasks = timelineGroups.find(([day]) => day === 'Backlog')?.[1] ?? [];
  const otherCycleTasks = timelineRows.filter(({ day }) => day !== timelineCycleStartDate);
  const handleSelectCurrentWeek = React.useCallback(() => {
    setSelectedWeekStartMs(currentWeekStartMs);
    setTaskDateScope('week');
  }, [currentWeekStartMs]);
  const handleTasksViewChange = React.useCallback(
    (nextView: TasksSurfaceView) => {
      setTasksView(nextView);
      if (typeof window === 'undefined') {
        return;
      }
      const url = new URL(window.location.href);
      if (nextView !== 'board') {
        url.searchParams.set('view', nextView);
      } else {
        url.searchParams.delete('view');
      }
      window.history.pushState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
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
        if (selectTaskEmployeeDevice(deviceId)) return;
        onSelectRemoteHeaderDevice?.(deviceId);
        navigateHeaderSelectorDevice(deviceId);
      }}
      onDeleteDevice={deviceId => {
        void onDeleteRemoteHeaderDevice?.(deviceId);
      }}
      workspaces={headerWorkspaces}
      selectedWorkspaceId={selectedHeaderWorkspaceId}
      onSelectDeviceWorkspace={(deviceId, workspaceId) => {
        if (workspaceId === selectedWorkspaceTaskScopeId && selectTaskEmployeeDevice(deviceId))
          return;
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
      onOpenAgentSettings={target => {
        const targetName = target.agentName.trim().toLowerCase();
        const matchingAgent = agents.find(candidate => {
          const candidateId = normalizePrimaryAssistantAgentId(candidate.id);
          return (
            candidateId === normalizePrimaryAssistantAgentId(target.agentId) ||
            candidate.name?.trim().toLowerCase() === targetName
          );
        });
        const workspaceAgentId =
          normalizePrimaryAssistantAgentId(matchingAgent?.id ?? target.agentId) ?? taskAgentId;
        openAgentConfigForTarget({
          agentId: workspaceAgentId,
          agentName: target.agentName,
          device: target.device,
        });
      }}
    />
  );
  const handleRecentEmployeeSelect = (deviceId: string, workspaceId: string) => {
    if (workspaceId === selectedWorkspaceTaskScopeId && selectTaskEmployeeDevice(deviceId)) {
      setChatsOpen(false);
      return;
    }
    if (onSelectRemoteHeaderDeviceWorkspace) {
      onSelectRemoteHeaderDeviceWorkspace(deviceId, workspaceId);
    } else {
      onSelectRemoteHeaderDevice?.(deviceId);
      onSelectRemoteHeaderWorkspace?.(workspaceId);
    }
    setSelectedWorkspaceId(workspaceId, { selectionMode: 'auto' });
    navigateHeaderSelectorDevice(deviceId, workspaceId);
    setChatsOpen(false);
  };

  return (
    <div className="aglit-new-chat-surface aglit-tasks-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950">
      <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
      <div className="relative z-20 flex h-full min-h-0 w-full min-w-0 max-w-full flex-col overflow-hidden px-3 pb-3 pt-3 sm:px-7 sm:pb-7 sm:pt-4">
        <RemoteWorkspaceHeader
          selector={headerSelector}
          chatsOpen={chatsOpen}
          chatsPanel={
            <RecentConversationsPanel
              hideHeader={true}
              employeeStreams={headerSelectorDevices}
              selectedEmployeeDeviceId={headerSelectorSelectedDeviceId}
              selectedEmployeeWorkspaceId={selectedHeaderWorkspaceId}
              onEmployeeSelect={handleRecentEmployeeSelect}
              customEntries={authoritativeTaskChatEntries}
              includeTaskConversations={true}
              onConversationClick={handleRecentChatClick}
            />
          }
          tasksOpen={true}
          todoCount={0}
          chatMode="new"
          onToggleChats={() => setChatsOpen(open => !open)}
          onToggleTasks={() => undefined}
          tasksHref={tasksBoardHref}
          brandHref={newChatHref}
          onBrandClick={() => handleOpenNewChatPage(false)}
          onNewChat={handleOpenNewChatPage}
          newChatHref={newChatHref}
        />
        <main className="relative flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-hidden pt-3 sm:pt-4">
          {employeeDirectory.error ? (
            <div role="status" className="mb-2 flex items-center gap-2 text-sm text-amber-800">
              <span>Task employees could not be loaded.</span>
              <button
                type="button"
                className="underline"
                onClick={() => void employeeDirectory.refetch()}
              >
                Retry
              </button>
            </div>
          ) : null}
          {tasksQuery.errors.map(({ scopeIndex, scope, retry }) => (
            <div
              key={scopeIndex}
              role="status"
              className="mb-2 flex items-center gap-2 text-sm text-amber-800"
            >
              <span>{scope?.agentName || 'Workspace'} tasks could not be loaded.</span>
              <button type="button" className="underline" onClick={() => void retry()}>
                Retry
              </button>
            </div>
          ))}
          <div className="aglit-tasks-header flex shrink-0 flex-col gap-3 pb-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4 sm:pb-5">
            <div className="hidden min-w-0 flex-1 sm:block">
              <h1 className="text-[22px] font-semibold leading-7 text-neutral-950 sm:text-[28px] sm:leading-8">
                Tasks
              </h1>
              <p className="mt-1 line-clamp-2 text-[13px] font-medium leading-5 text-slate-700 sm:text-[15px] sm:leading-6">
                Track work across this workspace. Manage recurring work, scheduled work, and ad hoc
                work.
              </p>
            </div>
            <div className="aglit-tasks-actions relative flex min-w-0 flex-wrap items-center gap-1.5 lg:gap-2">
              <button
                type="button"
                onClick={handleSelectCurrentWeek}
                className="inline-flex h-9 min-w-0 flex-1 items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-semibold text-neutral-900 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 sm:h-10 sm:flex-none sm:px-3 sm:text-sm"
              >
                <span className="min-w-0 truncate sm:hidden">
                  {taskDateScope === 'all' ? 'All dates' : formatWeekRange(selectedWeekStartMs)}
                </span>
                <span className="hidden lg:inline">This week</span>
              </button>
              <span className="hidden min-w-0 flex-1 truncate px-1 text-xs font-medium text-slate-500 lg:inline lg:flex-none lg:px-2 lg:text-sm">
                {taskDateScope === 'all' ? 'All dates' : formatWeekRange(selectedWeekStartMs)}
              </span>
              <button
                type="button"
                onClick={() => setMobileTaskSearchOpen(open => !open)}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border shadow-sm transition lg:hidden ${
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
              <label className="hidden h-10 min-w-[220px] items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm focus-within:ring-2 focus-within:ring-neutral-900/10 lg:inline-flex">
                <Search className="h-4 w-4 text-neutral-500" aria-hidden="true" />
                <input
                  value={taskSearch}
                  onChange={event => setTaskSearch(event.target.value)}
                  placeholder="Search tasks"
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-neutral-400"
                  aria-label="Search tasks"
                />
              </label>
              <button
                type="button"
                onClick={() => setTaskFiltersOpen(open => !open)}
                aria-label="Filter tasks"
                title="Filter tasks"
                aria-expanded={taskFiltersOpen}
                aria-controls="task-filters"
                className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border shadow-sm sm:h-10 sm:w-10 ${taskFiltersOpen || selectedProjectId !== 'all' || selectedTaskTag !== 'all' || selectedCycleStartDate !== 'all' || taskDateScope !== 'all' || taskStatusScope !== 'active' ? 'border-neutral-950 bg-neutral-950 text-white' : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'}`}
              >
                <ListFilter className="h-4 w-4" aria-hidden="true" />
              </button>
              {mobileTaskSearchOpen ? (
                <label className="order-10 inline-flex h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm focus-within:ring-2 focus-within:ring-neutral-900/10 lg:hidden">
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
              <div
                className={`${taskFiltersOpen ? 'flex' : 'hidden'} absolute right-0 top-full z-30 mt-2 max-h-[70vh] w-[min(28rem,calc(100vw-2rem))] flex-col items-stretch gap-3 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-3 shadow-lg`}
                aria-label="Task filters"
                id="task-filters"
                onKeyDown={event => {
                  if (event.key === 'Escape') setTaskFiltersOpen(false);
                }}
              >
                <label className="flex items-center gap-2 text-sm font-medium text-neutral-700">
                  Dates
                  <select
                    aria-label="Filter tasks by dates"
                    value={taskDateScope}
                    onChange={event => setTaskDateScope(event.target.value as 'all' | 'week')}
                    className="h-9 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900"
                  >
                    <option value="all">All dates</option>
                    <option value="week">Selected week</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-sm font-medium text-neutral-700">
                  Status
                  <select
                    aria-label="Filter tasks by status"
                    value={taskStatusScope}
                    onChange={event =>
                      setTaskStatusScope(event.target.value as 'active' | 'completed' | 'all')
                    }
                    className="h-9 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900"
                  >
                    <option value="active">Active</option>
                    <option value="completed">Completed</option>
                    <option value="all">All statuses</option>
                  </select>
                </label>
                <label className="flex min-w-0 items-center gap-2 text-sm font-medium text-neutral-700">
                  Project
                  <select
                    aria-label="Filter tasks by Project"
                    value={selectedProjectId}
                    disabled={
                      projectsQuery.isLoading ||
                      Boolean(projectsQuery.error && projects.length === 0)
                    }
                    onChange={event => setSelectedProjectId(event.target.value)}
                    className="h-9 max-w-52 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900"
                  >
                    <option value="all">All tasks</option>
                    <option value="unassigned">No project</option>
                    {projects.map(project => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2 text-sm font-medium text-neutral-700">
                  Cycle
                  <select
                    aria-label="Filter tasks by cycle"
                    value={selectedCycleStartDate}
                    onChange={event => setSelectedCycleStartDate(event.target.value)}
                    className="h-9 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900"
                  >
                    <option value="all">All cycles</option>
                    <option value="backlog">Backlog</option>
                    <option value="current">Current week</option>
                    {selectedCycleStartDate !== 'all' &&
                    selectedCycleStartDate !== 'backlog' &&
                    selectedCycleStartDate !== 'current' &&
                    (!availableCycleStartDates.includes(selectedCycleStartDate) ||
                      selectedCycleStartDate === currentCycleStartDate) ? (
                      <option value={selectedCycleStartDate}>
                        Week of {selectedCycleStartDate}
                      </option>
                    ) : null}
                    {availableCycleStartDates
                      .filter(date => date !== currentCycleStartDate)
                      .map(date => (
                        <option key={date} value={date}>
                          Week of {date}
                        </option>
                      ))}
                  </select>
                </label>
                {selectedCycleStartDate !== 'all' && selectedCycleStartDate !== 'backlog' ? (
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-neutral-700">
                    <input
                      type="checkbox"
                      checked={showTasksWithoutCycle}
                      onChange={event => setShowTasksWithoutCycle(event.target.checked)}
                      className="h-4 w-4 rounded border-neutral-300 accent-neutral-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950"
                    />
                    Show tasks without a cycle
                  </label>
                ) : null}
                {projectsQuery.isLoading ? (
                  <span role="status" className="text-xs text-neutral-500">
                    Loading Projects…
                  </span>
                ) : null}
                <label className="flex items-center gap-2 text-sm font-medium text-neutral-700">
                  Tag
                  <select
                    aria-label="Filter tasks by tag"
                    value={selectedTaskTag}
                    onChange={event => setSelectedTaskTag(event.target.value)}
                    className="h-9 min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900"
                  >
                    <option value="all">All tags</option>
                    {availableTaskTags.map(tag => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedProjectId('all');
                    setSelectedTaskTag('all');
                    setSelectedCycleStartDate('all');
                    setShowTasksWithoutCycle(false);
                    setTaskDateScope('all');
                    setTaskStatusScope('all');
                  }}
                  className="rounded-lg border border-neutral-200 px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
                >
                  Clear filters
                </button>
                {projectsQuery.error ? (
                  <span role="alert" className="flex items-center gap-2 text-xs text-red-700">
                    Projects could not be loaded.
                    <button
                      type="button"
                      className="underline"
                      onClick={() => void projectsQuery.refetch()}
                    >
                      Retry
                    </button>
                  </span>
                ) : null}
                {projects.some(project => project.id === selectedProjectId) ? (
                  <button
                    type="button"
                    disabled={openProjectChatMutation.isPending}
                    onClick={() => {
                      const project = projects.find(entry => entry.id === selectedProjectId);
                      if (!project) return;
                      void openProjectChatMutation
                        .mutateAsync(project.id)
                        .then(readyProject => {
                          handleTaskClick(
                            taskToSummary(readyProject, {
                              fallbackAgentId: taskAgentId,
                              fallbackAgentName: tasksAgentName,
                            })
                          );
                        })
                        .catch(error =>
                          showError(
                            error instanceof Error ? error.message : 'Project chat unavailable'
                          )
                        );
                    }}
                    className="h-9 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-semibold"
                  >
                    Open Project chat
                  </button>
                ) : null}
              </div>
              <nav
                aria-label="Task views"
                className="inline-flex h-9 shrink-0 items-center rounded-lg border border-neutral-200 bg-white p-0.5 sm:h-10"
              >
                {(
                  [
                    ['board', 'Board', Grid3X3],
                    ['list', 'List', ListFilter],
                    ['timeline', 'Timeline', CalendarClock],
                  ] as const
                ).map(([view, label, Icon]) => (
                  <button
                    key={view}
                    type="button"
                    onClick={() => handleTasksViewChange(view)}
                    aria-label={`${label} view`}
                    title={`${label} view`}
                    aria-pressed={tasksView === view}
                    className={`inline-flex h-full w-9 items-center justify-center rounded-md text-xs font-semibold ${tasksView === view ? 'bg-neutral-950 text-white' : 'text-neutral-600 hover:bg-neutral-50'}`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </button>
                ))}
              </nav>
            </div>
          </div>
          {tasksView !== 'list' && recurringTaskSummaries.length > 0 ? (
            <section
              aria-label="Recurring Tasks"
              className="mb-3 max-h-56 shrink-0 overflow-y-auto rounded-lg border border-neutral-200 bg-white"
            >
              <h2 className="sticky top-0 z-10 border-b border-neutral-100 bg-white px-4 py-2 text-xs font-bold uppercase tracking-wide text-neutral-600">
                Recurring Tasks{' '}
                <span className="ml-1 text-neutral-400">{recurringTaskSummaries.length}</span>
              </h2>
              <TaskListPanel
                summaries={recurringTaskSummaries}
                issuePrefix={taskIssuePrefix}
                issueKeyBySummaryId={issueKeyBySummaryId}
                projectLabels={projectLabels}
                assigneeNames={assigneeNames}
                onOpenParentTask={handleOpenParentTask}
                parentTaskLabels={parentTaskLabels}
                onTaskClick={handleTaskClick}
                onTaskSettings={handleOpenTaskSettings}
                compactRows
              />
            </section>
          ) : null}
          <section className="relative min-h-0 min-w-0 max-w-full flex-1 overflow-hidden">
            {tasksView === 'board' ? (
              <div className="h-full overflow-y-auto" aria-label="Project Board">
                {boardProjectGroups.map(([projectId, group]) => (
                  <section
                    key={projectId}
                    className="mb-6 min-w-0"
                    aria-label={`${group.name} tasks`}
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="h-3 w-3 shrink-0 rounded-full"
                        style={{ backgroundColor: group.color }}
                      />
                      <h2 className="min-w-0 truncate text-sm font-bold text-neutral-900">
                        {group.name}
                      </h2>
                      <span className="text-xs text-neutral-500">{group.summaries.length}</span>
                    </div>
                    <div className="min-w-0">
                      <TaskBoardPanel
                        issuePrefix={taskIssuePrefix}
                        agentName={tasksAgentName}
                        issueKeyBySummaryId={issueKeyBySummaryId}
                        focusedTaskId={focusedTaskId}
                        onTaskClick={handleTaskClick}
                        onTaskSettings={handleOpenTaskSettings}
                        onRunTask={handleRunTask}
                        runningTaskId={runningTaskId}
                        summaries={group.summaries}
                        dependencySummaries={combinedTaskSummaries}
                        visibleColumnIds={visibleTaskColumnIds}
                        loading={tasksLoading}
                        compactCards
                        projectLabel={{ name: group.name, color: group.color }}
                        assigneeNames={assigneeNames}
                        onOpenParentTask={handleOpenParentTask}
                        parentTaskLabels={parentTaskLabels}
                        searchQuery=""
                        showHeader={false}
                        onNewTask={handleNewTask}
                        onTasksChanged={handleTasksChanged}
                      />
                    </div>
                  </section>
                ))}
              </div>
            ) : tasksView === 'list' ? (
              <div className="h-full overflow-y-auto" aria-label="Task list">
                <TaskListPanel
                  focusedTaskId={focusedTaskId}
                  onTaskClick={handleTaskClick}
                  onTaskSettings={handleOpenTaskSettings}
                  onRunTask={handleRunTask}
                  runningTaskId={runningTaskId}
                  summaries={statusFilteredTaskSummaries}
                  issuePrefix={taskIssuePrefix}
                  issueKeyBySummaryId={issueKeyBySummaryId}
                  projectLabels={projectLabels}
                  assigneeNames={assigneeNames}
                  onOpenParentTask={handleOpenParentTask}
                  parentTaskLabels={parentTaskLabels}
                  compactRows
                  loading={tasksLoading}
                />
              </div>
            ) : (
              <div
                className="h-full overflow-y-auto rounded-xl border border-neutral-200 bg-white p-3 sm:p-5"
                aria-label="Task timeline"
              >
                {timelineGroups.length === 0 ? (
                  <p className="text-sm text-neutral-500">No tasks to display.</p>
                ) : null}
                {timelineDays.length > 0 ? (
                  <div className="mb-5" aria-label="Selected planning cycle">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-neutral-700">
                        Planning cycle · {timelineDays[0]} – {timelineDays[timelineDays.length - 1]}
                      </h2>
                      <div className="flex gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => changeTimelineWeek(-1)}
                          aria-label="Previous planning week"
                          className="rounded border border-neutral-200 px-2 py-1 hover:bg-neutral-50"
                        >
                          Previous
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedCycleStartDate('current')}
                          aria-label="Current planning week"
                          className="rounded border border-neutral-200 px-2 py-1 hover:bg-neutral-50"
                        >
                          Current
                        </button>
                        <button
                          type="button"
                          onClick={() => changeTimelineWeek(1)}
                          aria-label="Next planning week"
                          className="rounded border border-neutral-200 px-2 py-1 hover:bg-neutral-50"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                    <div className="overflow-x-auto rounded-lg border border-neutral-200">
                      <div
                        style={{
                          minWidth: `${256 + timelineDays.length * 112}px`,
                        }}
                      >
                        <div className="flex border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600">
                          <span className="w-64 shrink-0 border-r border-neutral-200 px-3 py-2">
                            Project / task
                          </span>
                          <div
                            className="grid flex-1"
                            style={{
                              gridTemplateColumns: `repeat(${timelineDays.length}, minmax(112px, 1fr))`,
                            }}
                          >
                            {timelineDays.map(day => (
                              <span
                                key={day}
                                className="border-r border-neutral-200 px-2 py-2 text-center"
                              >
                                {new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
                                  month: 'short',
                                  day: 'numeric',
                                })}
                              </span>
                            ))}
                          </div>
                        </div>
                        {timelineRows
                          .filter(({ day }) => day === timelineCycleStartDate)
                          .map(({ summary }) => {
                            const parentId = readTrimmedString(
                              getTaskSettingsRecord(summary).parentTaskId
                            );
                            const project = projects.find(entry => entry.id === parentId);
                            const color =
                              project?.projectColor &&
                              /^#[0-9A-Fa-f]{6}$/.test(project.projectColor)
                                ? project.projectColor
                                : '#6366f1';
                            return (
                              <div
                                key={summary.id}
                                className="flex border-b border-neutral-100 text-sm last:border-b-0"
                              >
                                <button
                                  type="button"
                                  onClick={() => handleTaskClick(summary)}
                                  className="w-64 shrink-0 border-r border-neutral-200 px-3 py-2 text-left hover:bg-neutral-50"
                                  title={summary.title}
                                >
                                  <span className="block break-words font-semibold text-neutral-900">
                                    {summary.title}
                                  </span>
                                  <span className="block truncate text-xs text-neutral-500">
                                    {project?.name ??
                                      (parentId ? 'Project unavailable' : 'No Project')}
                                  </span>
                                </button>
                                <div
                                  className="grid flex-1"
                                  style={{
                                    gridTemplateColumns: `repeat(${timelineDays.length}, minmax(112px, 1fr))`,
                                  }}
                                >
                                  <div
                                    className="flex min-h-14 items-center px-2"
                                    style={{ gridColumn: '1 / -1' }}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => handleTaskClick(summary)}
                                      className="w-full rounded-md px-3 py-1.5 text-left text-xs font-semibold text-white shadow-sm hover:opacity-85"
                                      style={{ backgroundColor: color }}
                                      aria-label={`Open ${summary.title}, planned for week of ${timelineCycleStartDate}`}
                                    >
                                      {TASK_STATUS_COLUMN_OPTIONS.find(
                                        option => option.id === getTaskStatusBucket(summary)
                                      )?.label ?? 'Task'}
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    </div>
                  </div>
                ) : null}
                {otherCycleTasks.length > 0 ? (
                  <section aria-label="Other planning cycles" className="mb-5">
                    <h2 className="mb-2 text-sm font-semibold text-neutral-700">Other cycles</h2>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {otherCycleTasks.map(({ day, summary }) => (
                        <button
                          key={summary.id}
                          type="button"
                          onClick={() => handleTaskClick(summary)}
                          className="min-w-0 rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-left hover:border-neutral-400"
                        >
                          <span className="block break-words text-sm font-semibold text-neutral-900">
                            {summary.title}
                          </span>
                          <span className="text-xs text-neutral-600">
                            Week of {day} ·{' '}
                            {
                              TASK_STATUS_COLUMN_OPTIONS.find(
                                option => option.id === getTaskStatusBucket(summary)
                              )?.label
                            }
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}
                {backlogTasks.length > 0 ? (
                  <section aria-label="Backlog tasks">
                    <h2 className="mb-2 text-sm font-semibold text-neutral-700">
                      Backlog · No planning cycle
                    </h2>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {backlogTasks.map(summary => (
                        <button
                          key={summary.id}
                          type="button"
                          onClick={() => handleTaskClick(summary)}
                          className="min-w-0 rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-left hover:border-neutral-400"
                        >
                          <span className="block break-words text-sm font-semibold text-neutral-900">
                            {summary.title}
                          </span>
                          <span className="text-xs text-neutral-600">
                            {
                              TASK_STATUS_COLUMN_OPTIONS.find(
                                option => option.id === getTaskStatusBucket(summary)
                              )?.label
                            }
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}
              </div>
            )}
          </section>
        </main>
      </div>
      <NewTaskDialog
        open={newTaskDialogOpen}
        projects={projects}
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
        projects={projects}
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
    </div>
  );
});
