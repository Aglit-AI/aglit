/* eslint-disable max-lines */
import React from 'react';
import { HorizontalScrollbar } from '../shared/HorizontalScrollbar';
import { AnchoredMenu } from '../AnchoredMenu';
import { ResponsiveOverlayMenuItem } from '../ResponsiveOverlay';
import { playHaptic } from '../../utils/haptics';

import type {
  P1ChatConversationSummary,
  SessionConversation,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  AlertCircle,
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  Bot,
  CircleDot,
  CircleX,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Filter,
  Grid3X3,
  ListChecks,
  ListFilter,
  Loader2,
  MoreHorizontal,
  Play,
  Search,
  Settings2,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';

import { isRemoteAccessAuthReady } from '../../config/api';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useToast } from '../../hooks/useToast';
import { executeTool } from '../../hooks/useToolsAPI';
import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { useSessionHistoryStore } from '../../stores/sessionHistoryStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';
import { approvePendingToolRequest } from '../../utils/chatApprovalRequests';
import { resolveToolReason } from '../chat/utils/toolReason';
import { notificationReasonLabel, type NotificationReason } from '../notifications/notificationReasons';
import { SecureImage, resolveSessionAssetSrc } from '../shared/SecureMedia';
import { VirtualList } from '../shared/VirtualList';
import { TaskCardDetails } from './TaskCardDetails';
import {
  type ParentTaskLabel,
  TaskAssigneeAvatar,
  TaskCompactMetadata,
  getTaskAssigneeName,
} from './TaskCompactMetadata';
import { isTaskSummaryFocused } from './taskFocus';
import { getTaskWaitingReason, isTaskRunActive } from './taskMetadata';
import { sanitizeTaskPresentationText } from './taskPresentation';
import {
  resolvePreviewFramePathFromToolExecutions,
  resolveTaskRecordProofPath,
} from './taskProofPreview';
import {
  type TaskStatusBucket,
  getTaskAttentionReason,
  getTaskCancellationTag,
  getTaskDependencyIds,
  getTaskExecution,
  getTaskExecutionLabel,
  getTaskStatusBucket,
  isOnDemandTaskSummary,
} from './taskStatus';

function getBoardAttentionBadge(summary: P1ChatConversationSummary): { reason?: NotificationReason; label: string } {
  const execution = getTaskExecution(summary);
  const executionLabel = getTaskExecutionLabel(summary);
  const waitingReason = execution?.state === 'paused' ? execution.reason : undefined;
  const reason: NotificationReason | undefined =
    summary.hasPendingApproval || waitingReason === 'approval' ? 'approval' :
    waitingReason === 'reply' ? 'reply' :
    executionLabel === 'Needs input' ? 'question' :
    executionLabel === 'Ready for review' ? 'review' :
    summary.hasErrors || executionLabel === 'Run failed' || getTaskAttentionReason(summary) ? 'stopped' :
    undefined;
  return { reason, label: reason === 'stopped' ? 'Employee stuck' : reason ? notificationReasonLabel(reason) : 'Needs attention' };
}

type TaskBoardPanelProps = {
  issuePrefix?: string;
  agentName?: string;
  focusedTaskId?: string | null;
  onTaskClick?: (summary: P1ChatConversationSummary) => void;
  onTaskSettings?: (summary: P1ChatConversationSummary) => void;
  summaries?: P1ChatConversationSummary[];
  dependencySummaries?: P1ChatConversationSummary[];
  issueKeyBySummaryId?: Map<string, string>;
  visibleColumnIds?: TaskStatusBucket[];
  compactCards?: boolean;
  parentTaskLabels?: Map<string, ParentTaskLabel>;
  assigneeNames?: Map<string, string>;
  onOpenParentTask?: (parentId: string) => void;
  loading?: boolean;
  syncing?: boolean;
  searchQuery?: string;
  showHeader?: boolean;
  showActions?: boolean;
  hydrateConversations?: boolean;
  boardHref?: string;
  listHref?: string;
  onViewChange?: (view: 'board' | 'list') => void;
  onTasksChanged?: () => void | Promise<void>;
  onRunTask?: (summary: P1ChatConversationSummary) => void;
  onMoveTask?: (summary: P1ChatConversationSummary, source: TaskStatusBucket, destination: TaskStatusBucket) => Promise<void>;
  runningTaskId?: string | null;
};

type TaskBoardColumnId = TaskStatusBucket;

const PHONE_BOARD_QUERY = '(max-width: 639px)';
const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP_PX = 10;

type TaskBoardColumn = {
  id: TaskBoardColumnId;
  title: string;
  icon: React.ReactNode;
  items: P1ChatConversationSummary[];
};

const TASK_BOARD_RICH_CONVERSATION_LIMIT = 12;

type TaskColumnSortMode = 'updated-desc' | 'updated-asc' | 'title-asc';

const DEFAULT_COLUMN_SORT_MODE: TaskColumnSortMode = 'updated-desc';

const SORT_MODE_LABELS: Record<TaskColumnSortMode, string> = {
  'updated-desc': 'Newest updated',
  'updated-asc': 'Oldest updated',
  'title-asc': 'Title',
};

const SORT_MODE_SEQUENCE: TaskColumnSortMode[] = ['updated-desc', 'updated-asc', 'title-asc'];

const getLastActivityMs = (summary: P1ChatConversationSummary): number => {
  const value = summary.lastActivity;
  const parsed = value ? Date.parse(String(value)) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

const parseTimestampMs = (value: unknown): number => {
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value !== 'string' || !value.trim()) {
    return 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const getCreatedMs = (summary: P1ChatConversationSummary): number => {
  const context = getSummaryContext(summary);
  const value =
    context?.createdAt ??
    (context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>).createdAt
      : undefined);
  const parsed = value ? Date.parse(String(value)) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

const formatRelativeTimestamp = (timestamp: number, emptyLabel: string): string => {
  if (!timestamp) {
    return emptyLabel;
  }
  const diffMs = Math.max(0, Date.now() - timestamp);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diffMs < minute) {
    return 'Just now';
  }
  if (diffMs < hour) {
    return `${Math.floor(diffMs / minute)}m ago`;
  }
  if (diffMs < day) {
    return `${Math.floor(diffMs / hour)}h ago`;
  }
  return `${Math.floor(diffMs / day)}d ago`;
};

const formatRelativeActivity = (summary: P1ChatConversationSummary): string =>
  formatRelativeTimestamp(getLastActivityMs(summary), 'No activity');

const getTaskLastAgentUpdateMs = (
  summary: P1ChatConversationSummary,
  conversation?: SessionConversation
): number => {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  for (const message of [...messages].reverse()) {
    if (message.role !== 'assistant') {
      continue;
    }
    const messageRecord = message as unknown as Record<string, unknown>;
    const timestamp = parseTimestampMs(
      messageRecord.timestamp ?? messageRecord.createdAt ?? messageRecord.updatedAt
    );
    if (timestamp > 0) {
      return timestamp;
    }
  }
  return getLastActivityMs(summary);
};

type TaskCardPreviewParts = {
  description: string;
  agentUpdate: string;
  latestKind: string;
  latestIsReasoning: boolean;
};

const TOOL_EXECUTION_PREVIEW_SCAN_LIMIT = 30;
const PREVIEW_IMAGE_EXTENSION_REGEX = /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i;
const PREVIEW_NON_IMAGE_HINTS = ['.ansi', '.txt', '.json', '.html', '.pdf'];

const getSummaryContext = (summary: P1ChatConversationSummary): Record<string, unknown> | null =>
  summary.sessionContext && typeof summary.sessionContext === 'object'
    ? (summary.sessionContext as Record<string, unknown>)
    : null;

const getSummaryTicketId = (summary: P1ChatConversationSummary): string | null => {
  const context = getSummaryContext(summary);
  const task = context?.task;
  if (task && typeof task === 'object') {
    const taskTicketId = (task as Record<string, unknown>).ticketId;
    if (typeof taskTicketId === 'string' && taskTicketId.trim()) {
      return taskTicketId.trim();
    }
  }
  return typeof context?.ticketId === 'string' ? context.ticketId.trim() || null : null;
};

export const summaryMatchesTaskSearch = (
  summary: P1ChatConversationSummary,
  query: string,
  displayedTicket?: string
): boolean => {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return true;
  const context = getSummaryContext(summary);
  const task = asRecord(context?.task);
  const delegation = asRecord(task?.delegatedExecution);
  return [
    summary.id,
    context?.taskId,
    task?.id,
    displayedTicket,
    getSummaryTicketId(summary),
    ...(Array.isArray(task?.previousTicketIds) ? task.previousTicketIds : []),
    ...(Array.isArray(context?.previousTicketIds) ? context.previousTicketIds : []),
    delegation?.legacyTicketId,
    summary.title,
    summary.employeeId,
    summary.agentName,
    summary.preview,
    context?.recentPreviewFirstMessage,
    context?.recentPreviewLatestMessage,
  ].some(value => typeof value === 'string' && value.toLowerCase().includes(normalizedQuery));
};

const getRequesterEmail = (summary: P1ChatConversationSummary): string | null => {
  const context = getSummaryContext(summary);
  const task =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  for (const value of [
    context?.requestedByEmail,
    context?.requestedBy,
    task?.requestedByEmail,
    task?.requestedBy,
  ]) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim().toLowerCase();
    }
  }
  return null;
};

const isGenericChatTaskText = (value: string | null | undefined): boolean => {
  const normalized = value?.trim().toLowerCase() ?? '';
  return (
    normalized.length === 0 ||
    normalized === 'chat session task' ||
    normalized === 'chat task' ||
    normalized.startsWith('chat with ')
  );
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const pickNonEmptyString = (...candidates: unknown[]): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
};

const getChatSessionId = (summary: P1ChatConversationSummary): string => {
  const context = getSummaryContext(summary);
  const chatSessionId = pickNonEmptyString(context?.chatSessionId, context?.sessionId);
  return chatSessionId ?? summary.id;
};

const getTaskActionId = (summary: P1ChatConversationSummary): string | null => {
  const context = getSummaryContext(summary);
  const task = context?.task && typeof context.task === 'object' ? asRecord(context.task) : null;
  return (
    pickNonEmptyString(
      context?.taskId,
      task?.id,
      task?.taskId,
      context?.sourceTaskId,
      summary.id
    ) ?? null
  );
};

const isRenderablePreviewFramePath = (value?: string | null): boolean => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return false;
  }
  if (/^data:image\//i.test(trimmed)) {
    return true;
  }
  const normalized = trimmed.split('#')[0]?.split('?')[0]?.toLowerCase() ?? trimmed.toLowerCase();
  if (!normalized) {
    return false;
  }
  if (PREVIEW_IMAGE_EXTENSION_REGEX.test(normalized)) {
    return true;
  }
  if (normalized.includes('/session-assets/') && normalized.includes('/host-file')) {
    try {
      const parsed = new URL(trimmed, window.location.origin);
      const hostFilePath = parsed.searchParams.get('path')?.trim();
      if (hostFilePath && PREVIEW_IMAGE_EXTENSION_REGEX.test(hostFilePath.toLowerCase())) {
        return true;
      }
    } catch {
      const hostFileMatch = trimmed.match(/[?&]path=([^&]+)/i);
      const decodedHostFilePath = hostFileMatch?.[1]
        ? decodeURIComponent(hostFileMatch[1]).trim()
        : '';
      if (
        decodedHostFilePath &&
        PREVIEW_IMAGE_EXTENSION_REGEX.test(decodedHostFilePath.toLowerCase())
      ) {
        return true;
      }
    }
  }
  if (PREVIEW_NON_IMAGE_HINTS.some(hint => normalized.includes(hint))) {
    return false;
  }
  if (
    normalized.includes('/session-assets/') &&
    (normalized.includes('/frame') ||
      normalized.includes('/frames/') ||
      normalized.includes('/latest') ||
      normalized.includes('/image') ||
      normalized.includes('/screenshot'))
  ) {
    return true;
  }
  return (
    normalized.includes('/live-stream/') &&
    (normalized.includes('/frame') || normalized.includes('/frames/'))
  );
};

const isVisibleToolExecutionRecord = (
  tool: ToolExecutionRecord | null | undefined
): tool is ToolExecutionRecord => {
  if (!tool || typeof tool !== 'object') {
    return false;
  }

  return true;
};

const resolveLatestVisibleToolReason = (
  toolExecutions?: ToolExecutionRecord[]
): string | undefined => {
  if (!toolExecutions || toolExecutions.length === 0) {
    return undefined;
  }

  for (
    let i = toolExecutions.length - 1, scanned = 0;
    i >= 0 && scanned < TOOL_EXECUTION_PREVIEW_SCAN_LIMIT;
    i -= 1, scanned += 1
  ) {
    const execution = toolExecutions[i];
    if (!isVisibleToolExecutionRecord(execution)) {
      continue;
    }
    const reason = resolveToolReason(execution);
    if (reason) {
      return reason;
    }
  }

  return undefined;
};

const getTaskCardPreviewParts = (
  summary: P1ChatConversationSummary,
  conversation?: SessionConversation
): TaskCardPreviewParts => {
  const context = getSummaryContext(summary);
  let description = pickNonEmptyString(context?.recentPreviewFirstMessage, summary.preview) ?? '';
  let agentUpdate = pickNonEmptyString(context?.recentPreviewLatestMessage) ?? '';
  const repairMonitorSummary = pickNonEmptyString(context?.repairMonitorSummary) ?? '';
  if (repairMonitorSummary) {
    agentUpdate = agentUpdate ? `${agentUpdate} — ${repairMonitorSummary}` : repairMonitorSummary;
  }
  const fallbackText = pickNonEmptyString(summary.preview);
  const latestKind =
    typeof context?.recentPreviewLatestKind === 'string'
      ? context.recentPreviewLatestKind.trim().toLowerCase()
      : '';
  let latestIsReasoning = context?.recentPreviewLatestIsReasoning === true;

  if ((!description || !agentUpdate) && fallbackText && fallbackText.includes('->')) {
    const separatorIndex = fallbackText.indexOf('->');
    if (separatorIndex > 0 && separatorIndex < fallbackText.length - 2) {
      const parsedFirst = fallbackText.slice(0, separatorIndex).trim();
      const parsedLatest = fallbackText.slice(separatorIndex + 2).trim();
      if (!description && parsedFirst.length > 0) {
        description = parsedFirst;
      }
      if (!agentUpdate && parsedLatest.length > 0) {
        agentUpdate = parsedLatest;
      }
    }
  }

  if (conversation) {
    const liveContext = asRecord(conversation.sessionContext);
    const visibleMessages = Array.isArray(conversation.messages)
      ? conversation.messages.filter(
          message =>
            message &&
            message.hidden !== true &&
            typeof message.content === 'string' &&
            message.content.trim().length > 0
        )
      : [];

    const liveFirstUserMessage = visibleMessages.find(message => message.role === 'user');
    const liveLatestAssistantMessage = [...visibleMessages]
      .reverse()
      .find(message => message.role === 'assistant');

    if (liveFirstUserMessage?.content) {
      description = liveFirstUserMessage.content.trim();
    }

    if (liveLatestAssistantMessage?.content) {
      agentUpdate = liveLatestAssistantMessage.content.trim();
      const messageMetadata = asRecord(liveLatestAssistantMessage.metadata);
      latestIsReasoning =
        liveLatestAssistantMessage.messageType === 'thought' ||
        messageMetadata?.isReasoning === true;
    } else {
      const liveDialogContent = pickNonEmptyString(liveContext?.lastDialogContent);
      const liveDialogKind =
        typeof liveContext?.lastDialogKind === 'string' ? liveContext.lastDialogKind : undefined;
      const liveToolReason = resolveLatestVisibleToolReason(conversation.toolExecutions);
      if (liveDialogContent) {
        agentUpdate = liveDialogContent;
        latestIsReasoning = liveDialogKind === 'reasoning';
      } else if (liveToolReason) {
        agentUpdate = liveToolReason;
        latestIsReasoning = false;
      }
    }
  }

  description = sanitizeTaskPresentationText(description);
  agentUpdate = sanitizeTaskPresentationText(agentUpdate);
  if (description && agentUpdate.toLowerCase() === description.toLowerCase()) {
    agentUpdate = '';
  }
  return { description, agentUpdate, latestKind, latestIsReasoning };
};

const getTaskCardTitle = (
  summary: P1ChatConversationSummary,
  previewParts: TaskCardPreviewParts
): string => {
  const title = sanitizeTaskPresentationText(summary.title);
  if (title && !isGenericChatTaskText(title)) {
    return title;
  }
  if (previewParts.description && !isGenericChatTaskText(previewParts.description)) {
    return previewParts.description;
  }
  if (previewParts.agentUpdate && !isGenericChatTaskText(previewParts.agentUpdate)) {
    return previewParts.agentUpdate;
  }
  return title || summary.id;
};

const getBlockedReason = (summary: P1ChatConversationSummary): string | null => {
  const attentionReason = getTaskAttentionReason(summary);
  if (attentionReason) return attentionReason;
  const waitingReason = getTaskWaitingReason(summary);
  if (waitingReason) {
    return waitingReason;
  }
  const pausedAction = (summary as unknown as { pausedAction?: unknown }).pausedAction;
  if (pausedAction && typeof pausedAction === 'object') {
    const record = pausedAction as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim();
    }
    if (record.type === 'manual' && record.status === 'pending') {
      return 'Needs input';
    }
    const tool =
      record.tool && typeof record.tool === 'object'
        ? (record.tool as Record<string, unknown>)
        : null;
    const presentation =
      tool?.presentation && typeof tool.presentation === 'object'
        ? (tool.presentation as Record<string, unknown>)
        : null;
    const displayName =
      typeof presentation?.displayName === 'string'
        ? presentation.displayName.trim()
        : typeof tool?.name === 'string'
          ? tool.name.trim()
          : '';
    if (displayName) {
      return `Approval needed for ${displayName}`;
    }
  }
  if (getTaskExecutionLabel(summary) === 'Needs input') {
    return 'Needs input';
  }
  if (summary.hasPendingApproval) {
    return 'Waiting for approval';
  }
  const context = asRecord(summary.sessionContext);
  const task = asRecord(context?.task);
  for (const reason of [
    context?.blockedReason,
    task?.blockedReason,
    context?.failureReason,
    task?.failureReason,
  ]) {
    if (typeof reason === 'string' && reason.trim()) {
      return reason.trim();
    }
  }
  if (summary.hasErrors) {
    return 'Needs attention because of an error';
  }
  if (summary.status === 'paused' || task?.status === 'paused') {
    return 'Paused — no reason was recorded.';
  }
  return null;
};

const getPendingApprovalId = (summary: P1ChatConversationSummary): string | null => {
  const pausedAction = (summary as unknown as { pausedAction?: unknown }).pausedAction;
  if (!pausedAction || typeof pausedAction !== 'object') {
    return null;
  }
  const record = pausedAction as Record<string, unknown>;
  if (record.type === 'manual') return null;
  const status = typeof record.status === 'string' ? record.status.trim().toLowerCase() : '';
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  return id && status === 'pending' ? id : null;
};

const getSummaryPreview = (summary: P1ChatConversationSummary): string => {
  const context =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? (summary.sessionContext as Record<string, unknown>)
      : null;
  const latest =
    typeof context?.recentPreviewLatestMessage === 'string'
      ? context.recentPreviewLatestMessage.trim()
      : '';
  const first =
    typeof context?.recentPreviewFirstMessage === 'string'
      ? context.recentPreviewFirstMessage.trim()
      : '';
  return latest || first || summary.preview?.trim() || '';
};

const getPreviewFrameSrc = (
  summary: P1ChatConversationSummary,
  conversation?: SessionConversation
): string | undefined => {
  const context = getSummaryContext(summary);
  const task = asRecord(context?.task);
  const framePath =
    resolveTaskRecordProofPath(task) ??
    resolveTaskRecordProofPath(context) ??
    resolvePreviewFramePathFromToolExecutions(conversation?.toolExecutions);
  if (!isRenderablePreviewFramePath(framePath)) {
    return undefined;
  }
  return (
    resolveSessionAssetSrc([framePath], {
      hostFileContext: {
        employeeId: conversation?.employeeId ?? summary.employeeId,
        sessionId: getChatSessionId(summary),
      },
    }) ?? framePath
  );
};

export const getTaskTriggerTags = (summary: P1ChatConversationSummary): string[] => {
  const context = getSummaryContext(summary);
  const taskRecord =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  const triggerSource = Array.isArray(context?.trigger)
    ? context.trigger
    : Array.isArray(taskRecord?.trigger)
      ? taskRecord.trigger
      : [];
  if (triggerSource.length === 0) {
    return isOnDemandTaskSummary(summary) ? ['On demand'] : [];
  }

  const tags = new Set<string>();
  for (const trigger of triggerSource) {
    if (!trigger || typeof trigger !== 'object') {
      continue;
    }
    const record = trigger as Record<string, unknown>;
    const type = typeof record.type === 'string' ? record.type.trim().toLowerCase() : '';
    if (type === 'email') {
      tags.add('Email based');
      continue;
    }
    if (type === 'webhook') {
      tags.add('Webhook');
      continue;
    }
    if (type === 'time') {
      const cronExpression =
        typeof record.cronExpression === 'string' ? record.cronExpression.trim() : '';
      const frequency =
        typeof record.frequency === 'string' ? record.frequency.trim().toLowerCase() : '';
      if (cronExpression || frequency === 'custom') {
        tags.add('Cron');
      } else if (frequency === 'hourly') {
        tags.add('Hourly');
      } else if (frequency === 'daily') {
        tags.add('Daily');
      } else if (frequency === 'weekly') {
        tags.add('Weekly');
      } else if (frequency === 'monthly') {
        tags.add('Monthly');
      } else if (frequency === 'once') {
        tags.add('Scheduled');
      }
    }
  }

  return Array.from(tags);
};

export const buildTaskIssueKeyMap = (
  summaries: P1ChatConversationSummary[],
  issuePrefix: string
): Map<string, string> => {
  const sorted = [...summaries].sort((a, b) => getLastActivityMs(a) - getLastActivityMs(b));
  return new Map(
    sorted.map((summary, index) => [
      summary.id,
      getSummaryTicketId(summary) ?? `${issuePrefix}-${index + 1}`,
    ])
  );
};

const formatTaskReferences = (
  taskIds: string[],
  issueKeyBySummaryId: Map<string, string>
): string[] => taskIds.map(taskId => issueKeyBySummaryId.get(taskId) ?? taskId);

const buildColumns = (
  summaries: P1ChatConversationSummary[],
  issueKeyBySummaryId: Map<string, string>,
  dependencySummaries: P1ChatConversationSummary[] = summaries,
  sortModes: Partial<Record<TaskBoardColumnId, TaskColumnSortMode>> = {},
  conversations: Record<string, SessionConversation> = {}
): TaskBoardColumn[] => {
  const sorted = [...summaries].sort((a, b) => getLastActivityMs(b) - getLastActivityMs(a));
  const notStarted: P1ChatConversationSummary[] = [];
  const inProgress: P1ChatConversationSummary[] = [];
  const blocked: P1ChatConversationSummary[] = [];
  const readyForReview: P1ChatConversationSummary[] = [];
  const completed: P1ChatConversationSummary[] = [];
  const cancelled: P1ChatConversationSummary[] = [];

  for (const summary of sorted) {
    const conversation = conversations[getChatSessionId(summary)] ?? conversations[summary.id];
    const statusBucket = getTaskStatusBucket(summary, {
      summaries: dependencySummaries,
      issueKeyBySummaryId,
      conversationContext: asRecord(conversation?.sessionContext),
    });
    switch (statusBucket) {
      case 'draft':
        notStarted.push(summary);
        break;
      case 'paused':
        blocked.push(summary);
        break;
      case 'ready_for_review':
        readyForReview.push(summary);
        break;
      case 'completed':
        completed.push(summary);
        break;
      case 'cancelled':
        cancelled.push(summary);
        break;
      case 'active':
      default:
        inProgress.push(summary);
        break;
    }
  }

  const sortItems = (
    items: P1ChatConversationSummary[],
    columnId: TaskBoardColumnId
  ): P1ChatConversationSummary[] => {
    const mode = sortModes[columnId] ?? DEFAULT_COLUMN_SORT_MODE;
    return [...items].sort((a, b) => {
      if (mode === 'title-asc') {
        return (a.title || a.id).localeCompare(b.title || b.id);
      }
      const aActivity = getLastActivityMs(a);
      const bActivity = getLastActivityMs(b);
      if (aActivity !== bActivity) {
        return mode === 'updated-asc' ? aActivity - bActivity : bActivity - aActivity;
      }
      return getCreatedMs(b) - getCreatedMs(a);
    });
  };

  const columns: TaskBoardColumn[] = [
    {
      id: 'draft',
      title: 'Backlog',
      icon: <Clock3 className="h-4 w-4" />,
      items: sortItems(notStarted, 'draft'),
    },
    {
      id: 'active',
      title: 'In Progress',
      icon: <Loader2 className="h-4 w-4" />,
      items: sortItems(inProgress, 'active'),
    },
    {
      id: 'paused',
      title: 'Needs attention',
      icon: <AlertCircle className="h-4 w-4" />,
      items: sortItems(blocked, 'paused'),
    },
    {
      id: 'ready_for_review',
      title: 'Ready for review',
      icon: <ListChecks className="h-4 w-4" />,
      items: sortItems(readyForReview, 'ready_for_review'),
    },
    {
      id: 'completed',
      title: 'Completed',
      icon: <CircleDot className="h-4 w-4" />,
      items: sortItems(completed, 'completed'),
    },
    {
      id: 'cancelled',
      title: 'Cancelled',
      icon: <CircleX className="h-4 w-4" />,
      items: sortItems(cancelled, 'cancelled'),
    },
  ];
  return columns;
};

export function TaskBoardPanel({
  issuePrefix = 'TASK',
  agentName = 'Aglit AI',
  focusedTaskId,
  onTaskClick,
  onTaskSettings,
  summaries: summariesOverride,
  dependencySummaries: dependencySummariesOverride,
  issueKeyBySummaryId: providedIssueKeyBySummaryId,
  visibleColumnIds,
  compactCards = false,
  parentTaskLabels,
  assigneeNames,
  onOpenParentTask,
  searchQuery = '',
  showHeader = true,
  showActions = true,
  hydrateConversations = true,
  boardHref,
  listHref,
  onViewChange,
  onTasksChanged,
  onRunTask,
  onMoveTask,
  runningTaskId,
  loading = false,
}: TaskBoardPanelProps) {
  const taskAgentName = agentName.trim() || 'Aglit AI';
  const storeSummaries = useSessionHistoryStore(state => state.summaries);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const conversations = useSessionConversationStore(state => state.conversations);
  const clearPausedAction = useSessionStreamingStore(state => state.clearPausedAction);
  const { success: showSuccess, error: showError } = useToast();
  const [approvingId, setApprovingId] = React.useState<string | null>(null);
  const [openColumnMenuId, setOpenColumnMenuId] = React.useState<TaskBoardColumnId | null>(null);
  const [columnSortModes, setColumnSortModes] = React.useState<
    Partial<Record<TaskBoardColumnId, TaskColumnSortMode>>
  >({});
  const [columnActionState, setColumnActionState] = React.useState<{
    columnId: TaskBoardColumnId;
    action: 'approve' | 'stop' | 'delete';
  } | null>(null);
  const sourceSummaries = summariesOverride ?? storeSummaries;
  const issueKeyBySummaryId = React.useMemo(
    () => providedIssueKeyBySummaryId ?? buildTaskIssueKeyMap(sourceSummaries, issuePrefix),
    [issuePrefix, providedIssueKeyBySummaryId, sourceSummaries]
  );
  const summaries = React.useMemo(
    () => searchQuery.trim()
      ? sourceSummaries.filter(summary =>
          summaryMatchesTaskSearch(summary, searchQuery, issueKeyBySummaryId.get(summary.id))
        )
      : sourceSummaries,
    [issueKeyBySummaryId, searchQuery, sourceSummaries]
  );
  const dependencySummaries = dependencySummariesOverride ?? summaries;
  const [pendingMove, setPendingMove] = React.useState<{
    summary: P1ChatConversationSummary;
    destination: TaskBoardColumnId;
  } | null>(null);
  const derivedColumns = buildColumns(
    summaries,
    issueKeyBySummaryId,
    dependencySummaries,
    columnSortModes,
    conversations
  );
  const columns = pendingMove ? derivedColumns.map(column => {
    const remaining = column.items.filter(summary => summary.id !== pendingMove.summary.id);
    return {
      ...column,
      items: column.id === pendingMove.destination ? [pendingMove.summary, ...remaining] : remaining,
    };
  }) : derivedColumns;
  const showRefreshStatus = loading;
  const refreshStatusLabel = 'Loading tasks';
  const visibleColumnIdSet = React.useMemo(
    () => (visibleColumnIds ? new Set(visibleColumnIds) : null),
    [visibleColumnIds]
  );
  const visibleColumns = React.useMemo(
    () =>
      columns.filter(
        column =>
          !visibleColumnIdSet || visibleColumnIdSet.has(column.id)
      ),
    [columns, visibleColumnIdSet]
  );
  const boardScrollRef = React.useRef<HTMLDivElement>(null);
  const draggedTask = React.useRef<{ summary: P1ChatConversationSummary; source: TaskStatusBucket } | null>(null);
  const movingTask = React.useRef(false);
  const [dropTarget, setDropTarget] = React.useState<TaskBoardColumnId | null>(null);
  // Phones show one column at a time, picked from a row of column chips.
  const [isPhone, setIsPhone] = React.useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_BOARD_QUERY).matches
  );
  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(PHONE_BOARD_QUERY);
    const update = () => setIsPhone(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const [activeMobileColumnId, setActiveMobileColumnId] = React.useState<TaskBoardColumnId>('active');
  React.useEffect(() => {
    if (visibleColumns.length === 0 || visibleColumns.some(column => column.id === activeMobileColumnId)) return;
    setActiveMobileColumnId(visibleColumns[0].id);
  }, [activeMobileColumnId, visibleColumns]);
  const shownColumns = isPhone
    ? visibleColumns.filter(column => column.id === activeMobileColumnId)
    : visibleColumns;
  // Touch: hold a card to pick the column to move it to.
  const [moveSheet, setMoveSheet] = React.useState<{ summary: P1ChatConversationSummary; source: TaskStatusBucket } | null>(null);
  const longPress = React.useRef<{ timer: number; x: number; y: number } | null>(null);
  const suppressClick = React.useRef(false);
  const moveMenuAnchor = React.useRef<HTMLElement | null>(null);
  const cancelLongPress = React.useCallback(() => {
    if (longPress.current) window.clearTimeout(longPress.current.timer);
    longPress.current = null;
  }, []);
  React.useEffect(() => cancelLongPress, [cancelLongPress]);
  const moveTask = React.useCallback(
    (summary: P1ChatConversationSummary, source: TaskStatusBucket, destination: TaskBoardColumnId) => {
      if (!onMoveTask || movingTask.current || source === destination) return;
      movingTask.current = true;
      setPendingMove({ summary, destination });
      void Promise.resolve()
        .then(() => onMoveTask(summary, source, destination))
        .catch(error => showError(error instanceof Error ? error.message : 'Unable to move task.'))
        .finally(() => {
          setPendingMove(null);
          movingTask.current = false;
        });
    },
    [onMoveTask, showError]
  );
  React.useEffect(() => {
    if (!hydrateConversations) return;
    if (getRemoteRuntime().enabled && !isRemoteAccessAuthReady()) {
      return;
    }
    void loadRecentConversations(TASK_BOARD_RICH_CONVERSATION_LIMIT, undefined, 0, { force: true });
  }, [loadRecentConversations, hydrateConversations]);

  const cycleColumnSortMode = React.useCallback((columnId: TaskBoardColumnId) => {
    setColumnSortModes(current => {
      const currentMode = current[columnId] ?? DEFAULT_COLUMN_SORT_MODE;
      const currentIndex = SORT_MODE_SEQUENCE.indexOf(currentMode);
      const nextMode = SORT_MODE_SEQUENCE[(currentIndex + 1) % SORT_MODE_SEQUENCE.length];
      return {
        ...current,
        [columnId]: nextMode,
      };
    });
  }, []);

  const handleApproveTask = React.useCallback(
    async (event: React.MouseEvent, summary: P1ChatConversationSummary) => {
      event.preventDefault();
      event.stopPropagation();
      const toolExecutionId = getPendingApprovalId(summary);
      if (!toolExecutionId || approvingId) {
        return;
      }
      setApprovingId(toolExecutionId);
      try {
        const result = await approvePendingToolRequest({
          toolExecutionId,
          employeeId: summary.employeeId,
          sessionId: summary.id,
        });
        if (!result.success || result.isError) {
          throw new Error(result.error || 'Approval failed');
        }
        clearPausedAction(summary.id);
        await loadRecentConversations(TASK_BOARD_RICH_CONVERSATION_LIMIT, undefined, 0, {
          force: true,
        });
        showSuccess('Approved.');
      } catch (error) {
        console.error('[TaskBoardPanel] Failed to approve task card action', error);
        showError('Unable to approve. Please try again.');
      } finally {
        setApprovingId(null);
      }
    },
    [approvingId, clearPausedAction, loadRecentConversations, showError, showSuccess]
  );

  const refreshTasksBoard = React.useCallback(async () => {
    await Promise.allSettled([
      loadRecentConversations(TASK_BOARD_RICH_CONVERSATION_LIMIT, undefined, 0, { force: true }),
      Promise.resolve(onTasksChanged?.()),
    ]);
  }, [loadRecentConversations, onTasksChanged]);

  const approveColumnTasks = React.useCallback(
    async (column: TaskBoardColumn) => {
      const sessionIds = Array.from(new Set(column.items.map(getChatSessionId).filter(Boolean)));
      if (sessionIds.length === 0 || columnActionState) {
        return;
      }
      setColumnActionState({ columnId: column.id, action: 'approve' });
      setOpenColumnMenuId(null);
      try {
        const results = await Promise.allSettled(
          sessionIds.map(sessionId =>
            executeTool({
              toolName: 'p1_approvals',
              args: {
                action: 'approve_all',
                sessionId,
                skipTouchId: true,
                reason: `approve all pending tools in ${column.title} from Console`,
              },
              x_aglit_ai_tool_reason: 'Approve all pending task column tools from Console',
            })
          )
        );
        const failed = results.filter(
          result =>
            result.status === 'rejected' ||
            (result.status === 'fulfilled' &&
              (!result.value ||
                typeof result.value !== 'object' ||
                (result.value as { success?: boolean }).success === false))
        );
        await refreshTasksBoard();
        if (failed.length > 0) {
          showError(`Approved some sessions, but ${failed.length} failed.`);
          return;
        }
        showSuccess(`Approved pending tools for ${sessionIds.length} session(s).`);
      } catch (error) {
        console.error('[TaskBoardPanel] Failed to approve column tasks', error);
        showError('Unable to approve tasks. Please try again.');
      } finally {
        setColumnActionState(null);
      }
    },
    [columnActionState, refreshTasksBoard, showError, showSuccess]
  );

  const stopColumnTasks = React.useCallback(
    async (column: TaskBoardColumn) => {
      const count = column.items.length;
      if (count === 0 || columnActionState) {
        return;
      }
      const confirmed = window.confirm(
        `Stop ${count} ${count === 1 ? 'task' : 'tasks'} in ${column.title}?`
      );
      if (!confirmed) {
        return;
      }

      setColumnActionState({ columnId: column.id, action: 'stop' });
      setOpenColumnMenuId(null);
      try {
        const operations: Promise<unknown>[] = [];
        const taskIds = new Set<string>();
        const sessionIds = new Set<string>();
        for (const summary of column.items) {
          const taskId = getTaskActionId(summary);
          if (taskId && !taskIds.has(taskId)) {
            taskIds.add(taskId);
            operations.push(
              executeTool({
                toolName: 'p1_task',
                args: { action: 'cancel', taskId },
                x_aglit_ai_tool_reason: 'Stop task column tasks from Console',
              })
            );
          }

          const sessionId = getChatSessionId(summary);
          if (sessionId && !sessionIds.has(sessionId)) {
            sessionIds.add(sessionId);
            operations.push(
              executeTool({
                toolName: 'p1_system',
                args: { action: 'stop_session', sessionId },
                employeeId: summary.employeeId?.trim() || undefined,
                x_aglit_ai_tool_reason: 'Stop task column sessions from Console',
              })
            );
          }
        }

        const results = await Promise.allSettled(operations);
        const failed = results.filter(
          result =>
            result.status === 'rejected' ||
            (result.status === 'fulfilled' &&
              (!result.value ||
                typeof result.value !== 'object' ||
                (result.value as { success?: boolean }).success === false))
        );
        await refreshTasksBoard();
        if (failed.length > 0) {
          showError(`Stopped some tasks, but ${failed.length} action failed.`);
          return;
        }
        showSuccess(`Stopped ${count} ${count === 1 ? 'task' : 'tasks'}.`);
      } catch (error) {
        console.error('[TaskBoardPanel] Failed to stop column tasks', error);
        showError('Unable to stop tasks. Please try again.');
      } finally {
        setColumnActionState(null);
      }
    },
    [columnActionState, refreshTasksBoard, showError, showSuccess]
  );

  const deleteColumnTasks = React.useCallback(
    async (column: TaskBoardColumn) => {
      const taskIds = Array.from(
        new Set(column.items.map(summary => getTaskActionId(summary)).filter(Boolean))
      ) as string[];
      if (taskIds.length === 0 || columnActionState) {
        return;
      }
      const confirmed = window.confirm(
        `Delete ${taskIds.length} ${taskIds.length === 1 ? 'task' : 'tasks'} from ${column.title}? This cannot be undone.`
      );
      if (!confirmed) {
        return;
      }

      setColumnActionState({ columnId: column.id, action: 'delete' });
      setOpenColumnMenuId(null);
      try {
        const results = await Promise.allSettled(
          taskIds.map(taskId =>
            executeTool({
              toolName: 'p1_task',
              args: { action: 'delete', taskId },
              x_aglit_ai_tool_reason: 'Delete task column tasks from Console',
            })
          )
        );
        const failed = results.filter(
          result =>
            result.status === 'rejected' ||
            (result.status === 'fulfilled' &&
              (!result.value ||
                typeof result.value !== 'object' ||
                (result.value as { success?: boolean }).success === false))
        );
        await refreshTasksBoard();
        if (failed.length > 0) {
          showError(`Deleted some tasks, but ${failed.length} failed.`);
          return;
        }
        showSuccess(`Deleted ${taskIds.length} ${taskIds.length === 1 ? 'task' : 'tasks'}.`);
      } catch (error) {
        console.error('[TaskBoardPanel] Failed to delete column tasks', error);
        showError('Unable to delete tasks. Please try again.');
      } finally {
        setColumnActionState(null);
      }
    },
    [columnActionState, refreshTasksBoard, showError, showSuccess]
  );

  return (
    <div
      className={`flex min-w-0 max-w-full flex-col bg-transparent text-neutral-950 ${compactCards ? 'overflow-visible' : 'h-full min-h-0 overflow-hidden'}`}
    >
      {showHeader ? (
        <div className="flex shrink-0 flex-wrap items-end justify-between gap-4 pb-5">
          <div>
            <h1 className="text-[28px] font-semibold leading-8 text-neutral-950">Tasks</h1>
            <p className="mt-1 text-[15px] font-medium leading-6 text-slate-700">
              Track work across {taskAgentName}. Review backlog, active work, and completed proof.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50"
              aria-label="Previous week"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-semibold text-neutral-900 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50"
            >
              <span>This week</span>
            </button>
            <button
              type="button"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50"
              aria-label="Next week"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <span className="px-2 text-sm font-medium text-slate-500">May 12 - May 18, 2025</span>
            <button
              type="button"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50"
              aria-label="Search tasks"
            >
              <Search className="h-4 w-4" />
            </button>
            <button
              type="button"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50"
              aria-label="Filter tasks"
            >
              <Filter className="h-4 w-4" />
            </button>
            <a
              href={boardHref ?? '#'}
              onClick={event => {
                if (
                  !onViewChange ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                onViewChange('board');
              }}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-neutral-950 text-white shadow-sm"
              aria-label="Board view"
            >
              <Grid3X3 className="h-4 w-4" />
            </a>
            <a
              href={listHref ?? '#'}
              onClick={event => {
                if (
                  !onViewChange ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                event.preventDefault();
                onViewChange('list');
              }}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50"
              aria-label="List view"
            >
              <ListFilter className="h-4 w-4" />
            </a>
            <button
              type="button"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50"
              aria-label="Terminal"
            >
              <Terminal className="h-4 w-4" />
            </button>
            <button
              type="button"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50"
              aria-label="More actions"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}
      {showRefreshStatus ? (
        <div className="mb-3 flex h-9 shrink-0 items-center gap-2 rounded-lg border border-neutral-200 bg-white/95 px-3 text-xs font-semibold text-neutral-500 shadow-sm backdrop-blur">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>{refreshStatusLabel}</span>
        </div>
      ) : null}
      {isPhone && visibleColumns.length > 0 ? (
        <div className="aglit-task-column-chips mb-3 flex shrink-0 gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Task columns">
          {visibleColumns.map(column => {
            const selected = column.id === activeMobileColumnId;
            return (
              <button
                key={column.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveMobileColumnId(column.id)}
                className={`inline-flex h-9 shrink-0 items-center gap-2 rounded-full border px-3 text-xs font-semibold transition ${
                  selected ? 'border-neutral-950 bg-neutral-950 text-white' : 'border-neutral-200 bg-white text-neutral-700'
                }`}
              >
                <span>{column.title}</span>
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${selected ? 'bg-white/16 text-white' : 'bg-neutral-100 text-neutral-500'}`}>
                  {column.items.length}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <HorizontalScrollbar target={boardScrollRef} label="Scroll task columns" />
      )}
      <div
        ref={boardScrollRef}
        className={`min-w-0 ${isPhone ? '' : 'overflow-x-auto'} ${compactCards ? '' : 'min-h-0 flex-1'}`}
      >
      <div className={`flex ${isPhone ? 'w-full' : 'w-max min-w-full gap-5'} pb-2 ${compactCards ? '' : 'h-full min-h-[220px]'}`}>
        {visibleColumns.length === 0 ? (
          <div className="flex h-32 flex-1 items-center justify-center rounded-lg border border-dashed border-neutral-200 bg-white text-sm text-neutral-400">
            No columns selected
          </div>
        ) : null}
        {shownColumns.map(column => (
          <section
            key={column.id}
            onDragOver={event => {
              if (!draggedTask.current || draggedTask.current.source === column.id) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              if (dropTarget !== column.id) setDropTarget(column.id);
            }}
            onDragLeave={event => {
              if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
              setDropTarget(current => current === column.id ? null : current);
            }}
            onDrop={event => {
              const task = draggedTask.current;
              if (!task) return;
              event.preventDefault();
              draggedTask.current = null;
              setDropTarget(null);
              moveTask(task.summary, task.source, column.id);
            }}
            data-drop-target={dropTarget === column.id ? 'true' : undefined}
            className={`flex min-h-0 ${isPhone ? 'w-full' : 'w-[min(20rem,85vw)]'} shrink-0 flex-col rounded-lg border ${dropTarget === column.id ? 'border-neutral-500 bg-neutral-100 ring-1 ring-neutral-400' : 'border-neutral-200 bg-white/82'} shadow-[0_18px_70px_-50px_rgba(15,23,42,0.44)]`}
          >
            <div className="relative flex h-14 shrink-0 items-center gap-2 border-b border-neutral-100 px-4 text-sm font-semibold text-neutral-900">
              <span className="text-neutral-500">{column.icon}</span>
              <span className="min-w-0 truncate">{column.title}</span>
              <span className="ml-auto rounded-full bg-white px-2 py-0.5 text-xs text-neutral-500 ring-1 ring-neutral-200">
                {column.items.length}
              </span>
              <button
                type="button"
                onClick={event => {
                  event.preventDefault();
                  event.stopPropagation();
                  cycleColumnSortMode(column.id);
                }}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700"
                aria-label={`${column.title} sort: ${SORT_MODE_LABELS[columnSortModes[column.id] ?? DEFAULT_COLUMN_SORT_MODE]}`}
                title={`Sort: ${SORT_MODE_LABELS[columnSortModes[column.id] ?? DEFAULT_COLUMN_SORT_MODE]}`}
              >
                {(columnSortModes[column.id] ?? DEFAULT_COLUMN_SORT_MODE) === 'updated-asc' ? (
                  <ArrowUpWideNarrow className="h-3.5 w-3.5" />
                ) : (columnSortModes[column.id] ?? DEFAULT_COLUMN_SORT_MODE) === 'title-asc' ? (
                  <ArrowDownAZ className="h-3.5 w-3.5" />
                ) : (
                  <ArrowDownWideNarrow className="h-3.5 w-3.5" />
                )}
              </button>
              {showActions ? (
                <button
                  type="button"
                  onClick={event => {
                    event.preventDefault();
                    event.stopPropagation();
                    setOpenColumnMenuId(current => (current === column.id ? null : column.id));
                  }}
                  disabled={columnActionState != null}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 disabled:cursor-wait disabled:opacity-50"
                  aria-label={`${column.title} settings`}
                  aria-expanded={openColumnMenuId === column.id}
                >
                  {columnActionState?.columnId === column.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Settings2 className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : null}
              {showActions && openColumnMenuId === column.id ? (
                <div className="absolute right-3 top-11 z-20 w-44 overflow-hidden rounded-lg border border-neutral-200 bg-white py-1 text-left shadow-xl">
                  <button
                    type="button"
                    onClick={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      void approveColumnTasks(column);
                    }}
                    disabled={column.items.length === 0 || columnActionState != null}
                    className="flex w-full items-center gap-2 px-3 py-2 text-xs font-semibold text-neutral-700 transition hover:bg-neutral-50 disabled:cursor-not-allowed disabled:text-neutral-300"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Approve all</span>
                  </button>
                  <button
                    type="button"
                    onClick={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      void stopColumnTasks(column);
                    }}
                    disabled={column.items.length === 0 || columnActionState != null}
                    className="flex w-full items-center gap-2 px-3 py-2 text-xs font-semibold text-neutral-700 transition hover:bg-neutral-50 disabled:cursor-not-allowed disabled:text-neutral-300"
                  >
                    <Square className="h-3.5 w-3.5" />
                    <span>Stop tasks</span>
                  </button>
                  <button
                    type="button"
                    onClick={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      void deleteColumnTasks(column);
                    }}
                    disabled={column.items.length === 0 || columnActionState != null}
                    className="flex w-full items-center gap-2 px-3 py-2 text-xs font-semibold text-red-600 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:text-neutral-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete tasks</span>
                  </button>
                </div>
              ) : null}
            </div>
            <div className="flex min-h-0 flex-1 flex-col">
              <div
                className={`space-y-3 p-3 ${compactCards ? '' : 'min-h-0 flex-1 overflow-y-auto'}`}
              >
                {column.items.length === 0 ? (
                  <div className="flex h-24 items-center justify-center gap-2 rounded-md border border-dashed border-neutral-200 bg-white text-xs text-neutral-400">
                    {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    <span>{loading ? 'Loading' : 'Empty'}</span>
                  </div>
                ) : (
                  <VirtualList items={column.items} estimatedHeight={compactCards ? 220 : 300} gap={12}
                    itemKey={summary => summary.id}>
                  {summary => {
                    const conversation =
                      conversations[getChatSessionId(summary)] ?? conversations[summary.id];
                    const previewParts = getTaskCardPreviewParts(summary, conversation);
                    const { agentUpdate, latestKind, latestIsReasoning } = previewParts;
                    const displayTitle = getTaskCardTitle(summary, previewParts);
                    const fallbackPreview = getSummaryPreview(summary);
                    const blockedReason =
                      column.id === 'paused'
                        ? getBlockedReason(summary)
                        : column.id === 'active'
                          ? getTaskWaitingReason(summary)
                          : null;
                    const pendingApprovalId =
                      column.id === 'paused' ? getPendingApprovalId(summary) : null;
                    const previewFrameSrc = getPreviewFrameSrc(summary, conversation);
                    const issueKey = issueKeyBySummaryId.get(summary.id) ?? `${issuePrefix}-?`;
                    const blockedByTaskIds = formatTaskReferences(
                      getTaskDependencyIds(summary),
                      issueKeyBySummaryId
                    );
                    const isFocusedTask = isTaskSummaryFocused(summary, focusedTaskId);
                    const cancellationTag = getTaskCancellationTag(summary);
                    const triggerTags = getTaskTriggerTags(summary);
                    if (cancellationTag) triggerTags.unshift(cancellationTag);
                    const attentionBadge = column.id === 'paused' ? getBoardAttentionBadge(summary) : null;
                    const requesterEmail = getRequesterEmail(summary);
                    const taskActionId = getTaskActionId(summary);
                    const lastAgentUpdateLabel = formatRelativeTimestamp(
                      getTaskLastAgentUpdateMs(summary, conversation),
                      'No agent update'
                    );
                    const canRunTask = Boolean(onRunTask && taskActionId && column.id === 'draft');
                    const canMoveTask = Boolean(showActions && onMoveTask && taskActionId && column.id !== 'cancelled');
                    const isRunningTask =
                      isTaskRunActive(summary) ||
                      Boolean(taskActionId && runningTaskId === taskActionId);
                    return (
                      <div
                        key={summary.id}
                        role="button"
                        tabIndex={0}
                        draggable={canMoveTask && !isPhone}
                        onPointerDown={event => {
                          cancelLongPress();
                          // The one-column layout has no drag targets, so a mouse or trackpad
                          // in a narrow window holds (or right-clicks) a card to move it too.
                          if (!canMoveTask || movingTask.current || (event.pointerType !== 'touch' && (!isPhone || event.button !== 0))) return;
                          const target = event.target;
                          if (target instanceof Element && target.closest('button, a, input') && target.closest('button, a, input') !== event.currentTarget) return;
                          const source = column.id;
                          const card = event.currentTarget;
                          longPress.current = {
                            x: event.clientX,
                            y: event.clientY,
                            timer: window.setTimeout(() => {
                              longPress.current = null;
                              suppressClick.current = true;
                              moveMenuAnchor.current = card;
                              playHaptic('selection');
                              setMoveSheet({ summary, source });
                            }, LONG_PRESS_MS),
                          };
                        }}
                        onPointerMove={event => {
                          const press = longPress.current;
                          if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_SLOP_PX) cancelLongPress();
                        }}
                        onPointerUp={cancelLongPress}
                        onPointerCancel={cancelLongPress}
                        onContextMenu={event => {
                          if (canMoveTask && (longPress.current || suppressClick.current || moveSheet)) { event.preventDefault(); return; }
                          const target = event.target;
                          if (!canMoveTask || !isPhone || movingTask.current ||
                            (target instanceof Element && target.closest('button, a, input') && target.closest('button, a, input') !== event.currentTarget)) return;
                          event.preventDefault();
                          moveMenuAnchor.current = event.currentTarget;
                          setMoveSheet({ summary, source: column.id });
                        }}
                        style={isPhone || canMoveTask ? {
                          userSelect: 'none',
                          WebkitUserSelect: 'none',
                          WebkitTouchCallout: 'none',
                        } : undefined}
                        onDragStart={event => {
                          const target = event.target;
                          if (!canMoveTask || !taskActionId || movingTask.current ||
                            (target instanceof Element && target.closest('button, a, input, [draggable="true"]') !== event.currentTarget)) {
                            event.preventDefault();
                            return;
                          }
                          draggedTask.current = { summary, source: column.id };
                          event.dataTransfer.effectAllowed = 'move';
                          event.dataTransfer.setData('application/x-aglit-task', taskActionId);
                        }}
                        onDragEnd={() => {
                          draggedTask.current = null;
                          setDropTarget(null);
                        }}
                        onClick={() => {
                          if (suppressClick.current) {
                            suppressClick.current = false;
                            return;
                          }
                          onTaskClick?.(summary);
                        }}
                        onKeyDown={event => {
                          if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                            event.preventDefault();
                            onTaskClick?.(summary);
                          }
                        }}
                        data-focused-task={isFocusedTask ? 'true' : undefined}
                        className={`block w-full rounded-lg border bg-white ${compactCards ? 'p-3' : 'p-4'} ${canMoveTask ? 'cursor-grab active:cursor-grabbing' : ''} text-left shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20 ${
                          isFocusedTask
                            ? 'border-cyan-400 ring-2 ring-cyan-200'
                            : 'border-neutral-200'
                        }`}
                      >
                        <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span>{issueKey}</span>
                            {attentionBadge ? (
                              <span
                                data-task-attention-reason={attentionBadge.reason}
                                title={attentionBadge.label}
                                className="min-w-0 truncate rounded-full bg-neutral-100 px-1.5 text-[10px] font-medium normal-case leading-none tracking-normal text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200"
                              >
                                {attentionBadge.label}
                              </span>
                            ) : null}
                          </span>
                          {compactCards ? (
                            <TaskAssigneeAvatar
                              name={getTaskAssigneeName(summary, assigneeNames)}
                            />
                          ) : (
                            <span>{formatRelativeActivity(summary)}</span>
                          )}
                        </div>
                        <div className="flex min-w-0 items-center gap-2">
                          <div
                            className={`min-w-0 flex-1 break-words text-sm font-medium text-neutral-950 ${compactCards ? 'line-clamp-3' : 'truncate'}`}
                            title={displayTitle}
                          >
                            {displayTitle}
                          </div>
                          {canRunTask ? (
                            <button
                              type="button"
                              onClick={event => {
                                event.preventDefault();
                                event.stopPropagation();
                                onRunTask?.(summary);
                              }}
                              disabled={isRunningTask}
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 disabled:cursor-wait disabled:opacity-60"
                              aria-label={`Run ${displayTitle}`}
                            >
                              {isRunningTask ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Play className="h-3.5 w-3.5" />
                              )}
                            </button>
                          ) : null}
                          {onTaskSettings && taskActionId ? (
                            <button
                              type="button"
                              aria-label={`Task settings for ${displayTitle}`}
                              title="Task settings"
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50"
                              onClick={event => {
                                event.stopPropagation();
                                onTaskSettings(summary);
                              }}
                            >
                              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                        {!compactCards && (isRunningTask || triggerTags.length > 0) ? (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {isRunningTask ? (
                              <span className="inline-flex h-5 items-center gap-1 rounded-full border border-cyan-200 bg-cyan-50 px-2 text-[10px] font-semibold uppercase tracking-wide text-cyan-700">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                Running
                              </span>
                            ) : null}
                            {triggerTags.map(tag => (
                              <span
                                key={tag}
                                className="inline-flex h-5 items-center rounded-full border border-neutral-200 bg-neutral-50 px-2 text-[10px] font-semibold uppercase tracking-wide text-neutral-500"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        {!compactCards ? <TaskCardDetails summary={summary} /> : null}
                        <TaskCompactMetadata
                          summary={summary}
                          conversation={conversation}
                          progressLoading={loading}
                          requesterEmail={requesterEmail ?? undefined}
                          showStatus={compactCards}
                          showUsage="cost"
                          onOpenParentTask={onOpenParentTask}
                          parentTaskLabels={parentTaskLabels}
                        />
                        {!compactCards && blockedReason ? (
                          <div
                            className={`mt-2 rounded-md border px-2 py-1.5 text-xs leading-5 ${
                              column.id === 'active'
                                ? 'border-neutral-200 bg-neutral-50 text-neutral-600'
                                : 'border-red-100 bg-red-50 text-red-700'
                            }`}
                          >
                            <div className="flex items-start gap-1.5">
                              {column.id === 'active' ? (
                                <Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              ) : (
                                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              )}
                              <span className="line-clamp-3">{blockedReason}</span>
                            </div>
                            {showActions && pendingApprovalId ? (
                              <button
                                type="button"
                                onClick={event => handleApproveTask(event, summary)}
                                disabled={approvingId === pendingApprovalId}
                                className="mt-2 h-7 rounded-md bg-red-900 px-2 text-xs font-semibold text-white transition hover:bg-red-800 disabled:cursor-wait disabled:opacity-70"
                              >
                                {approvingId === pendingApprovalId ? 'Approving' : 'Approve'}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                        {!compactCards && blockedByTaskIds.length > 0 ? (
                          <div className="mt-2 text-[11px] font-medium text-neutral-500">
                            Waiting on {blockedByTaskIds.join(', ')}
                          </div>
                        ) : null}
                        {!compactCards && (previewFrameSrc || agentUpdate || fallbackPreview) ? (
                          <div className="mt-2 rounded-md border border-neutral-200 bg-neutral-50 p-1.5">
                            {!compactCards && previewFrameSrc ? (
                              <div className="aspect-[16/9] w-full overflow-hidden rounded border border-neutral-200 bg-neutral-100">
                                <SecureImage
                                  src={previewFrameSrc}
                                  alt={`${issueKey} proof frame`}
                                  className="h-full w-full object-cover object-center"
                                  loading="lazy"
                                  decoding="async"
                                />
                              </div>
                            ) : null}
                            <div
                              className={`${!compactCards && previewFrameSrc ? 'mt-1.5' : ''} min-w-0`}
                            >
                              <div className="flex items-start gap-1.5">
                                <Bot className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-400" />
                                <div
                                  className={`line-clamp-3 min-w-0 text-xs leading-5 text-neutral-600 ${
                                    latestIsReasoning ||
                                    latestKind === 'thought' ||
                                    latestKind === 'reason' ||
                                    latestKind === 'reasoning'
                                      ? 'italic'
                                      : ''
                                  }`}
                                >
                                  {agentUpdate || fallbackPreview}
                                </div>
                              </div>
                            </div>
                          </div>
                        ) : null}
                        {!compactCards ? (
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] font-medium text-neutral-400">
                            <span className="ml-auto flex min-w-0 flex-wrap justify-end gap-x-1 text-right leading-4">
                              {lastAgentUpdateLabel === 'No agent update' ? (
                                lastAgentUpdateLabel
                              ) : (
                                <>
                                  <span>Updated</span>
                                  <span>{lastAgentUpdateLabel}</span>
                                </>
                              )}
                            </span>
                          </div>
                        ) : null}
                      </div>
                    );
                  }}
                  </VirtualList>
                )}
              </div>
            </div>
          </section>
        ))}
      </div>
      </div>
      <AnchoredMenu
        isOpen={Boolean(moveSheet)}
        onClose={() => {
          setMoveSheet(null);
          suppressClick.current = false;
        }}
        anchorRef={moveMenuAnchor}
        side="bottom"
        align="start"
        mobilePresentation="popover"
        widthClassName="w-[min(260px,calc(100vw-1.5rem))]"
        bodyClassName="p-1"
        hideHeader={false}
        title="Move to"
        description={moveSheet ? issueKeyBySummaryId.get(moveSheet.summary.id) : undefined}
        zIndex={100140}
      >
        <div role="menu" aria-label="Move to column">
          {visibleColumns.filter(column => column.id !== moveSheet?.source).map(column => (
            <ResponsiveOverlayMenuItem
              key={column.id}
              icon={column.icon}
              label={column.title}
              onClick={() => {
                const sheet = moveSheet;
                setMoveSheet(null);
                suppressClick.current = false;
                if (!sheet) return;
                playHaptic('success');
                moveTask(sheet.summary, sheet.source, column.id);
              }}
            />
          ))}
        </div>
      </AnchoredMenu>
    </div>
  );
}
