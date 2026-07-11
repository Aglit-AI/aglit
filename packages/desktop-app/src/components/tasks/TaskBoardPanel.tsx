import React from 'react';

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
  CheckCircle2,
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
  Plus,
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
import { SecureImage, resolveSessionAssetSrc } from '../shared/SecureMedia';
import { isTaskSummaryFocused } from './taskFocus';
import { type TaskPriority, getTaskPriority } from './taskMetadata';
import {
  type TaskStatusBucket,
  getTaskDependencyIds,
  getTaskStatusBucket,
  isOnDemandTaskSummary,
} from './taskStatus';
import { sanitizeTaskPresentationText } from './taskPresentation';

type TaskBoardPanelProps = {
  issuePrefix?: string;
  agentName?: string;
  focusedTaskId?: string | null;
  onTaskClick?: (summary: P1ChatConversationSummary) => void;
  summaries?: P1ChatConversationSummary[];
  dependencySummaries?: P1ChatConversationSummary[];
  issueKeyBySummaryId?: Map<string, string>;
  visibleColumnIds?: TaskStatusBucket[];
  loading?: boolean;
  syncing?: boolean;
  searchQuery?: string;
  showHeader?: boolean;
  boardHref?: string;
  listHref?: string;
  onViewChange?: (view: 'board' | 'list') => void;
  onNewTask?: (columnId?: TaskStatusBucket) => void;
  onTasksChanged?: () => void | Promise<void>;
  onRunTask?: (summary: P1ChatConversationSummary) => void;
  runningTaskId?: string | null;
};

type TaskBoardColumn = {
  id: TaskStatusBucket;
  title: string;
  icon: React.ReactNode;
  items: P1ChatConversationSummary[];
};

const TASK_BOARD_RICH_CONVERSATION_LIMIT = 12;
const ADD_TASK_COLUMN_IDS = new Set<TaskStatusBucket>(['not-started']);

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

type TaskTodoProgress = {
  completed: number;
  total: number;
  percent: number;
};

type TaskCardPreviewParts = {
  description: string;
  agentUpdate: string;
  latestKind: string;
  latestIsReasoning: boolean;
};

const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  p0: 'P0',
  p1: 'P1',
  p2: 'P2',
};

const TASK_PRIORITY_STYLES: Record<TaskPriority, string> = {
  p0: 'border-red-200 bg-red-50 text-red-700',
  p1: 'border-amber-200 bg-amber-50 text-amber-700',
  p2: 'border-sky-200 bg-sky-50 text-sky-700',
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
  const directTicketId =
    typeof context?.ticketId === 'string' && context.ticketId.trim()
      ? context.ticketId.trim()
      : null;
  if (directTicketId) {
    return directTicketId;
  }
  const task = context?.task;
  if (task && typeof task === 'object') {
    const taskTicketId = (task as Record<string, unknown>).ticketId;
    if (typeof taskTicketId === 'string' && taskTicketId.trim()) {
      return taskTicketId.trim();
    }
  }
  return null;
};

const getRequesterEmail = (summary: P1ChatConversationSummary): string | null => {
  const context = getSummaryContext(summary);
  const task =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  const remoteAuth =
    context?.remoteAuth && typeof context.remoteAuth === 'object'
      ? (context.remoteAuth as Record<string, unknown>)
      : null;
  for (const value of [
    context?.requestedByEmail,
    context?.requestedBy,
    task?.requestedByEmail,
    task?.requestedBy,
    remoteAuth?.userEmail,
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

const readStringList = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
};

const readNonNegativeCount = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.floor(value);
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
  if (tool.hiddenFromConversation === true) {
    return false;
  }
  const metadata = asRecord(tool.metadata);
  return !(
    metadata?.hiddenFromConversation === true || metadata?.hidden_from_conversation === true
  );
};

const extractPreviewFramePathFromMeta = (
  metadata?: Record<string, unknown> | null
): string | undefined => {
  if (!metadata) {
    return undefined;
  }
  const afterFrame = asRecord(metadata.afterFrame);
  const latestFrame = asRecord(metadata.latestFrame);
  const frame = asRecord(metadata.frame);
  const visualFrame = asRecord(metadata.visualFrame);
  return pickNonEmptyString(
    afterFrame?.path,
    latestFrame?.path,
    frame?.path,
    visualFrame?.path,
    metadata.latestFramePath,
    metadata.framePath,
    metadata.screenshotPath,
    metadata.thumbnailPath,
    metadata.sessionAssetUri
  );
};

const parseToolExecutionPreviewMetadata = (
  execution: ToolExecutionRecord
): {
  framePath?: string;
  isRespondToUser: boolean;
  respondToUserProofExecutionId?: string;
} => {
  const executionArgs = asRecord(execution.arguments);
  const fullToolData = asRecord(execution.fullToolData);
  const request = asRecord(fullToolData?.request);
  const requestArguments = asRecord(request?.arguments);

  const toolName = pickNonEmptyString(execution.toolName, request?.toolName);
  const action = pickNonEmptyString(executionArgs?.action, requestArguments?.action);
  const hasFinalMessage =
    typeof executionArgs?.finalMessage === 'string' ||
    typeof requestArguments?.finalMessage === 'string';
  const isRespondToUser =
    toolName === 'p1_system' && (action === 'respond_to_user' || hasFinalMessage);

  const result = asRecord(execution.result);
  const resultMeta = asRecord(result?._meta);
  const fullResponse = asRecord(fullToolData?.response);
  const fullResponseMeta = asRecord(fullResponse?._meta);
  const metadata = asRecord(execution.metadata);
  const rawFramePath =
    extractPreviewFramePathFromMeta(resultMeta) ??
    extractPreviewFramePathFromMeta(fullResponseMeta) ??
    extractPreviewFramePathFromMeta(metadata);
  const framePath = isRenderablePreviewFramePath(rawFramePath) ? rawFramePath : undefined;

  const respondToUserProofExecutionId = isRespondToUser
    ? pickNonEmptyString(
        executionArgs?.toolExecutionId,
        executionArgs?.tool_execution_id,
        requestArguments?.toolExecutionId,
        requestArguments?.tool_execution_id
      )
    : undefined;

  return {
    framePath,
    isRespondToUser,
    respondToUserProofExecutionId,
  };
};

const resolvePreviewFramePathFromToolExecutions = (
  toolExecutions?: ToolExecutionRecord[]
): string | undefined => {
  if (!toolExecutions || toolExecutions.length === 0) {
    return undefined;
  }

  let latestFramePath: string | undefined;
  let latestRespondFramePath: string | undefined;
  let respondToUserProofExecutionId: string | undefined;
  const framePathByExecutionId = new Map<string, string>();

  for (
    let i = toolExecutions.length - 1, scanned = 0;
    i >= 0 && scanned < TOOL_EXECUTION_PREVIEW_SCAN_LIMIT;
    i -= 1, scanned += 1
  ) {
    const execution = toolExecutions[i];
    if (!isVisibleToolExecutionRecord(execution)) {
      continue;
    }

    const metadata = parseToolExecutionPreviewMetadata(execution);
    if (metadata.framePath) {
      if (!latestFramePath) {
        latestFramePath = metadata.framePath;
      }
      framePathByExecutionId.set(execution.id, metadata.framePath);
    }

    if (!metadata.isRespondToUser) {
      continue;
    }
    if (!latestRespondFramePath && metadata.framePath) {
      latestRespondFramePath = metadata.framePath;
    }
    if (!respondToUserProofExecutionId && metadata.respondToUserProofExecutionId) {
      respondToUserProofExecutionId = metadata.respondToUserProofExecutionId;
    }
    if (latestRespondFramePath && respondToUserProofExecutionId) {
      break;
    }
  }

  if (respondToUserProofExecutionId) {
    const proofFramePath = framePathByExecutionId.get(respondToUserProofExecutionId);
    if (proofFramePath) {
      return proofFramePath;
    }
  }

  return latestRespondFramePath ?? latestFramePath;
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

const getTaskTodoProgress = (
  summary: P1ChatConversationSummary,
  conversation?: SessionConversation
): TaskTodoProgress | null => {
  const context = getSummaryContext(summary);
  const task = asRecord(context?.task);
  const conversationContext = asRecord(conversation?.sessionContext);
  const candidates = [
    asRecord(conversationContext?.todoSummary),
    asRecord(context?.todoSummary),
    asRecord(task?.todoSummary),
  ].filter((candidate): candidate is Record<string, unknown> => Boolean(candidate));
  const todoSummary = candidates[0];
  if (!todoSummary) {
    return null;
  }

  const completed = readNonNegativeCount(todoSummary.completed) ?? 0;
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

  const boundedCompleted = Math.min(completed, total);
  return {
    completed: boundedCompleted,
    total,
    percent: Math.round((boundedCompleted / total) * 100),
  };
};

const getBlockedReason = (summary: P1ChatConversationSummary): string | null => {
  const preview = getSummaryPreview(summary).toLowerCase();
  if (
    preview.includes('provider_quota_exceeded') ||
    preview.includes('quota exceeded') ||
    preview.includes('usage limit') ||
    preview.includes('rate limit') ||
    preview.includes('resource exhausted') ||
    preview.includes('too many requests') ||
    preview.includes('purchase more credits')
  ) {
    return 'Stopped by provider quota or rate limits';
  }
  const pausedAction = (summary as unknown as { pausedAction?: unknown }).pausedAction;
  if (pausedAction && typeof pausedAction === 'object') {
    const record = pausedAction as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim();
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
  if (summary.hasPendingApproval) {
    return 'Waiting for approval';
  }
  if (summary.hasErrors) {
    return 'Needs attention because of an error';
  }
  if (summary.status === 'paused') {
    return 'Paused';
  }
  return null;
};

const getPendingApprovalId = (summary: P1ChatConversationSummary): string | null => {
  const pausedAction = (summary as unknown as { pausedAction?: unknown }).pausedAction;
  if (!pausedAction || typeof pausedAction !== 'object') {
    return null;
  }
  const record = pausedAction as Record<string, unknown>;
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
  const summaryFramePath = pickNonEmptyString(
    ...readStringList(context?.recentPreviewFramePaths),
    ...readStringList(context?.previewFramePaths),
    context?.recentPreviewFramePath,
    context?.previewFramePath,
    context?.latestPreviewFramePath,
    context?.latestFramePath,
    context?.screenshotPath,
    ...readStringList(task?.recentPreviewFramePaths),
    ...readStringList(task?.previewFramePaths),
    task?.recentPreviewFramePath,
    task?.previewFramePath,
    task?.latestPreviewFramePath,
    task?.latestFramePath,
    task?.screenshotPath
  );
  const activeFramePath = resolvePreviewFramePathFromToolExecutions(conversation?.toolExecutions);
  const framePath = activeFramePath ?? summaryFramePath;
  if (!isRenderablePreviewFramePath(framePath)) {
    return undefined;
  }
  return (
    resolveSessionAssetSrc([framePath], {
      hostFileContext: {
        agentId: conversation?.agentId ?? summary.agentId,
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
  sortModes: Partial<Record<TaskStatusBucket, TaskColumnSortMode>> = {}
): TaskBoardColumn[] => {
  const sorted = [...summaries].sort((a, b) => getLastActivityMs(b) - getLastActivityMs(a));
  const notStarted: P1ChatConversationSummary[] = [];
  const inProgress: P1ChatConversationSummary[] = [];
  const blocked: P1ChatConversationSummary[] = [];
  const done: P1ChatConversationSummary[] = [];

  for (const summary of sorted) {
    switch (getTaskStatusBucket(summary, { summaries: dependencySummaries, issueKeyBySummaryId })) {
      case 'not-started':
      case 'recurring':
        notStarted.push(summary);
        break;
      case 'blocked':
        blocked.push(summary);
        break;
      case 'done':
        done.push(summary);
        break;
      case 'in-progress':
      default:
        inProgress.push(summary);
        break;
    }
  }

  const sortItems = (
    items: P1ChatConversationSummary[],
    columnId: TaskStatusBucket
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

  return [
    {
      id: 'not-started',
      title: 'Backlog',
      icon: <Clock3 className="h-4 w-4" />,
      items: sortItems(notStarted, 'not-started'),
    },
    {
      id: 'in-progress',
      title: 'In Progress',
      icon: <Loader2 className="h-4 w-4" />,
      items: sortItems(inProgress, 'in-progress'),
    },
    {
      id: 'blocked',
      title: 'Needs attention',
      icon: <AlertCircle className="h-4 w-4" />,
      items: sortItems(blocked, 'blocked'),
    },
    {
      id: 'done',
      title: 'Completed',
      icon: <CheckCircle2 className="h-4 w-4" />,
      items: sortItems(done, 'done'),
    },
  ];
};

export function TaskBoardPanel({
  issuePrefix = 'TASK',
  agentName = 'Aglit AI',
  focusedTaskId,
  onTaskClick,
  summaries: summariesOverride,
  dependencySummaries: dependencySummariesOverride,
  issueKeyBySummaryId: providedIssueKeyBySummaryId,
  visibleColumnIds,
  searchQuery = '',
  showHeader = true,
  boardHref,
  listHref,
  onViewChange,
  onNewTask,
  onTasksChanged,
  onRunTask,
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
  const [openColumnMenuId, setOpenColumnMenuId] = React.useState<TaskStatusBucket | null>(null);
  const [columnSortModes, setColumnSortModes] = React.useState<
    Partial<Record<TaskStatusBucket, TaskColumnSortMode>>
  >({});
  const [columnActionState, setColumnActionState] = React.useState<{
    columnId: TaskStatusBucket;
    action: 'approve' | 'stop' | 'delete';
  } | null>(null);
  const summaries = React.useMemo(() => {
    const source = summariesOverride ?? storeSummaries;
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return source;
    }
    return source.filter(summary => {
      const context = getSummaryContext(summary);
      const searchable = [
        summary.id,
        summary.title,
        summary.agentId,
        summary.agentName,
        summary.preview,
        typeof context?.recentPreviewFirstMessage === 'string'
          ? context.recentPreviewFirstMessage
          : '',
        typeof context?.recentPreviewLatestMessage === 'string'
          ? context.recentPreviewLatestMessage
          : '',
      ]
        .filter((value): value is string => typeof value === 'string')
        .join(' ')
        .toLowerCase();
      return searchable.includes(query);
    });
  }, [searchQuery, storeSummaries, summariesOverride]);
  const fallbackIssueKeyBySummaryId = React.useMemo(
    () => buildTaskIssueKeyMap(summaries, issuePrefix),
    [issuePrefix, summaries]
  );
  const issueKeyBySummaryId = providedIssueKeyBySummaryId ?? fallbackIssueKeyBySummaryId;
  const dependencySummaries = dependencySummariesOverride ?? summaries;
  const columns = React.useMemo(
    () => buildColumns(summaries, issueKeyBySummaryId, dependencySummaries, columnSortModes),
    [columnSortModes, dependencySummaries, issueKeyBySummaryId, summaries]
  );
  const showRefreshStatus = loading;
  const refreshStatusLabel = 'Loading tasks';
  const visibleColumnIdSet = React.useMemo(
    () => (visibleColumnIds ? new Set(visibleColumnIds) : null),
    [visibleColumnIds]
  );
  const visibleColumns = React.useMemo(
    () => columns.filter(column => !visibleColumnIdSet || visibleColumnIdSet.has(column.id)),
    [columns, visibleColumnIdSet]
  );
  const [activeMobileColumnId, setActiveMobileColumnId] =
    React.useState<TaskStatusBucket>('in-progress');
  React.useEffect(() => {
    if (visibleColumns.some(column => column.id === activeMobileColumnId)) {
      return;
    }
    setActiveMobileColumnId(visibleColumns[0]?.id ?? 'in-progress');
  }, [activeMobileColumnId, visibleColumns]);

  React.useEffect(() => {
    if (getRemoteRuntime().enabled && !isRemoteAccessAuthReady()) {
      return;
    }
    void loadRecentConversations(TASK_BOARD_RICH_CONVERSATION_LIMIT, undefined, 0, { force: true });
  }, [loadRecentConversations]);

  const cycleColumnSortMode = React.useCallback((columnId: TaskStatusBucket) => {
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
                reason: `UI: approve all pending tools in ${column.title}`,
              },
              x_aglit_ai_tool_reason: 'UI: Approve all pending task column tools',
              x_aglit_ai_risk_score: 55,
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
                x_aglit_ai_tool_reason: 'UI: Stop task column tasks',
                x_aglit_ai_risk_score: 45,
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
                agentId: summary.agentId?.trim() || undefined,
                x_aglit_ai_tool_reason: 'UI: Stop task column sessions',
                x_aglit_ai_risk_score: 70,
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
              x_aglit_ai_tool_reason: 'UI: Delete task column tasks',
              x_aglit_ai_risk_score: 80,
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
    <div className="flex h-full min-h-0 min-w-0 max-w-full flex-col overflow-hidden bg-transparent text-neutral-950">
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
      <div className="mb-3 flex shrink-0 gap-2 overflow-x-auto pb-1 md:hidden">
        {visibleColumns.map(column => {
          const selected = column.id === activeMobileColumnId;
          return (
            <button
              key={column.id}
              type="button"
              onClick={() => setActiveMobileColumnId(column.id)}
              className={`inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border px-3 text-xs font-semibold transition ${
                selected
                  ? 'border-neutral-950 bg-neutral-950 text-white'
                  : 'border-neutral-200 bg-white text-neutral-700'
              }`}
              aria-pressed={selected}
            >
              <span>{column.title}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                  selected ? 'bg-white/16 text-white' : 'bg-neutral-100 text-neutral-500'
                }`}
              >
                {column.items.length}
              </span>
            </button>
          );
        })}
      </div>
      <div
        className="grid min-h-0 min-w-0 max-w-full flex-1 grid-cols-1 gap-5 overflow-y-auto overflow-x-hidden pb-2 md:[grid-template-columns:repeat(var(--task-column-count),minmax(0,1fr))] md:overflow-x-auto md:overflow-y-auto"
        style={{ '--task-column-count': Math.max(visibleColumns.length, 1) } as React.CSSProperties}
      >
        {visibleColumns.length === 0 ? (
          <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-neutral-200 bg-white text-sm text-neutral-400">
            No columns selected
          </div>
        ) : null}
        {visibleColumns.map(column => (
          <section
            key={column.id}
            className={`min-h-[220px] min-w-0 flex-col rounded-lg border border-neutral-200 bg-white/82 shadow-[0_18px_70px_-50px_rgba(15,23,42,0.44)] md:flex ${
              column.id === activeMobileColumnId ? 'flex' : 'hidden'
            }`}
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
              {openColumnMenuId === column.id ? (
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
              <div className="min-h-0 flex-1 space-y-3 p-3 md:overflow-auto">
                {column.items.length === 0 ? (
                  <div className="flex h-24 items-center justify-center gap-2 rounded-md border border-dashed border-neutral-200 bg-white text-xs text-neutral-400">
                    {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    <span>{loading ? 'Loading' : 'Empty'}</span>
                  </div>
                ) : (
                  column.items.map(summary => {
                    const conversation =
                      conversations[getChatSessionId(summary)] ?? conversations[summary.id];
                    const previewParts = getTaskCardPreviewParts(summary, conversation);
                    const { description, agentUpdate, latestKind, latestIsReasoning } =
                      previewParts;
                    const displayTitle = getTaskCardTitle(summary, previewParts);
                    const fallbackPreview = getSummaryPreview(summary);
                    const blockedReason =
                      column.id === 'blocked' ? getBlockedReason(summary) : null;
                    const pendingApprovalId =
                      column.id === 'blocked' ? getPendingApprovalId(summary) : null;
                    const previewFrameSrc = getPreviewFrameSrc(summary, conversation);
                    const issueKey = issueKeyBySummaryId.get(summary.id) ?? `${issuePrefix}-?`;
                    const blockedByTaskIds = formatTaskReferences(
                      getTaskDependencyIds(summary),
                      issueKeyBySummaryId
                    );
                    const isFocusedTask = isTaskSummaryFocused(summary, focusedTaskId);
                    const triggerTags = getTaskTriggerTags(summary);
                    const requesterEmail = getRequesterEmail(summary);
                    const priority = getTaskPriority(summary);
                    const taskActionId = getTaskActionId(summary);
                    const lastAgentUpdateLabel = formatRelativeTimestamp(
                      getTaskLastAgentUpdateMs(summary, conversation),
                      'No agent update'
                    );
                    const todoProgress = getTaskTodoProgress(summary, conversation);
                    const canRunTask = Boolean(
                      onRunTask && taskActionId && column.id === 'not-started'
                    );
                    const isRunningTask = Boolean(taskActionId && runningTaskId === taskActionId);
                    return (
                      <button
                        key={summary.id}
                        type="button"
                        onClick={() => onTaskClick?.(summary)}
                        data-focused-task={isFocusedTask ? 'true' : undefined}
                        className={`block w-full rounded-lg border bg-white p-4 text-left shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20 ${
                          isFocusedTask
                            ? 'border-cyan-400 ring-2 ring-cyan-200'
                            : 'border-neutral-200'
                        }`}
                      >
                        <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span>{issueKey}</span>
                            {priority ? (
                              <span
                                className={`inline-flex h-5 shrink-0 items-center rounded-full border px-1.5 text-[10px] font-bold leading-none ${TASK_PRIORITY_STYLES[priority]}`}
                                title={`Priority ${TASK_PRIORITY_LABELS[priority]}`}
                              >
                                {TASK_PRIORITY_LABELS[priority]}
                              </span>
                            ) : null}
                          </span>
                          <span>{formatRelativeActivity(summary)}</span>
                        </div>
                        <div className="flex min-w-0 items-center gap-2">
                          <div className="min-w-0 flex-1 truncate text-sm font-medium text-neutral-950">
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
                          <button
                            type="button"
                            onClick={event => {
                              event.preventDefault();
                              event.stopPropagation();
                              onTaskClick?.(summary);
                            }}
                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-500 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-800"
                            aria-label={`Task details for ${displayTitle}`}
                            title="Task details"
                          >
                            <Settings2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {triggerTags.length > 0 ? (
                          <div className="mt-2 flex flex-wrap gap-1.5">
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
                        {description ? (
                          <div className="mt-1 line-clamp-2 text-xs leading-5 text-neutral-500">
                            {description}
                          </div>
                        ) : null}
                        {blockedReason ? (
                          <div className="mt-2 rounded-md border border-red-100 bg-red-50 px-2 py-1.5 text-xs leading-5 text-red-700">
                            <div className="flex items-start gap-1.5">
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span className="line-clamp-3">{blockedReason}</span>
                            </div>
                            {pendingApprovalId ? (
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
                        {blockedByTaskIds.length > 0 ? (
                          <div className="mt-2 text-[11px] font-medium text-neutral-500">
                            Waiting on {blockedByTaskIds.join(', ')}
                          </div>
                        ) : null}
                        {previewFrameSrc || agentUpdate || fallbackPreview ? (
                          <div className="mt-2 rounded-md border border-neutral-200 bg-neutral-50 p-1.5">
                            {previewFrameSrc ? (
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
                            <div className={`${previewFrameSrc ? 'mt-1.5' : ''} min-w-0`}>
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
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] font-medium text-neutral-400">
                          <span className="flex min-w-0 items-center gap-2">
                            {todoProgress ? (
                              <span
                                className="flex min-w-[132px] max-w-[170px] items-center gap-1.5"
                                title={`${todoProgress.completed} of ${todoProgress.total} todos completed`}
                              >
                                <ListChecks className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                                <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-neutral-200">
                                  <span
                                    className="block h-full rounded-full bg-neutral-900 transition-[width]"
                                    style={{ width: `${todoProgress.percent}%` }}
                                  />
                                </span>
                                <span className="shrink-0 tabular-nums text-neutral-500">
                                  {todoProgress.completed}/{todoProgress.total}
                                </span>
                              </span>
                            ) : null}
                            {requesterEmail ? (
                              <span className="truncate">Requested by {requesterEmail}</span>
                            ) : null}
                          </span>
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
                      </button>
                    );
                  })
                )}
              </div>
              {onNewTask && ADD_TASK_COLUMN_IDS.has(column.id) ? (
                <div className="border-t border-neutral-200 bg-neutral-50/80 p-3">
                  <button
                    type="button"
                    onClick={() => onNewTask(column.id)}
                    className="flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-neutral-950 bg-neutral-950 text-xs font-semibold text-white shadow-sm transition hover:border-neutral-800 hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
                    aria-label={`Add task to ${column.title}`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add task</span>
                  </button>
                </div>
              ) : null}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
