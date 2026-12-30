import { ManifestQueue } from '../components/tasks/ManifestQueue';
import { TaskConcurrency } from '../components/tasks/TaskConcurrency';
import { Dialog } from '../components/Dialog';
import {
  isMobileNativeRuntimeView,
  isPrivateNativeRuntimeView,
  mobileNativeRuntimeDeviceId,
  mobileNativeRuntimeEmployeeId,
} from '../api/private-native-runtime';
import { customerHostConfiguredEmployeeId } from '../api/customer-host-transport';
/* eslint-disable max-lines */
import React from 'react';
import { createPortal } from 'react-dom';

import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { isTaskLifecycleAction, parseTaskCompletionArtifacts, type TaskCompletionArtifact, type TaskLifecycleAction } from '@aglit-ai/types';
import { TaskResults, TaskResultsEditor, readTaskResults } from '../components/tasks/TaskResults';
import {
  CalendarClock,
  Clock,
  Filter,
  Grid3X3,
  List,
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
import { runtimeAPI } from '../api/runtime-api';
import { RecentConversationsPanel } from '../components/RecentConversationsPanel';
import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import { useEmployeeConnectionWarnings } from '../hooks/useEmployeeConnectionWarnings';
import { isEmployeeConnectionError } from '../utils/employeeConnectionError';
import { isDeviceOffline } from '../components/aglit/RemoteEmployeeSelector.model';
import { isTransientTaskLoadError } from '../hooks/taskQueryHelpers';
import { EmployeePageHeader } from '../components/aglit/EmployeePageHeader';
import { ChatInputPanel } from '../components/chat/shared/ChatInputPanel';
import { SessionSubtasksTab } from '../components/chat/SessionSubtasksTab';
import { TaskBoardPanel, buildTaskIssueKeyMap, type TaskColumnSortMode } from '../components/tasks/TaskBoardPanel';
import { useTaskAttentionBadge } from '../hooks/useTaskAttentionBadge';
import { TaskListPanel } from '../components/tasks/TaskListPanel';
import { getTaskAssigneeName } from '../components/tasks/TaskCompactMetadata';
import { TaskFilterPanel } from '../components/tasks/TaskFilterPanel';
import { TaskReassignForm, type TaskReassignScope } from '../components/tasks/TaskReassignForm';
import { finishTasksPageTiming } from '../utils/operationsTiming';
import { FleetHealthButton } from '../components/tasks/FleetHealthDialog';
import { prepareDeviceOncall } from '../components/chat/new-chat/AskOncallButton';
import { useNewChatAction } from '../components/chat/new-chat/WindowedChatButton';
import { ChatWorkspaceControls } from '../components/chat/new-chat/ChatWorkspaceControls';
import { TaskTimelinePanel } from '../components/tasks/TaskTimelinePanel';
import { taskMatchesCreator } from '../components/tasks/projectUserFilter';
import {
  pickDistinctTaskUpdate,
  sanitizeTaskPresentationText,
} from '../components/tasks/taskPresentation';
import { resolveTaskRecordProofPath } from '../components/tasks/taskProofPreview';
import {
  taskReviewCompletion,
  type TaskStatusBucket,
  getTaskBoardColumnId,
  getTaskDependencyIds,
  getTaskStatusBucket,
  isOnDemandTaskSummary,
  taskCancellationReasons,
  type TaskCancellationResolution,
} from '../components/tasks/taskStatus';
import {
  getLatestTaskActivity,
  shouldPreferTaskDefinition,
} from '../components/tasks/taskSummaryFreshness';
import { calendarWeekStart, shiftCalendarWeek } from '../components/tasks/taskTimelineDate';
import { buildRemoteAccessViewPath } from '../config/api';
import { isFloatingChatViewport } from '../constants/responsiveLayout';
import { INITIAL_SESSION_HISTORY_PAGE_SIZE } from '../constants/sessionHistoryPagination';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import { useAuth } from '../hooks/useAuth';
import { useInstalledRuntimeEmployee } from '../hooks/useInstalledRuntimeEmployee';
import { useTaskEmployeeDirectory } from '../hooks/useTaskEmployeeDirectory';
import {
  consumeTaskEmployeeVisitReset,
  EMPLOYEE_CHAT_LOADING_TIMEOUT_MS,
  resolveEmployeeChatLoadStatus,
  resolveTaskEmployeeSelectionId,
  resolveTaskHeaderSelectedDeviceId,
  taskEmployeeVisitKey,
} from './taskEmployeeSelection';
import {
  type TaskSequenceGraph,
  type TaskTrigger,
  type Task as UITask,
  useCancelTaskChat,
  useCreateTask,
  useRunTask,
  useTasks,
  useUpdateTask,
} from '../hooks/useTasks';
import { useToast } from '../hooks/useToast';
import {
  type PendingAttachmentState,
  normalizePendingAttachments,
  useAttachmentStore,
  useAttachmentStorageKey,
} from '../stores/attachmentStore';
import { usePageStore } from '../stores/pageStore';
import { useChatCompanionPageStore } from '../stores/chatCompanionPageStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import {
  DEFAULT_TASK_FILTER,
  defaultTaskRange,
  taskFilterScopeKey,
  taskRangeBoundsMs,
} from '../stores/taskFilterPreference';
import { useTasksSurfaceStore } from '../stores/tasksSurfaceStore';
import type { TasksSurfaceView } from '../stores/tasksSurfaceStore';
import { resolveMiniChatTitle } from '../stores/webChatDockStore';
import {
  formatTaskConversationTitle,
  isGenericConversationTitle,
} from '../utils/conversationDisplayTitle';
import { openWindowedChat } from '../components/employeeChatLinkNavigation';
import { buildRemoteChatReturnRoute } from '../utils/remoteChatReturnRoute';
import { navigateToRemoteScopedChatSession } from '../utils/remoteScopedNavigation';

/** How long the board waits for a computer whose session is still connecting. */
const TASK_CONNECT_GRACE_MS = 30_000;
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

const companyUserMatchesScope = (
  user: CompanyUserRow,
  workspace: { organizationId?: string; teamId?: string }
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
    employeeId: sessionSummary.employeeId || taskSummary.employeeId,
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
    awaitingUserMessage: sessionSummary.awaitingUserMessage,
    pausedAction: sessionSummary.pausedAction,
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

const getTaskEmployeeId = (task: UITask, fallbackEmployeeId: string): string => {
  const directEmployeeId = (task as Record<string, unknown>).employeeId;
  if (typeof directEmployeeId === 'string' && directEmployeeId.trim().length > 0) {
    return directEmployeeId.trim();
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
      const employeeId = (config as Record<string, unknown>).employeeId;
      if (typeof employeeId === 'string' && employeeId.trim().length > 0) {
        return employeeId.trim();
      }
    }
  }
  return fallbackEmployeeId;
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
    fallbackEmployeeId: string;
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
  const deviceId =
    typeof taskRecord.__remoteDeviceId === 'string' && taskRecord.__remoteDeviceId.trim()
      ? taskRecord.__remoteDeviceId.trim()
      : undefined;
  const remoteEmployeeId =
    typeof taskRecord.__remoteEmployeeId === 'string' && taskRecord.__remoteEmployeeId.trim()
      ? taskRecord.__remoteEmployeeId.trim()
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
    employeeId: getTaskEmployeeId(task, remoteEmployeeId || options.fallbackEmployeeId),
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
  // Closing a task is activity: a task completed or cancelled today belongs in today's range
  // even when its last run is older, otherwise closed work never reaches its board column.
  const bucket = getTaskStatusBucket(summary);
  const closedAtMs =
    bucket === 'completed' || bucket === 'cancelled'
      ? Math.max(parseSummaryTimeMs(context?.updatedAt), parseSummaryTimeMs(task?.updatedAt))
      : 0;
  const runActivityMs = Math.max(
    closedAtMs,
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

const TASK_STATUS_COLUMN_OPTIONS: Array<{
  id: TaskStatusBucket;
  label: string;
}> = [
  { id: 'draft', label: 'Backlog' },
  { id: 'active', label: 'In Progress' },
  { id: 'paused', label: 'Needs Attention' },
  { id: 'ready_for_review', label: 'Ready for review' },
  { id: 'completed', label: 'Completed' },
];
const TASK_FILTER_COLUMN_OPTIONS: Array<{ id: TaskStatusBucket; label: string }> = [
  ...TASK_STATUS_COLUMN_OPTIONS.filter(option => getTaskBoardColumnId(option.id) === option.id),
  { id: 'cancelled', label: 'Cancelled' },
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
  teamSendersOnly: boolean;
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
  TASK_STATUS_COLUMN_OPTIONS.find(option => option.id === columnId)?.label ?? 'Backlog';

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
    teamSendersOnly: true,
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
        provider: 'gmail',
        mailbox: draft.emailMailbox.trim() || 'default',
        from: draft.emailFrom.trim() || undefined,
        to: draft.emailTo.trim() || undefined,
        subjectIncludes: draft.emailSubjectIncludes.trim() || undefined,
        allowPolicy: draft.teamSendersOnly ? 'team_members' : 'match_only',
        onDenied: { action: 'ignore' },
      },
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
  employeeId: string | undefined
): TaskSequenceGraph => {
  const allowedToolIds = parseNewTaskListText(draft.allowedToolsText);
  const allowedWebsites = parseNewTaskListText(draft.allowedWebsitesText);
  const securityProfileId = draft.securityProfileId.trim();
  if (isMobileNativeRuntimeView()) {
    if (securityProfileId || allowedToolIds.length || allowedWebsites.length || draft.attachments?.length) throw new Error('Attachments and workflow policy overrides are unavailable on this phone');
    return { tool: { id: `create-chat-${Date.now()}`, type: 'call-tool', config: { toolId: 'p1_chat', employeeId: employeeId?.trim() || '', arguments: { action: 'send_message', message: buildNewTaskMessage(draft) } } } } as TaskSequenceGraph;
  }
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
        employeeId: employeeId?.trim() || 'root-agent',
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
  parentTasks: UITask[];
  employeeName: string;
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

export const NewTaskDialog = React.memo(function NewTaskDialog({
  open,
  creating,
  parentTasks,
  employeeName,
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
  const attachmentKey = useAttachmentStorageKey(NEW_TASK_ATTACHMENT_SESSION_ID);
  const pendingAttachments = useAttachmentStore(state =>
    normalizePendingAttachments(state.attachments[attachmentKey])
  );

  React.useEffect(() => {
    if (open) {
      setDraft(buildInitialNewTaskDraft(currentUserEmail, defaultColumnId));
      useAttachmentStore.getState().clearPendingAttachment(attachmentKey);
    }
  }, [currentUserEmail, defaultColumnId, open, attachmentKey]);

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
    useAttachmentStore.getState().clearPendingAttachment(attachmentKey);
  };

  return createPortal(
    <Dialog isOpen onClose={() => { if (!creating) onClose(); }} title={'New task'} description={`New task for ${employeeName}. Target: ${defaultColumnLabel}.`}
      showHeaderIcon={false} maxWidth="6xl" zIndex={100010}
      contentScrollable={false} contentClassName="flex min-h-0 flex-1 flex-col p-0">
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
                      Additional team members
                    </span>
                    <div className="mt-1 max-h-32 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-2">
                      {notificationRecipientsLoading ? (
                        <div className="flex items-center gap-2 px-1 py-2 text-xs text-neutral-500">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Loading team members
                        </div>
                      ) : additionalRecipientOptions.length === 0 ? (
                        <p className="px-1 py-2 text-xs text-neutral-500">
                          No additional team members available.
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
                    attachmentStorageKey={attachmentKey}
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
                  <label className="flex items-center gap-2 text-sm sm:col-span-2">
                    <input
                      type="checkbox"
                      checked={draft.teamSendersOnly}
                      disabled={creating}
                      onChange={event => {
                        const teamSendersOnly = event.currentTarget.checked;
                        setDraft(current => ({ ...current, teamSendersOnly }));
                      }}
                    />
                    Only accept matching email from team members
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
                    Parent task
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
                    <option value="">No parent</option>
                    {parentTasks.map(task => (
                      <option key={task.id} value={task.id}>
                        {task.name}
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
    </Dialog>,
    document.body
  );
});

type TaskSettingsPriority = '' | 'p0' | 'p1' | 'p2';

type TaskSettingsDraft = {
  completionArtifacts: TaskCompletionArtifact[];
  name: string;
  description: string;
  status: TaskStatusBucket;
  priority: TaskSettingsPriority;
  complexity: 'low' | 'medium' | 'high';
  categoriesText: string;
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
    blockedByTaskIdsText: getTaskDependencyIds(summary).join(', '),
    completionArtifacts: readTaskResults(task.completionArtifacts),
  };
};

const taskCancellationOptions = [
  { resolution: 'cancelled', label: 'Cancel task' },
  ...taskCancellationReasons,
] as const;

const taskCancellationNotes: Record<TaskCancellationResolution, string> = {
  cancelled: 'Cancelled from task settings.',
  duplicate: 'Marked as duplicate from task settings.',
  wont_do: 'Marked as not needed from task settings.',
};

type TaskSettingsIntent = TaskLifecycleAction;
type TaskSettingsBusyAction = 'save' | 'cancel' | 'duplicate' | 'reassign' | null;

type TaskSettingsDialogProps = {
  summary: P1ChatConversationSummary | null;
  issueKey?: string;
  intent: TaskSettingsIntent | null;
  busyAction: TaskSettingsBusyAction;
  reassignScope: TaskReassignScope | null;
  onReassignBusyChange: (busy: boolean) => void;
  onReassigned: () => void;
  onClose: () => void;
  onSave: (draft: TaskSettingsDraft) => Promise<void>;
  onCancelTask: (resolution: TaskCancellationResolution) => Promise<void>;
};

const TaskSettingsDialog = React.memo(function TaskSettingsDialog({
  summary,
  issueKey,
  intent,
  busyAction,
  reassignScope,
  onReassignBusyChange,
  onReassigned,
  onClose,
  onSave,
  onCancelTask,
}: TaskSettingsDialogProps) {
  const [draft, setDraft] = React.useState<TaskSettingsDraft | null>(null);
  const [section, setSection] = React.useState<'settings' | 'subtasks'>('settings');
  React.useEffect(() => {
    setDraft(summary ? buildInitialTaskSettingsDraft(summary) : null);
    setSection('settings');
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
  const cancelOnly = intent === 'cancel_task';
  const completeOnly = intent === 'complete_task';
  const reassignOnly = intent === 'reassign_task';
  const taskId = getSummaryTaskId(summary);
  const settingsLabel = 'Task settings';
  const isSystemTask = taskRecord.isSystemTask === true;
  const cancellationControls = !isSystemTask ? (
    <section className="rounded-lg border border-red-200 bg-red-50/70 p-4">
      <NewTaskFieldLabel>Resolve task</NewTaskFieldLabel>
      <p className="text-sm leading-5 text-neutral-600">
        Keep audit history while ending this task with an explicit resolution.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {taskCancellationOptions.map(({ resolution, label }) => (
          <button
            key={resolution}
            type="button"
            onClick={() => void onCancelTask(resolution)}
            disabled={isBusy}
            className="inline-flex h-9 items-center justify-center rounded-lg border border-red-300 bg-white px-3 text-sm font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-50"
          >
            {label}
          </button>
        ))}
      </div>
      {busyAction === 'cancel' && (
        <p role="status" className="mt-3 flex items-center gap-2 text-sm font-medium text-neutral-700">
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          Cancelling task…
        </p>
      )}
    </section>
  ) : null;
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
      blockedByTaskIdsText: draft.blockedByTaskIdsText.trim(),
    });
  };
  return createPortal(
    <Dialog isOpen onClose={() => { if (!isBusy) onClose(); }} title={cancelOnly ? 'Cancel task' : completeOnly ? 'Complete task' : reassignOnly ? 'Reassign task' : settingsLabel} description={cancelOnly ? `Choose a resolution for ${taskLabel}.` : completeOnly ? `Confirm completion of ${draft.name}.` : reassignOnly ? `Choose an employee for ${draft.name}.` : `Configure ${taskLabel}. Changes are saved to the task definition and its audit history.`}
      showHeaderIcon={false} maxWidth="4xl" zIndex={100010}
      contentScrollable={false} contentClassName="flex min-h-0 flex-1 flex-col p-0">
      {cancelOnly ? (
        <div className="min-h-0 overflow-y-auto p-4 sm:p-6">{cancellationControls}</div>
      ) : completeOnly ? (
        <div className="flex justify-end gap-2 p-4 sm:p-6">
          <button type="button" disabled={isBusy} onClick={onClose} className="rounded-lg border border-neutral-300 px-3 py-2 text-sm font-semibold disabled:opacity-50">
            Back
          </button>
          <button type="button" disabled={isBusy} onClick={() => void onSave({ ...draft, status: 'completed' })} className="rounded-lg bg-neutral-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {busyAction === 'save' ? <span role="status" className="inline-flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              Completing task…
            </span> : 'Complete task'}
          </button>
        </div>
      ) : reassignOnly ? (
        <div className="min-h-0 overflow-y-auto p-4 sm:p-6">
          {reassignScope && taskId ? (
            <TaskReassignForm key={JSON.stringify([taskId, reassignScope.deviceId, reassignScope.sessionId])}
              scope={reassignScope} taskId={taskId} ticket={taskLabel}
              reason="Reassigned from the Tasks board. Take over this task and continue its remaining to-dos."
              onBusyChange={onReassignBusyChange} onCompleted={onReassigned} />
          ) : (
            <p role="status" className="text-sm text-neutral-600">Reassignment requires access to this task’s linked chat.</p>
          )}
        </div>
      ) : <>
        <nav aria-label="Task settings sections" className="flex gap-2 border-b border-neutral-100 px-4 py-2 sm:px-6">
          {(['settings', 'subtasks'] as const).map(tab => (
            <button
              key={tab}
              type="button"
              aria-pressed={section === tab}
              disabled={isBusy}
              onClick={() => setSection(tab)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${section === tab ? 'bg-neutral-950 text-white' : 'text-neutral-600 hover:bg-neutral-100'}`}
            >
              {tab === 'settings' ? 'Settings' : 'Subtasks'}
            </button>
          ))}
        </nav>
        {section === 'subtasks' ? (
          <div className="min-h-0 flex-1 overflow-y-auto bg-neutral-50 px-3 py-4 sm:px-6 sm:py-5">
            <SessionSubtasksTab
              taskId={getSummaryTaskId(summary) ?? summary.id}
              sessionId={getSummaryChatSessionId(summary) ?? undefined}
              employeeId={readTrimmedString(taskRecord.__remoteEmployeeId) ?? summary.employeeId}
              deviceId={readTrimmedString(getSummaryContext(summary)?.deviceId)}
              onClose={onClose}
            />
          </div>
        ) : (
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
                  disabled={isBusy || draft.status === 'cancelled'}
                >
                  {draft.status === 'cancelled' ? <option value="cancelled">Cancelled</option> : null}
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
              {draft.status === 'cancelled'
              && typeof taskRecord.resolutionNote === 'string'
              && taskRecord.resolutionNote.trim() ? (
                <p className="text-xs opacity-70" data-testid="task-cancel-reason">
                  Reason: {taskRecord.resolutionNote.trim()}
                </p>
              ) : null}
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
            <TaskResults key={summary.id} artifacts={readTaskResults(taskRecord.completionArtifacts)} />
            {!isSystemTask && (draft.status === 'completed' || draft.completionArtifacts.length > 0) && (
              <TaskResultsEditor artifacts={draft.completionArtifacts} disabled={isBusy}
                onChange={completionArtifacts => setDraft(current => current ? { ...current, completionArtifacts } : current)} />
            )}
            {cancellationControls}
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
        )}
      </>}
    </Dialog>,
    document.body
  );
});

export const TasksPage = React.memo(function TasksPage({ active = true, showWorkspaceHeader = true }: { active?: boolean; showWorkspaceHeader?: boolean }) {
  const tasksView = useTasksSurfaceStore(state => state.view);
  const setTasksView = useTasksSurfaceStore(state => state.setView);
  const focusedTaskId = useTasksSurfaceStore(state => state.focusedTaskId);
  const setFocusedTaskId = useTasksSurfaceStore(state => state.setFocusedTaskId);
  const hydrateTasksViewFromLocation = useTasksSurfaceStore(state => state.hydrateFromLocation);
  const currentView = usePageStore(state => state.currentView);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const pendingTaskNavigation = usePageStore(state => state.pendingTaskNavigation);
  const consumeTaskNavigation = usePageStore(state => state.consumeTaskNavigation);
  const remoteHeaderDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const pushRemoteRoute = useRemoteRouteStore(state => state.pushRoute);
  const taskSummaries = useSessionHistoryStore(state => state.summaries);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const scopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const context = useRemoteScopeStore(state => state.activeContext);
  const isRemoteScopedPage = !isPrivateNativeRuntimeView() && Boolean(scopeDeviceId);
  const installed = useInstalledRuntimeEmployee(!isRemoteScopedPage);
  const hostEmployeeId = customerHostConfiguredEmployeeId();
  const routeTaskDeviceId = isRemoteScopedPage
    ? scopeDeviceId
    : mobileNativeRuntimeDeviceId() || (hostEmployeeId ? `agent:${hostEmployeeId}` : null);
  const routeContext = context?.deviceId === routeTaskDeviceId ? context : null;
  const routeTaskEmployeeId = isRemoteScopedPage
    ? routeContext?.resolvedEmployeeId || remoteHeaderDevices.find(device => device.deviceId === routeTaskDeviceId)?.employeeId || ''
    : mobileNativeRuntimeEmployeeId() || hostEmployeeId || installed?.id || '';
  const employeeScopeId = routeTaskEmployeeId || routeTaskDeviceId || 'local';
  const employeeDirectory = useTaskEmployeeDirectory(
    {
      deviceId: routeTaskDeviceId || '',
      employeeId: routeTaskEmployeeId || '',
    },
    isRemoteScopedPage
  );
  const taskDeviceId = employeeDirectory.collectionScope.deviceId || routeTaskDeviceId;
  const taskEmployeeId = employeeDirectory.collectionScope.employeeId || routeTaskEmployeeId;
  const employeeSelectionKey = JSON.stringify([taskDeviceId, employeeScopeId, taskEmployeeId]);
  // The selected employee's chats live on its own computer. Reading every computer
  // with this employee id only drew 404s elsewhere, and on the phone those reads held
  // the shared native queue until other employees' task lists timed out.
  const taskEmployeeChatScope = taskDeviceId ? { employeeScope: { deviceId: taskDeviceId } } : {};
  const employeeSelection = useTasksSurfaceStore(state => state.employeeSelection);
  const setEmployeeSelection = useTasksSurfaceStore(state => state.setEmployeeSelection);
  const userPickedEmployeeRef = React.useRef(false);
  const employeeVisitKeyRef = React.useRef(taskEmployeeVisitKey(currentView, routeTaskDeviceId));
  const employeeVisit = consumeTaskEmployeeVisitReset({
    visitKey: taskEmployeeVisitKey(currentView, routeTaskDeviceId),
    previousVisitKey: employeeVisitKeyRef.current,
    userPicked: userPickedEmployeeRef.current,
  });
  employeeVisitKeyRef.current = employeeVisit.visitKey;
  userPickedEmployeeRef.current = employeeVisit.userPicked;
  const selectedEmployeeId = resolveTaskEmployeeSelectionId({
    storedSelection: employeeSelection,
    scopeKey: employeeSelectionKey,
    routeDeviceId: routeTaskDeviceId,
    owner: employeeDirectory.owner,
    employees: employeeDirectory.employees,
    sourceEmployee: employeeDirectory.sourceEmployee,
    userPicked: userPickedEmployeeRef.current,
  });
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
    if (!employeeDirectory.owner) return false;
    const employee = employeeDirectory.employees.find(candidate => candidate.deviceId === deviceId);
    if (employee) {
      userPickedEmployeeRef.current = true;
      setEmployeeSelection({
        scopeKey: employeeSelectionKey,
        employeeId:
          employee.employeeId === employeeDirectory.owner.employeeId ? null : employee.employeeId,
      });
    }
    return true;
  };
  const employeeChatLoadRequestIdRef = React.useRef(0);
  const [employeeChatLoadRequestId, setEmployeeChatLoadRequestId] = React.useState(0);
  const [employeeChatLoadAttempt, setEmployeeChatLoadAttempt] = React.useState(0);
  const [employeeChatLoadTimedOut, setEmployeeChatLoadTimedOut] = React.useState(false);
  React.useEffect(() => {
    const requestId = employeeChatLoadRequestIdRef.current + 1;
    employeeChatLoadRequestIdRef.current = requestId;
    setEmployeeChatLoadRequestId(requestId);
    setEmployeeChatLoadTimedOut(false);
    if (!isRemoteScopedPage || employeeDirectory.ready || employeeDirectory.error) {
      return;
    }
    const timeout = window.setTimeout(() => {
      if (employeeChatLoadRequestIdRef.current === requestId) {
        setEmployeeChatLoadTimedOut(true);
      }
    }, EMPLOYEE_CHAT_LOADING_TIMEOUT_MS);
    return () => window.clearTimeout(timeout);
  }, [
    isRemoteScopedPage,
    employeeSelectionKey,
    selectedEmployeeId,
    employeeDirectory.ready,
    employeeDirectory.error,
    employeeChatLoadAttempt,
  ]);
  const employeeChatLoadStatus = resolveEmployeeChatLoadStatus({
    enabled: isRemoteScopedPage,
    ready: employeeDirectory.ready,
    error: Boolean(employeeDirectory.error),
    timedOut: employeeChatLoadTimedOut,
    requestId: employeeChatLoadRequestId,
    latestRequestId: employeeChatLoadRequestIdRef.current,
  });
  const retryEmployeeChatLoad = () => {
    setEmployeeChatLoadAttempt(attempt => attempt + 1);
    void employeeDirectory.refetch();
  };
  const { user } = useAuth();
  const [taskSearch, setTaskSearch] = React.useState('');
  const taskQuerySearch = React.useDeferredValue(taskSearch);
  const remoteAccountEmail = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const [taskTag, setTaskTag] = React.useState('');
  const selectedTaskTag = React.useDeferredValue(taskTag.trim());
  const [selectedTaskEmployeeId, setSelectedTaskEmployeeId] = React.useState('');
  const [taskModel, setTaskModel] = React.useState('');
  const taskQueryModel = React.useDeferredValue(taskModel.trim());
  const currentUserEmail = (user?.email || remoteAccountEmail || '')
    .trim()
    .toLowerCase();
  const filterScopeKey = taskFilterScopeKey(currentUserEmail, taskDeviceId);
  const taskFilter = useTasksSurfaceStore(
    state =>
      (filterScopeKey ? state.filtersByScope[filterScopeKey] : undefined) ?? DEFAULT_TASK_FILTER
  );
  const setTaskFilter = useTasksSurfaceStore(state => state.setTaskFilter);
  const selectedTeamId = taskFilter.teamId ?? 'all';
  const setSelectedTeamId = (teamId: string) => setTaskFilter(filterScopeKey, { teamId });
  const creatorScope = taskFilter.creatorScope ?? 'all';
  const setCreatorScope = (creatorScope: 'mine' | 'all') =>
    setTaskFilter(filterScopeKey, { creatorScope });
  const [calendarWeekOffset, setCalendarWeekOffset] = React.useState(0);
  const [calendarClock, setCalendarClock] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = window.setInterval(() => setCalendarClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const [taskFiltersOpen, setTaskFiltersOpen] = React.useState(false);
  const [boardSort, setBoardSort] = React.useState<TaskColumnSortMode>('updated-desc');
  const taskColumns = React.useMemo(
    () => taskFilter.columns && [...new Set(taskFilter.columns.map(getTaskBoardColumnId))],
    [taskFilter.columns]
  );
  const setTaskColumns = (columns: TaskStatusBucket[] | undefined) =>
    setTaskFilter(filterScopeKey, { columns });
  const taskRange = taskFilter.range ?? defaultTaskRange(calendarClock);
  const setTaskRange = (range: { from: string; to: string } | undefined) =>
    setTaskFilter(filterScopeKey, { range });
  const { startMs: taskRangeStartMs, endMs: taskRangeEndMs } = taskRangeBoundsMs(taskRange);
  const [chatsOpen, setChatsOpen] = React.useState(false);
  const [askOncallBusy, setAskOncallBusy] = React.useState(false);
  const [mobileTaskSearchOpen, setMobileTaskSearchOpen] = React.useState(false);
  const currentWeekStart = calendarWeekStart(new Date(calendarClock));
  const [notificationRecipientOptions, setNotificationRecipientOptions] = React.useState<
    TaskNotificationRecipientOption[]
  >([]);
  const [notificationRecipientsLoading, setNotificationRecipientsLoading] = React.useState(false);
  const [newTaskDialogOpen, setNewTaskDialogOpen] = React.useState(false);
  const [taskSettingsSummary, setTaskSettingsSummary] =
    React.useState<P1ChatConversationSummary | null>(null);
  const [taskSettingsBusyAction, setTaskSettingsBusyAction] = React.useState<TaskSettingsBusyAction>(null);
  const [newTaskDefaultColumnId] = React.useState<TaskStatusBucket>('draft');
  const [creatingTask, setCreatingTask] = React.useState(false);
  const [runningTaskId, setRunningTaskId] = React.useState<string | null>(null);
  const taskMutationScope = isRemoteScopedPage
    ? {
        deviceId: taskDeviceId || '',
        employeeId: taskEmployeeId,
      }
    : undefined;
  const createTaskMutation = useCreateTask(
    taskMutationScope, employeeDirectory.mutationsReady, employeeDirectory.mutationsError);
  const updateTaskMutation = useUpdateTask(
    taskMutationScope, employeeDirectory.mutationsReady, employeeDirectory.mutationsError);
  const cancelTaskChat = useCancelTaskChat(
    taskMutationScope, employeeDirectory.mutationsReady, employeeDirectory.mutationsError);
  const runTaskMutation = useRunTask(
    taskMutationScope, employeeDirectory.mutationsReady, employeeDirectory.mutationsError);
  const { success: showSuccess, error: showError } = useToast();
  const taskWorkspace = remoteHeaderDevices.find(device => device.deviceId === taskDeviceId);
  const taskEmployeeName = employeeDirectory.sourceEmployee?.name ||
    routeContext?.resolvedAgentName || installed?.name || taskWorkspace?.deviceName;
  const tasksAgentName = employeeDirectory.owner?.name || taskEmployeeName || 'Aglit AI';

  React.useEffect(() => {
    let cancelled = false;
    const companyId = taskWorkspace?.companyId?.trim() || '';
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
          ? response.users.filter(entry => companyUserMatchesScope(entry, {
              organizationId: taskWorkspace?.organizationId,
              teamId: taskWorkspace?.employeeTeam?.id,
            }))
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
    taskWorkspace,
  ]);

  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const updateView = () => {
      hydrateTasksViewFromLocation();
    };
    updateView();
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

  const fallbackHeaderDeviceId = taskDeviceId?.trim();
  const headerSelectorDevices = React.useMemo<RemoteHeaderDeviceOption[]>(() => {
    if (employeeDirectory.owner) {
      return employeeDirectory.employees.map(employee => {
        const device = remoteHeaderDevices.find(
          candidate => candidate.deviceId === employee.deviceId
        );
        return {
          ...device,
          deviceId: employee.deviceId,
          deviceName: employee.name,
        };
      });
    }
    if (remoteHeaderDevices.length > 0) {
      return [...remoteHeaderDevices];
    }
    if (!fallbackHeaderDeviceId) return [];
    return [
      {
        deviceId: fallbackHeaderDeviceId,
        deviceName: taskEmployeeName?.trim() || 'Current computer',
        ...(window.electronAPI?.platform === 'win32' ? {platform: 'win' as const} : window.electronAPI?.platform === 'linux' ? {platform: 'linux' as const} : window.electronAPI?.platform === 'darwin' ? {platform: 'mac' as const} : {}),
      },
    ];
  }, [
    employeeDirectory.owner,
    employeeDirectory.employees,
    fallbackHeaderDeviceId,
    remoteHeaderDevices,
    taskEmployeeName,
  ]);
  const headerSelectorSelectedDeviceId = resolveTaskHeaderSelectedDeviceId({
    selectedEmployeeDeviceId: selectedTaskEmployee?.deviceId,
    routeDeviceId: routeTaskDeviceId,
    ownerDeviceId: employeeDirectory.owner?.deviceId,
    collectionDeviceId: taskDeviceId,
    firstDeviceId: headerSelectorDevices[0]?.deviceId,
  });
  const taskIssuePrefix = 'TASK';
  const remoteScopedAgentReady = !isRemoteScopedPage || Boolean(taskDeviceId && taskEmployeeId);
  // Tasks come from every computer this account can open, not only the employee picked on
  // the new-chat page or the teammates its directory reports. Each scope loads on its own
  // per-device e2e connection, so one computer failing never blocks the others.
  const taskEmployeeScopes = React.useMemo(() => {
    if (!isRemoteScopedPage) return undefined;
    const scopes = [
      {
        deviceId: employeeDirectory.sourceScope.deviceId,
        employeeId: employeeDirectory.sourceScope.employeeId,
        agentName: employeeDirectory.sourceEmployee?.name || taskEmployeeName,
      },
      ...employeeDirectory.employees.map(employee => ({
        deviceId: employee.deviceId,
        employeeId: employee.employeeId,
        agentName: employee.name,
      })),
      ...remoteHeaderDevices.flatMap(device =>
        device.enabled !== false && device.deviceId && device.employeeId
          ? [{ deviceId: device.deviceId, employeeId: device.employeeId, agentName: device.deviceName }]
          : []),
    ];
    // A computer's employee appears once, named by its first (directory) entry.
    const unique = new Map<string, (typeof scopes)[number]>();
    for (const scope of scopes) {
      const key = `${scope.deviceId}:${scope.employeeId}`;
      if (scope.deviceId && scope.employeeId && !unique.has(key)) unique.set(key, scope);
    }
    return [...unique.values()];
  }, [
    employeeDirectory.employees,
    employeeDirectory.sourceScope.deviceId,
    employeeDirectory.sourceScope.employeeId,
    employeeDirectory.sourceEmployee?.name,
    remoteHeaderDevices,
    taskEmployeeName,
    isRemoteScopedPage,
  ]);
  const shouldLoadTasks = active && (!isRemoteScopedPage || Boolean(taskEmployeeScopes?.length));
  const connectionWarnings = useEmployeeConnectionWarnings(headerSelectorDevices);
  const selectedComputerUnavailable = Boolean(taskDeviceId && connectionWarnings.has(taskDeviceId));
  const teamByTaskDevice = React.useMemo(() => {
    const teams = new Map<string, string>();
    for (const device of remoteHeaderDevices) {
      if (!teams.has(device.deviceId)) {
        teams.set(device.deviceId, device.employeeTeam?.id || 'personal');
      }
    }
    return teams;
  }, [remoteHeaderDevices]);
  const taskDeviceFilter = React.useMemo(() =>
    selectedTeamId === 'all' ? undefined : [...teamByTaskDevice]
      .filter(([, teamId]) => teamId === selectedTeamId)
      .map(([deviceId]) => deviceId),
  [selectedTeamId, teamByTaskDevice]);
  const tasksQuery = useTasks({
    enabled: shouldLoadTasks,
    live: true,
    paginate: true,
    employeeId: isRemoteScopedPage ? taskEmployeeId : null,
    deviceId: taskDeviceId,
    scopes: taskEmployeeScopes,
    scopeDeviceIds: taskDeviceFilter,
    category: selectedTaskTag || undefined,
    model: taskQueryModel || undefined,
    assignee: selectedTaskEmployeeId || undefined,
    sort: tasksView === 'board' ? boardSort : undefined,
    search: taskQuerySearch,
    kind: 'task',
    dateField: 'activity',
    // Board and list show exactly the chosen range, so the device's indexed SQL list
    // filters it (drafts stay in Backlog) and every column fills from one bounded query.
    // The calendar pages back through older weeks itself.
    ...(tasksView === 'timeline' ? {} : {
      rangeStart: new Date(taskRangeStartMs).toISOString(),
      rangeEnd: new Date(taskRangeEndMs).toISOString(),
    }),
  });
  const parentTasksQuery = useTasks({
    enabled: active && remoteScopedAgentReady && employeeDirectory.tasksReady && newTaskDialogOpen,
    employeeId: taskEmployeeId,
    deviceId: taskDeviceId,
    kind: 'task',
  });
  const assigneeNames = React.useMemo(
    () =>
      new Map(
        employeeDirectory.employees.map(employee => [
          `${employee.deviceId}:${employee.employeeId}`,
          employee.name,
        ])
      ),
    [employeeDirectory.employees]
  );
  const taskStreamingRefreshKey = useSessionStreamingStore(state => {
    const activeEntries = Object.entries(state.activeSessions)
      .filter(([, entry]) => !taskEmployeeId || entry.employeeId === taskEmployeeId)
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
    const deviceKey = taskDeviceId?.trim() || 'local-device';
    const agentKey = taskEmployeeId?.trim() || 'root-agent';
    return `${deviceKey}:${agentKey}`;
  }, [employeeScopeId, taskEmployeeId, taskDeviceId]);
  useActiveSessionsStream(
    shouldLoadTasks && sessionHistoryMatchesCollection && Boolean(taskEmployeeId)
  );
  React.useEffect(() => {
    if (!shouldLoadTasks || !taskEmployeeId || !sessionHistoryMatchesCollection) {
      return;
    }
    const requestKey = taskLoadingScopeKey;
    if (taskSessionHistoryLoadKeyRef.current === requestKey) {
      return;
    }
    const timeout = window.setTimeout(() => {
      taskSessionHistoryLoadKeyRef.current = requestKey;
      void loadRecentConversations(TASK_SESSION_HISTORY_LIMIT, taskEmployeeId, 0, {
        force: taskSummaries.length === 0,
        ...taskEmployeeChatScope,
      }).catch(error => {
        taskSessionHistoryLoadKeyRef.current = null;
        console.warn('[TasksPage] Failed to load task chat session summaries:', error);
      });
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [
    loadRecentConversations,
    employeeScopeId,
    shouldLoadTasks,
    taskEmployeeId,
    taskLoadingScopeKey,
    sessionHistoryMatchesCollection,
    taskSummaries.length,
  ]);
  const taskDefinitionSummaries = React.useMemo(() => {
    const hasSnapshotTasks = (tasksQuery.data?.length ?? 0) > 0;
    if (!shouldLoadTasks && !hasSnapshotTasks) {
      return [];
    }
    return (tasksQuery.data ?? [])
      .map(task =>
        taskToSummary(task, {
          fallbackEmployeeId: taskEmployeeId,
          fallbackAgentName: tasksAgentName,
        })
      );
  }, [tasksAgentName, shouldLoadTasks, taskEmployeeId, tasksQuery.data]);
  const workspaceSessionSummaries = React.useMemo(
    () => (sessionHistoryMatchesCollection ? taskSummaries : []),
    [sessionHistoryMatchesCollection, taskSummaries]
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
    () =>
      new Map(
        (tasksQuery.data ?? []).map(task => [task.id, task])
      ),
    [tasksQuery.data]
  );
  const parentTaskLabels = React.useMemo(() => {
    const labels = new Map<string, { name: string; color?: string }>();
    for (const task of canonicalTasksById.values()) {
      labels.set(task.id, {
        name: task.name,
        color: task.projectColor,
      });
    }
    return labels;
  }, [canonicalTasksById]);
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
              ...(chatTarget ? { employeeId: chatTarget.employeeId } : {}),
              title: formatTaskConversationTitle(taskLabel, summary.title),
              sessionContext: {
                ...context,
                taskId,
                ticketId: taskLabel,
                chatSessionId: sessionId,
                ...(chatTarget ? { deviceId: chatTarget.deviceId } : {}),
              } as P1ChatConversationSummary['sessionContext'],
            },
            context: { source: 'custom' as const },
          },
        ];
      }),
    [canonicalTasksById, combinedTaskSummaries, issueKeyBySummaryId]
  );
  const taskStreamingRefreshLastKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (
      !shouldLoadTasks ||
      !taskEmployeeId ||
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
      void loadRecentConversations(TASK_SESSION_HISTORY_LIMIT, taskEmployeeId, 0, {
        force: true,
        ...taskEmployeeChatScope,
      }).catch(error => {
        console.warn(
          '[TasksPage] Failed to refresh task session summaries after stream update:',
          error
        );
      });
    }, 1000);
    return () => window.clearTimeout(timeout);
  }, [
    sessionHistoryMatchesCollection,
    loadRecentConversations,
    shouldLoadTasks,
    taskEmployeeId,
    taskStreamingRefreshKey,
  ]);
  const hasTaskRows = visibleTaskSummaries.length > 0;
  // A computer's first answer is often a connection error while its remote session is still
  // being established (401/503 for some seconds). Those scopes are rechecked, so keep the
  // loading state for a short grace period instead of showing every column at 0.
  const [tasksOpenedAt] = React.useState(() => Date.now());
  const [connectGraceOver, setConnectGraceOver] = React.useState(false);
  React.useEffect(() => {
    const left = TASK_CONNECT_GRACE_MS - (Date.now() - tasksOpenedAt);
    if (left <= 0) { setConnectGraceOver(true); return; }
    const timer = window.setTimeout(() => setConnectGraceOver(true), left);
    return () => window.clearTimeout(timer);
  }, [tasksOpenedAt]);
  const tasksConnecting = shouldLoadTasks && !connectGraceOver && !tasksQuery.hasData &&
    tasksQuery.errors.some(({ hasData, error }) =>
      !hasData && (isEmployeeConnectionError(error) || isTransientTaskLoadError(error)));
  const tasksLoading = !hasTaskRows && (
    (shouldLoadTasks && (tasksQuery.isLoading || tasksConnecting)) ||
    (!shouldLoadTasks && employeeChatLoadStatus === 'loading')
  );
  React.useEffect(() => {
    if (!active || !shouldLoadTasks) return;
    if (tasksQuery.hasData) {
      finishTasksPageTiming(tasksQuery.error && !tasksQuery.isFetching ? 'unhealthy' : 'healthy', tasksQuery.dataUpdatedAt);
    } else if (tasksQuery.error && !tasksQuery.isFetching) {
      finishTasksPageTiming('unhealthy');
    }
  }, [active, shouldLoadTasks, tasksQuery.hasData, tasksQuery.dataUpdatedAt, tasksQuery.error, tasksQuery.isFetching]);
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
      const resolvedEmployeeId = chatTarget?.employeeId || summary.employeeId?.trim() || taskEmployeeId;
      const resolvedAgentName =
        employeeDirectory.employees.find(
          employee => employee.employeeId === delegatedExecution?.employeeId
        )?.name ||
        summary.agentName?.trim() ||
        tasksAgentName ||
        'Assistant';
      const resolvedDeviceId =
        chatTarget?.deviceId || readTrimmedString(context?.deviceId) || taskDeviceId;
      // Small and short viewports do not render the dock. Open the same scoped
      // conversation on the page instead of persisting an invisible window.
      if (typeof window !== 'undefined' && !isFloatingChatViewport(window)) {
        navigateToRemoteScopedChatSession(sessionId, {
          mode: 'text',
          employeeId: resolvedEmployeeId,
          deviceId: resolvedDeviceId,
        });
        setCurrentView('new-chat');
        return;
      }
      // Opening an existing task must not start a run.
      if (typeof window !== 'undefined') {
        const nextTitle = resolveMiniChatTitle(summary.title, summary.sessionContext, { taskId });
        openWindowedChat({
          sessionId,
          employeeId: resolvedEmployeeId,
          title: nextTitle.title,
          hasExplicitTitle: nextTitle.hasExplicitTitle,
          participants: [
            {
              id: resolvedEmployeeId,
              name: resolvedAgentName,
            },
          ],
          taskId,
          deviceId: resolvedDeviceId,
          returnView: 'tasks',
        });
        return;
      }
    },
    [
      canonicalTasksById,
      employeeDirectory.employees,
      employeeDirectory.ready,
      employeeDirectory.owner,
      employeeScopeId,
      sessionSummaryByTaskId,
      setCurrentView,
      taskEmployeeId,
      taskDeviceId,
      tasksAgentName,
    ]
  );
  const handleOpenParentTask = React.useCallback(
    (parentId: string) => {
      const parent = canonicalTasksById.get(parentId);
      if (!parent) return;
      handleTaskClick(
        taskToSummary(parent, {
          fallbackEmployeeId: taskEmployeeId,
          fallbackAgentName: tasksAgentName,
        })
      );
    },
    [canonicalTasksById, handleTaskClick, employeeScopeId, taskEmployeeId, tasksAgentName]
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
    if (deviceId) {
      return buildRemoteAccessViewPath(deviceId, {
        page: 'new-chat',
        sessionId: null,
      });
    }
    return '/';
  }, [employeeScopeId, taskDeviceId]);
  const handleOpenNewChatPage = React.useCallback(
    () => {
      pushRemoteRoute({
        ...buildRemoteChatReturnRoute({
          employeeId: taskEmployeeId,
          deviceId: taskDeviceId,
        }),
        mode: 'text',
      });
      setCurrentView('new-chat');
    },
    [pushRemoteRoute, setCurrentView, taskEmployeeId, taskDeviceId]
  );
  const handleNewChat = useNewChatAction(taskEmployeeId, taskDeviceId, handleOpenNewChatPage);
  // Reopen the selected computer’s permanent Oncall chat alongside Tasks.
  const handleAskOncall = React.useCallback(async () => {
    if (askOncallBusy || !taskEmployeeId) return;
    setChatsOpen(false);
    setAskOncallBusy(true);
    // Prepare the fullscreen chat while the selected computer creates the session.
    void import('./RemoteChatPage').catch(() => {});
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        runtimeAPI.initSession({
          employeeId: taskEmployeeId,
          deviceId: taskDeviceId ?? undefined,
          deviceOncall: true,
          userInitiated: true,
          autoApproveTools: false,
          focus: false,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('The computer didn’t create the Oncall chat within 45 seconds. Try again.')), 45_000);
        }),
      ]).finally(() => clearTimeout(timer));
      const sessionId = result.sessionId?.trim();
      if (!result.success || !sessionId) throw new Error(result.error || 'Could not open an Oncall chat.');
      prepareDeviceOncall(sessionId, taskEmployeeId, taskDeviceId, result.created, showError);
      useChatCompanionPageStore.getState().setPage(sessionId, 'tasks');
      navigateToRemoteScopedChatSession(sessionId, {
        fullScreen: true,
        mode: 'text',
        employeeId: taskEmployeeId,
        deviceId: taskDeviceId,
      });
      setCurrentView('new-chat');
    } catch (error) {
      showError(error instanceof Error ? error.message : 'Could not open an Oncall chat.');
    } finally {
      setAskOncallBusy(false);
    }
  }, [askOncallBusy, setCurrentView, showError, taskDeviceId, taskEmployeeId]);

  const handleTasksChanged = React.useCallback(async () => {
    await Promise.all([
      tasksQuery.refetch(),
      taskEmployeeId && sessionHistoryMatchesCollection
        ? loadRecentConversations(TASK_SESSION_HISTORY_LIMIT, taskEmployeeId, 0, {
            force: true,
            ...taskEmployeeChatScope,
          })
        : Promise.resolve({ success: true }),
    ]);
  }, [sessionHistoryMatchesCollection, loadRecentConversations, taskEmployeeId, tasksQuery]);
  const [taskSettingsIntent, setTaskSettingsIntent] = React.useState<TaskSettingsIntent | null>(null);
  const reassignScope = React.useMemo(() => {
    if (taskSettingsIntent !== 'reassign_task' || !taskSettingsSummary || !taskDeviceId || !employeeDirectory.mutationsReady) return null;
    const sessionId = getSummaryChatSessionId(taskSettingsSummary);
    const employeeId = readTrimmedString(getTaskSettingsRecord(taskSettingsSummary).__remoteEmployeeId) ?? taskSettingsSummary.employeeId;
    const summaryDeviceId = readTrimmedString(getSummaryContext(taskSettingsSummary)?.deviceId);
    if (!sessionId || !employeeId || (summaryDeviceId && summaryDeviceId !== taskDeviceId)) return null;
    return { deviceId: taskDeviceId, employeeId, sessionId };
  }, [employeeDirectory.mutationsReady, taskDeviceId, taskSettingsIntent, taskSettingsSummary]);
  const handledTaskActionRoute = React.useRef<string | null>(null);
  const handleOpenTaskSettings = React.useCallback((summary: P1ChatConversationSummary, intent: typeof taskSettingsIntent = null) => {
    setTaskSettingsSummary(summary);
    setTaskSettingsIntent(intent);
    setTaskSettingsBusyAction(null);
  }, []);
  React.useEffect(() => {
    if (!active || !routeTaskDeviceId || routeTaskDeviceId !== taskDeviceId || typeof window === 'undefined') return;
    const openTaskAction = () => {
      const { href, search } = window.location;
      const params = new URLSearchParams(search);
      const intent = params.get('taskAction');
      if (params.get('client') !== 'mobile' || params.get('deviceId') !== routeTaskDeviceId ||
          !isTaskLifecycleAction(intent)) {
        handledTaskActionRoute.current = null;
        return;
      }
      if (handledTaskActionRoute.current === href || taskSettingsBusyAction) return;
      const taskId = params.get('taskId');
      if (!taskId) return;
      const summary = visibleTaskSummaries.find(candidate => getSummaryTaskId(candidate) === taskId);
      if (!summary) return;
      handledTaskActionRoute.current = href;
      const status = getTaskStatusBucket(summary);
      if (status === 'cancelled' || status === 'completed' || getTaskSettingsRecord(summary).isSystemTask === true) return;
      handleOpenTaskSettings(summary, intent);
    };
    openTaskAction();
    window.addEventListener('popstate', openTaskAction);
    window.addEventListener('aglit:remote-route-change', openTaskAction);
    return () => {
      window.removeEventListener('popstate', openTaskAction);
      window.removeEventListener('aglit:remote-route-change', openTaskAction);
    };
  }, [active, handleOpenTaskSettings, routeTaskDeviceId, taskDeviceId, taskSettingsBusyAction, visibleTaskSummaries]);
  const handleSaveTaskSettings = React.useCallback(
    async (draft: TaskSettingsDraft) => {
      if (!taskSettingsSummary || taskSettingsBusyAction) {
        return;
      }
      const taskId = getSummaryTaskId(taskSettingsSummary) ?? taskSettingsSummary.id;
      const context = getSummaryContext(taskSettingsSummary);
      const taskRecord = getTaskSettingsRecord(taskSettingsSummary);
      const deviceId = readTrimmedString(context?.deviceId);
      const employeeId = readTrimmedString(taskRecord.__remoteEmployeeId) ?? taskSettingsSummary.employeeId;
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
        const completionArtifacts = parseTaskCompletionArtifacts(draft.completionArtifacts);
        const status = draft.status === 'cancelled' ? 'completed' : draft.status;
        const completing = taskSettingsIntent === 'complete_task' ||
          draft.status === 'completed' && getTaskStatusBucket(taskSettingsSummary) !== 'completed';
        const original = buildInitialTaskSettingsDraft(taskSettingsSummary);
        const completionOnly = completing && (taskSettingsIntent === 'complete_task' ||
          JSON.stringify({ ...draft, status: original.status }) === JSON.stringify(original));
        const statusUpdate = draft.status === 'completed' && (completionOnly || getTaskStatusBucket(taskSettingsSummary) === 'ready_for_review')
          ? taskReviewCompletion
          : { status };
        const updatedTask = await updateTaskMutation.mutateAsync({
          taskId,
          updates:
            taskRecord.isSystemTask === true || completionOnly
              ? statusUpdate
              : {
                  name: draft.name,
                  description: draft.description,
                  ...statusUpdate,
                  completionArtifacts,
                  categories,
                  blockedByTaskIds,
                  ...(typeof taskRecord.complexity === 'string'
                    ? { complexity: draft.complexity }
                    : {}),
                  ...(draft.priority ? { priority: draft.priority } : {}),
                },
          ...(deviceId ? { deviceId } : {}),
          ...(employeeId ? { employeeId } : {}),
        });
        if (completing && updatedTask.status !== 'completed') {
          throw new Error('Task completion was not confirmed.');
        }
        if (!completing) await handleTasksChanged();
        setTaskSettingsSummary(null);
        showSuccess(completing ? 'Task completed.' : 'Task settings saved.');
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
      taskSettingsIntent,
      taskSettingsSummary,
      updateTaskMutation,
    ]
  );
  const resolveTaskFromSettings = React.useCallback(
    async (resolution: TaskCancellationResolution) => {
      if (!taskSettingsSummary || taskSettingsBusyAction) {
        return;
      }
      const taskId = getSummaryTaskId(taskSettingsSummary) ?? taskSettingsSummary.id;
      const context = getSummaryContext(taskSettingsSummary);
      const taskRecord = getTaskSettingsRecord(taskSettingsSummary);
      const deviceId = readTrimmedString(context?.deviceId);
      const employeeId = readTrimmedString(taskRecord.__remoteEmployeeId) ?? taskSettingsSummary.employeeId;
      setTaskSettingsBusyAction('cancel');
      try {
        if (taskSettingsIntent === 'cancel_task') {
          const sessionId = getSummaryChatSessionId(taskSettingsSummary);
          const canonicalTaskId = getSummaryTaskId(taskSettingsSummary);
          const ownerDeviceId = deviceId || taskDeviceId;
          if (!canonicalTaskId || !employeeId || !ownerDeviceId) {
            throw new Error('The task and its owning computer could not be confirmed.');
          }
          await cancelTaskChat.mutateAsync({ taskId: canonicalTaskId, deviceId: ownerDeviceId, employeeId, sessionId, resolution, authenticate: true });
        } else {
          await updateTaskMutation.mutateAsync({
            taskId,
            updates: {
              status: 'completed',
              resolution,
              resolutionNote: taskCancellationNotes[resolution],
            },
            ...(deviceId ? { deviceId } : {}),
            ...(employeeId ? { employeeId } : {}),
          });
        }
        // The mutation applies the receipt and starts reconciliation. Keep slow
        // task lists and recent-chat reads off the confirmation dialog's path.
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
      cancelTaskChat,
      showError,
      showSuccess,
      taskDeviceId,
      taskSettingsBusyAction,
      taskSettingsIntent,
      taskSettingsSummary,
      updateTaskMutation,
    ]
  );
  const handleMoveTask = React.useCallback(
    async (summary: P1ChatConversationSummary, source: TaskStatusBucket, destination: TaskStatusBucket) => {
      const taskId = getSummaryTaskId(summary);
      if (!taskId || source === destination) return;
      const taskRecord = getTaskSettingsRecord(summary);
      const deviceId = readTrimmedString(getSummaryContext(summary)?.deviceId);
      const employeeId = readTrimmedString(taskRecord.__remoteEmployeeId) ?? summary.employeeId;
      await updateTaskMutation.mutateAsync({
        taskId,
        updates: destination === 'cancelled'
          ? { status: 'completed', resolution: 'cancelled', resolutionNote: 'Cancelled from the Tasks board.' }
          : destination === 'completed' && getTaskStatusBucket(summary) === 'ready_for_review'
            ? taskReviewCompletion
            : destination === 'completed' && source === 'cancelled'
              ? { status: 'completed', resolution: 'completed', resolutionNote: 'Completed from the Tasks board.' }
              : { status: destination },
        sessionId: getSummaryChatSessionId(summary),
        ...(deviceId ? { deviceId } : {}),
        ...(employeeId ? { employeeId } : {}),
      });
      await handleTasksChanged();
    },
    [handleTasksChanged, updateTaskMutation]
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
          ...(!isMobileNativeRuntimeView() ? { executionContext: {
            suppressDesktopFocus: true,
          } } : {}),
        });
        const sessionId = runResult.sessionId?.trim();
        if (sessionId) {
          const employeeId = runResult.employeeId || summary.employeeId?.trim();
          const deviceId = employeeDirectory.employees.find(employee => employee.employeeId === employeeId)?.deviceId
            || readTrimmedString(getSummaryContext(summary)?.deviceId)
            || taskDeviceId;
          navigateToRemoteScopedChatSession(sessionId, {
            mode: 'text',
            employeeId,
            deviceId,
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
      employeeDirectory.employees,
      taskDeviceId,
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
        const categories = parseNewTaskListText(draft.categoriesText);
        const blockedByTaskIds = parseNewTaskListText(draft.blockedByTaskIdsText);
        const parentTaskId = draft.parentTaskId.trim();
        const task = await createTaskMutation.mutateAsync({
          name: draft.name,
          ...(draft.description ? { description: draft.description } : {}),
          ...(categories.length > 0 ? { categories } : {}),
          status: 'draft',
          trigger: buildNewTaskTrigger(draft),
          sequence: buildNewTaskSequence(draft, taskEmployeeId),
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
      employeeScopeId,
      setFocusedTaskId,
      showError,
      showSuccess,
      taskEmployeeId,
    ]
  );
  const getSummaryModels = React.useCallback((summary: P1ChatConversationSummary): string[] => {
    const usage = getTaskSettingsRecord(summary).usage as { models?: unknown } | undefined;
    return Array.isArray(usage?.models) ? usage.models.filter(model => typeof model === 'string') : [];
  }, []);
  const availableTaskModels = React.useMemo(() => [...new Set(visibleTaskSummaries.flatMap(getSummaryModels))]
    .sort((left, right) => left.localeCompare(right)), [getSummaryModels, visibleTaskSummaries]);
  const availableTaskEmployees = React.useMemo(() => {
    const names = new Map<string, string>();
    if (taskEmployeeId && taskEmployeeName) names.set(taskEmployeeId, taskEmployeeName);
    for (const scope of taskEmployeeScopes ?? []) {
      if (scope.employeeId && scope.agentName) names.set(scope.employeeId, scope.agentName);
    }
    for (const summary of visibleTaskSummaries) {
      if (summary.employeeId && !names.has(summary.employeeId)) {
        names.set(summary.employeeId, getTaskAssigneeName(summary, assigneeNames) ?? summary.employeeId);
      }
    }
    return [...names].map(([id, name]) => ({ id, name })).sort((left, right) => left.name.localeCompare(right.name));
  }, [assigneeNames, taskEmployeeId, taskEmployeeName, taskEmployeeScopes, visibleTaskSummaries]);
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
  const availableTaskTeams = React.useMemo(
    () => [...new Map(remoteHeaderDevices.flatMap(device =>
      device.employeeTeam ? [[device.employeeTeam.id, device.employeeTeam] as const] : []
    )).values()].sort((left, right) => left.name.localeCompare(right.name)),
    [remoteHeaderDevices]
  );
  const taskTeamId = React.useCallback((summary: P1ChatConversationSummary) => {
    const deviceId = readTrimmedString(getSummaryContext(summary)?.deviceId) || taskDeviceId;
    return deviceId ? teamByTaskDevice.get(deviceId) ?? null : null;
  }, [teamByTaskDevice, taskDeviceId]);
  const filteredTaskSummaries = React.useMemo(() => {
    return visibleTaskSummaries.filter(
      summary =>
        (selectedTeamId === 'all' || taskTeamId(summary) === selectedTeamId) &&
        (!selectedTaskEmployeeId || summary.employeeId === selectedTaskEmployeeId) &&
        (!taskQueryModel || getSummaryModels(summary).some(model => model.toLowerCase() === taskQueryModel.toLowerCase())) &&
        (creatorScope === 'all' ||
          taskMatchesCreator(getTaskSettingsRecord(summary), currentUserEmail)) &&
        (!selectedTaskTag ||
          normalizeTaskCategoryList(getTaskSettingsRecord(summary).categories).includes(
            selectedTaskTag
          )) &&
        (!taskColumns || taskColumns.includes(getTaskBoardColumnId(getTaskStatusBucket(summary)))) &&
        // The calendar has its own week; list and board show work inside the chosen range.
        // Backlog is an undated to-do pile: a draft has no run activity, so the range would hide it.
        (tasksView === 'timeline' || getTaskStatusBucket(summary) === 'draft' || (() => {
          const activityMs = getSummaryActivityMs(summary);
          return activityMs >= taskRangeStartMs && activityMs < taskRangeEndMs;
        })())
    );
  }, [
    creatorScope,
    currentUserEmail,
    selectedTeamId,
    taskTeamId,
    selectedTaskTag,
    selectedTaskEmployeeId,
    taskQueryModel,
    getSummaryModels,
    taskColumns,
    taskRangeEndMs,
    taskRangeStartMs,
    tasksView,
    visibleTaskSummaries,
  ]);
  const visibleTaskColumnIds = React.useMemo(
    (): TaskStatusBucket[] => taskColumns ?? TASK_FILTER_COLUMN_OPTIONS.map(option => option.id),
    [taskColumns]
  );
  // Pages arrive newest first; once loaded work reaches back past the range start, stop paging.
  const oldestLoadedTaskMs = React.useMemo(
    () => visibleTaskSummaries.reduce(
      (oldest, summary) => Math.min(oldest, getSummaryActivityMs(summary) || oldest),
      Number.POSITIVE_INFINITY),
    [visibleTaskSummaries]
  );
  const rangeNeedsOlderTasks = tasksView === 'timeline' || oldestLoadedTaskMs >= taskRangeStartMs;
  const statusFilteredTaskSummaries = React.useMemo(() => {
    const sourceSummaries = filteredTaskSummaries;
    return [...sourceSummaries].sort(
      tasksView === 'list' ? compareTaskListSummaries : compareSummariesByActivityDesc
    );
  }, [filteredTaskSummaries, tasksView]);
  const { fetchNextPage, hasNextPage, isFetching, isFetchingNextPage, nextPageError } = tasksQuery;

  const taskListScrollRef = React.useRef<HTMLDivElement>(null);
  const taskListEndRef = React.useRef<HTMLDivElement>(null);
  const taskBoardScrollRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (active && currentView === 'tasks' && tasksView === 'board' &&
        hasNextPage && !isFetching && !isFetchingNextPage && !nextPageError && !tasksQuery.error) {
      void fetchNextPage();
    }
  }, [active, currentView, tasksView, fetchNextPage, hasNextPage, isFetching, isFetchingNextPage, nextPageError,
    tasksQuery.error]);
  // The list loads the next page as its end scrolls into view (no Load more button).
  React.useEffect(() => {
    const root = tasksView === 'list' ? taskListScrollRef.current : null;
    const end = tasksView === 'list' ? taskListEndRef.current : null;
    if (!active || currentView !== 'tasks' || !root || !end ||
        !hasNextPage || isFetching || isFetchingNextPage || nextPageError || !rangeNeedsOlderTasks ||
        typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void fetchNextPage();
    }, { root, rootMargin: '0px 0px 320px 0px' });
    observer.observe(end);
    return () => observer.disconnect();
  }, [active, currentView, tasksView, fetchNextPage, hasNextPage, isFetching, isFetchingNextPage, nextPageError,
    rangeNeedsOlderTasks]);
  const [taskLookAheadCount, setTaskLookAheadCount] = React.useState(0);
  const shouldLookAheadForTasks =
    statusFilteredTaskSummaries.length === 0 &&
    hasNextPage &&
    !nextPageError &&
    rangeNeedsOlderTasks &&
    taskLookAheadCount < 3;
  React.useEffect(() => {
    if (currentView === 'tasks' && shouldLookAheadForTasks && !isFetching && !isFetchingNextPage) {
      setTaskLookAheadCount(count => count + 1);
      void fetchNextPage();
    }
  }, [currentView, fetchNextPage, isFetching, isFetchingNextPage, shouldLookAheadForTasks]);
  const selectedWeekStart = shiftCalendarWeek(currentWeekStart, calendarWeekOffset);
  // Calendar: keep loading older pages until the loaded tasks reach back past the shown week.
  const oldestLoadedActivityMs = statusFilteredTaskSummaries.length
    ? getSummaryActivityMs(statusFilteredTaskSummaries[statusFilteredTaskSummaries.length - 1])
    : Number.POSITIVE_INFINITY;
  const selectedWeekStartMs = Date.parse(`${selectedWeekStart}T00:00:00`);
  React.useEffect(() => {
    if (!active || currentView !== 'tasks' || tasksView !== 'timeline' || !hasNextPage ||
        isFetching || isFetchingNextPage || nextPageError || !(oldestLoadedActivityMs > selectedWeekStartMs)) return;
    void fetchNextPage();
  }, [active, currentView, tasksView, fetchNextPage, hasNextPage, isFetching, isFetchingNextPage, nextPageError,
    oldestLoadedActivityMs, selectedWeekStartMs]);
  const changeTimelineWeek = (weeks: number) => {
    setCalendarWeekOffset(offset => offset + weeks);
  };
  const timelineDays = React.useMemo(() => {
    const firstDay = new Date(`${selectedWeekStart}T12:00:00Z`);
    return Array.from({ length: 7 }, (_, index) => {
      const date = new Date(firstDay);
      date.setUTCDate(date.getUTCDate() + index);
      return date.toISOString().slice(0, 10);
    });
  }, [selectedWeekStart]);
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
  const navigateHeaderSelectorDevice = React.useCallback(
    (deviceId: string) => {
      const normalizedDeviceId = deviceId.trim();
      if (!normalizedDeviceId) return;
      pushRemoteRoute({
        deviceId: normalizedDeviceId,
        view: 'tasks',
        sessionId: null,
        mode: 'text',
        employeeId: null,
        sessionInitEmployeeId: null,
      });
      setCurrentView('tasks');
    },
    [pushRemoteRoute, setCurrentView]
  );
  const handleRecentEmployeeSelect = (deviceId: string) => {
    if (selectTaskEmployeeDevice(deviceId)) {
      setChatsOpen(false);
      return;
    }
    navigateHeaderSelectorDevice(deviceId);
    setChatsOpen(false);
  };

  const offlineTaskDevices = new Map<string, string>();
  for (const { scope, error, hasData } of tasksQuery.errors) {
    if (!scope?.deviceId || !scope.agentName || hasData) continue;
    const status = 'httpStatus' in error ? error.httpStatus : undefined;
    if (status === 408 || status === 502 || status === 503 || status === 504 || error.name === 'TimeoutError') {
      offlineTaskDevices.set(scope.deviceId, scope.agentName);
    }
  }
  for (const device of remoteHeaderDevices) {
    if (device.enabled === false || !device.deviceName || !isDeviceOffline(device)) continue;
    if (taskDeviceFilter && !taskDeviceFilter.includes(device.deviceId)) continue;
    if (!taskEmployeeScopes?.some(scope => scope.deviceId === device.deviceId)) {
      offlineTaskDevices.set(device.deviceId, device.deviceName);
    }
  }
  const boardActive = active && currentView === 'tasks' && tasksView === 'board';
  // A scope can publish rows before its last page. An old draft on one computer
  // cannot tell us whether another computer has returned every matching task.
  // A background refetch leaves the last complete board on screen. Keep
  // its attention badge until the data becomes partial or the board closes.
  const boardReady = boardActive && !tasksLoading && !isFetchingNextPage && tasksQuery.allScopesLoaded &&
    !offlineTaskDevices.size && !nextPageError && !hasNextPage;
  React.useLayoutEffect(() => {
    if (!boardActive) return;
    useTaskAttentionBadge.setState({ boardActive: true });
    return () => { useTaskAttentionBadge.setState({ boardActive: false }); };
  }, [boardActive]);
  const publishAttentionCount = React.useCallback((count: number | null) => {
    useTaskAttentionBadge.setState({ count });
  }, []);
  const taskLoadErrors = tasksQuery.errors.filter(({ scope, error }) =>
    !scope?.deviceId || (!connectionWarnings.has(scope.deviceId) && !isEmployeeConnectionError(error))
  );
  const taskLoadErrorNames = [...new Set(
    taskLoadErrors.map(({ scope }) => scope?.agentName || 'Workspace')
  )];
  // Name why each read failed. Phone logs are redacted, so this line is the only
  // place a person (or an agent reading a screenshot) can tell a timeout from a refusal.
  const taskLoadErrorReasons = [...new Set(taskLoadErrors.map(({ error }) => {
    const status = (error as { status?: unknown } | null)?.status;
    const message = error instanceof Error ? error.message.trim().slice(0, 80) : '';
    return [typeof status === 'number' ? `HTTP ${status}` : '', message].filter(Boolean).join(' ');
  }).filter(Boolean))].slice(0, 3);
  React.useEffect(() => {
    for (const { scope, error } of taskLoadErrors) {
      console.warn('[TasksPage] Task list read failed', {
        deviceId: scope?.deviceId, employeeId: scope?.employeeId,
        status: (error as { status?: unknown } | null)?.status, error,
      });
    }
  }, [taskLoadErrors.length, taskLoadErrorNames.join('|'), taskLoadErrorReasons.join('|')]);

  return (
    <div className="aglit-new-chat-surface aglit-tasks-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950">
      <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
      <div className="aglit-new-chat-main-shell aglit-new-chat-main-shell-padded relative z-20 flex h-full min-h-0 w-full min-w-0 max-w-full flex-col overflow-hidden px-1 pt-1 sm:px-3.5 sm:pt-2">
        {showWorkspaceHeader && <EmployeePageHeader
          selector={null}
          recentChatDeviceId={headerSelectorSelectedDeviceId}
          chatsOpen={chatsOpen}
          chatsPanel={
            <RecentConversationsPanel
              onAskOncall={handleAskOncall}
              askingOncall={askOncallBusy}
              hideHeader={true}
              employeeStreams={headerSelectorDevices}
              selectedEmployeeDeviceId={headerSelectorSelectedDeviceId}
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
          tasksHref="/tasks"
          brandHref={newChatHref}
          onBrandClick={handleOpenNewChatPage}
          onNewChat={handleNewChat}
          newChatHref={newChatHref}
        />}
        <main className="relative flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-hidden pt-1.5 sm:pt-2">
          {employeeChatLoadStatus === 'timeout' && !selectedComputerUnavailable ? (
            <div
              role="status"
              className="mb-2 flex shrink-0 flex-wrap items-center gap-2 text-sm text-amber-800"
            >
              <span>Couldn't reach the task directory. Some computers may be missing.</span>
              <button type="button" className="underline" onClick={retryEmployeeChatLoad}>
                Retry
              </button>
            </div>
          ) : null}
          {employeeDirectory.error && !selectedComputerUnavailable && !isEmployeeConnectionError(employeeDirectory.error) ? (
            <div role="status" className="mb-2 flex items-center gap-2 text-sm text-amber-800">
              <span>Task employees could not be loaded.</span>
              <button
                type="button"
                className="underline"
                onClick={retryEmployeeChatLoad}
              >
                Retry
              </button>
            </div>
          ) : null}
          {Array.from(offlineTaskDevices, ([deviceId, name]) => (
            <div key={deviceId} role="status" className="mb-2 shrink-0 text-sm text-amber-800">
              {name} is offline. Its tasks are not shown.
            </div>
          ))}
          {taskLoadErrors.length > 0 ? (
            <div
              role="status"
              className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-amber-800"
            >
              <span className="min-w-0 break-words">
                Tasks could not be loaded for {taskLoadErrorNames.join(', ')}.
                {taskLoadErrorReasons.length ? ` (${taskLoadErrorReasons.join('; ')})` : ''}
              </span>
              <button
                type="button"
                className="shrink-0 underline"
                onClick={() => void Promise.allSettled(taskLoadErrors.map(({ retry }) => retry()))}
              >
                Retry
              </button>
            </div>
          ) : null}
          <div className="aglit-tasks-header flex shrink-0 flex-col gap-3 pb-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4 sm:pb-5">
            <div className="aglit-tasks-actions relative flex w-full min-w-0 flex-wrap items-center gap-1 sm:gap-2">
              <button
                type="button"
                onClick={() => setMobileTaskSearchOpen(open => !open)}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border shadow-sm transition sm:h-10 sm:w-10 lg:hidden ${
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
              <label className="hidden h-10 min-w-[220px] items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm focus-within:ring-2 focus-within:ring-neutral-900 lg:inline-flex">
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
                className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border shadow-sm sm:h-10 sm:w-10 ${taskFiltersOpen || creatorScope !== 'all' || selectedTeamId !== 'all' || selectedTaskTag || selectedTaskEmployeeId || taskQueryModel || taskColumns || taskFilter.range ? 'border-neutral-950 bg-neutral-950 text-white' : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'}`}
              >
                <Filter className="h-4 w-4" aria-hidden="true" />
              </button>
              <FleetHealthButton deviceId={taskDeviceId ?? undefined} />
              {mobileTaskSearchOpen ? (
                <label className="order-10 inline-flex h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm focus-within:ring-2 focus-within:ring-neutral-900 lg:hidden">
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
              <TaskFilterPanel
                open={taskFiltersOpen}
                columns={visibleTaskColumnIds}
                columnOptions={TASK_FILTER_COLUMN_OPTIONS}
                from={taskRange.from}
                to={taskRange.to}
                rangeIsDefault={!taskFilter.range}
                participants={creatorScope}
                teamId={selectedTeamId}
                tag={taskTag}
                employeeId={selectedTaskEmployeeId}
                employees={availableTaskEmployees}
                model={taskModel}
                models={availableTaskModels}
                teams={availableTaskTeams}
                tags={availableTaskTags}
                onColumnsChange={setTaskColumns}
                onRangeChange={setTaskRange}
                onParticipantsChange={setCreatorScope}
                onTeamChange={setSelectedTeamId}
                onTagChange={setTaskTag}
                onEmployeeChange={setSelectedTaskEmployeeId}
                onModelChange={setTaskModel}
                onClose={() => setTaskFiltersOpen(false)}
              />
              <nav
                aria-label="Task views"
                className="inline-flex h-9 shrink-0 items-center rounded-lg border border-neutral-200 bg-white p-0.5 sm:h-10"
              >
                {(
                  [
                    ['board', 'Board', Grid3X3],
                    ['list', 'List', List],
                    ['timeline', 'Calendar', CalendarClock],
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
              <button
                type="button"
                aria-label="New task"
                title="New task"
                disabled={!employeeDirectory.mutationsReady || !remoteScopedAgentReady}
                onClick={() => setNewTaskDialogOpen(true)}
                className="hidden h-10 items-center gap-1 rounded-lg border border-neutral-200 bg-white px-2 text-sm font-medium text-neutral-900 hover:bg-neutral-50 disabled:opacity-50 sm:inline-flex [html[data-aglit-mobile-layout=true]_&]:hidden"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>New task</span>
              </button>
              <div className="ml-auto max-[365px]:[&_.aglit-stream-chat-workspace-label]:hidden">
                <ChatWorkspaceControls
                  onAskOncall={() => { void handleAskOncall(); }} askingOncall={askOncallBusy} />
              </div>
            </div>
          </div>
          {shouldLoadTasks && <ManifestQueue key={JSON.stringify(employeeDirectory.sourceScope)} source={employeeDirectory.sourceScope} />}
          {shouldLoadTasks && <TaskConcurrency
            key={JSON.stringify(employeeDirectory.sourceScope)}
            source={employeeDirectory.sourceScope}
            employees={taskEmployeeScopes}
            save={async (row, updates) => {
              await updateTaskMutation.mutateAsync({
                taskId:row.task_id, deviceId:row.device_id, employeeId:row.employee_id,
                updates,
              });
              await handleTasksChanged();
            }}
          />}
          <section className="relative min-h-0 min-w-0 max-w-full flex-1 overflow-hidden">
            {tasksView === 'board' && tasksLoading ? (
              <p role="status" className="px-4 py-8 text-center text-sm text-neutral-500">
                Loading tasks…
              </p>
            ) : tasksView === 'list' && !tasksLoading && tasksQuery.hasNextPage && statusFilteredTaskSummaries.length === 0 ? (
              <p role="status" className="px-4 py-8 text-center text-sm text-neutral-500">
                {shouldLookAheadForTasks ? 'Looking for matching tasks…' : 'No tasks on this page match the selected filters.'}
              </p>
            ) : tasksView === 'board' ? (
              <div ref={taskBoardScrollRef} className="h-full overflow-y-auto" aria-label="Task board">
                <TaskBoardPanel
                  issuePrefix={taskIssuePrefix}
                  agentName={tasksAgentName}
                  issueKeyBySummaryId={issueKeyBySummaryId}
                  focusedTaskId={focusedTaskId}
                  onTaskClick={handleTaskClick}
                  onTaskSettings={handleOpenTaskSettings}
                  onRunTask={handleRunTask}
                  onMoveTask={employeeDirectory.mutationsReady && (!isRemoteScopedPage || taskDeviceId) ? handleMoveTask : undefined}
                  runningTaskId={runningTaskId}
                  summaries={statusFilteredTaskSummaries}
                  dependencySummaries={combinedTaskSummaries}
                  onAttentionCount={boardReady ? publishAttentionCount : undefined}
                  countsReady={boardReady}
                  showColumnTotals={boardReady}
                  hydrateConversations={false}
                  visibleColumnIds={visibleTaskColumnIds}
                  compactCards
                  assigneeNames={assigneeNames}
                  onOpenParentTask={handleOpenParentTask}
                  parentTaskLabels={parentTaskLabels}
                  searchQuery=""
                  showHeader={false}
                  boardSort={boardSort}
                  onBoardSortChange={setBoardSort}
                />
                {isFetchingNextPage ? <p role="status" className="py-3 text-center text-xs font-medium text-neutral-500">Loading more tasks…</p> : null}
              </div>
            ) : tasksView === 'list' ? (
              <div ref={taskListScrollRef} className="h-full overflow-y-auto" aria-label="Task list">
                <TaskListPanel
                  focusedTaskId={focusedTaskId}
                  onTaskClick={handleTaskClick}
                  onTaskSettings={handleOpenTaskSettings}
                  onRunTask={handleRunTask}
                  runningTaskId={runningTaskId}
                  summaries={statusFilteredTaskSummaries}
                  issuePrefix={taskIssuePrefix}
                  issueKeyBySummaryId={issueKeyBySummaryId}
                  assigneeNames={assigneeNames}
                  onOpenParentTask={handleOpenParentTask}
                  parentTaskLabels={parentTaskLabels}
                  compactRows
                  loading={tasksLoading}
                />
                {hasNextPage ? (
                  <div ref={taskListEndRef} className="h-px" aria-hidden="true" />
                ) : null}
                {isFetchingNextPage ? <p role="status" className="py-3 text-center text-xs font-medium text-neutral-500">Loading more tasks…</p> : null}
              </div>
            ) : (
              <TaskTimelinePanel
                summaries={statusFilteredTaskSummaries}
                days={timelineDays}
                loading={tasksLoading || isFetchingNextPage}
                hasMoreTasks={tasksQuery.hasNextPage}
                issueKeyBySummaryId={issueKeyBySummaryId}
                parentTaskLabels={parentTaskLabels}
                onOpenTask={handleTaskClick}
                onOpenParentTask={handleOpenParentTask}
                onChangeWeek={changeTimelineWeek}
                onCurrentWeek={() => setCalendarWeekOffset(0)}
              />
            )}
          </section>
          {nextPageError ? (
            <p role="alert" className="px-4 py-1 text-center text-xs text-red-600">
              {nextPageError.message}{' '}
              <button type="button" disabled={isFetching || isFetchingNextPage} onClick={() => void fetchNextPage()}
                className="font-semibold underline underline-offset-2 disabled:opacity-50">Retry</button>
            </p>
          ) : null}
        </main>
      </div>
      <NewTaskDialog
        open={newTaskDialogOpen}
        parentTasks={parentTasksQuery.data ?? []}
        creating={creatingTask}
        employeeName={taskEmployeeName || 'this employee'}
        currentUserEmail={currentUserEmail}
        notificationRecipientOptions={notificationRecipientOptions}
        notificationRecipientsLoading={notificationRecipientsLoading}
        defaultColumnId={newTaskDefaultColumnId}
        onClose={() => setNewTaskDialogOpen(false)}
        onSubmit={handleCreateTask}
      />
      <TaskSettingsDialog
        summary={taskSettingsSummary}
        intent={taskSettingsIntent}
        reassignScope={reassignScope}
        onReassignBusyChange={busy => setTaskSettingsBusyAction(busy ? 'reassign' : null)}
        onReassigned={() => { void handleTasksChanged(); }}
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
        onCancelTask={resolveTaskFromSettings}
      />
    </div>
  );
});
