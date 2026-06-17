import React from 'react';

import type { P1ChatConversationSummary } from '@aglit-ai/types';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Filter,
  Grid3X3,
  ListFilter,
  Loader2,
  MoreHorizontal,
  Plus,
  Repeat2,
  Search,
  Terminal,
} from 'lucide-react';

import { isRemoteAccessAuthReady } from '../../config/api';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useToast } from '../../hooks/useToast';
import { useSessionHistoryStore } from '../../stores/sessionHistoryStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';
import { approvePendingToolRequest } from '../../utils/chatApprovalRequests';
import { SecureImage, resolveSessionAssetSrc } from '../shared/SecureMedia';
import { isTaskSummaryFocused } from './taskFocus';
import {
  type TaskStatusBucket,
  getTaskDependencyIds,
  getTaskParentId,
  getTaskStatusBucket,
} from './taskStatus';

type TaskBoardPanelProps = {
  issuePrefix?: string;
  agentName?: string;
  focusedTaskId?: string | null;
  onTaskClick?: (summary: P1ChatConversationSummary) => void;
  summaries?: P1ChatConversationSummary[];
  dependencySummaries?: P1ChatConversationSummary[];
  issueKeyBySummaryId?: Map<string, string>;
  searchQuery?: string;
  showHeader?: boolean;
  boardHref?: string;
  listHref?: string;
  onViewChange?: (view: 'board' | 'list') => void;
  onNewTask?: () => void;
};

type TaskBoardColumn = {
  id: TaskStatusBucket;
  title: string;
  icon: React.ReactNode;
  items: P1ChatConversationSummary[];
};

const getLastActivityMs = (summary: P1ChatConversationSummary): number => {
  const value = summary.lastActivity;
  const parsed = value ? Date.parse(String(value)) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

const formatRelativeActivity = (summary: P1ChatConversationSummary): string => {
  const timestamp = getLastActivityMs(summary);
  if (!timestamp) {
    return 'No activity';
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

type TaskCardPreviewParts = {
  description: string;
  agentUpdate: string;
  latestKind: string;
};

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

const getTaskCardPreviewParts = (summary: P1ChatConversationSummary): TaskCardPreviewParts => {
  const context = getSummaryContext(summary);
  const description =
    typeof context?.recentPreviewFirstMessage === 'string'
      ? context.recentPreviewFirstMessage.trim()
      : summary.preview?.trim() || '';
  const agentUpdate =
    typeof context?.recentPreviewLatestMessage === 'string'
      ? context.recentPreviewLatestMessage.trim()
      : '';
  const latestKind =
    typeof context?.recentPreviewLatestKind === 'string'
      ? context.recentPreviewLatestKind.trim().toLowerCase()
      : '';
  return { description, agentUpdate, latestKind };
};

const getBlockedReason = (summary: P1ChatConversationSummary): string | null => {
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
    return 'Blocked by an error';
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

const getPreviewFrameSrc = (summary: P1ChatConversationSummary): string | undefined => {
  const context = getSummaryContext(summary);
  const latestKind =
    typeof context?.recentPreviewLatestKind === 'string'
      ? context.recentPreviewLatestKind.trim().toLowerCase()
      : '';
  if (latestKind === 'task_definition' || latestKind === 'draft_task') {
    return undefined;
  }
  const framePath =
    typeof context?.recentPreviewFramePath === 'string' ? context.recentPreviewFramePath : null;
  if (framePath && framePath.includes('/live-stream/')) {
    return undefined;
  }
  return resolveSessionAssetSrc([framePath]);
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
    return ['Ad hoc'];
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

  return tags.size > 0 ? Array.from(tags) : ['Ad hoc'];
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

const formatTaskReference = (
  taskId: string | null,
  issueKeyBySummaryId: Map<string, string>
): string | null => {
  if (!taskId) {
    return null;
  }
  return issueKeyBySummaryId.get(taskId) ?? taskId;
};

const formatTaskReferences = (
  taskIds: string[],
  issueKeyBySummaryId: Map<string, string>
): string[] => taskIds.map(taskId => issueKeyBySummaryId.get(taskId) ?? taskId);

const buildColumns = (
  summaries: P1ChatConversationSummary[],
  issueKeyBySummaryId: Map<string, string>,
  dependencySummaries: P1ChatConversationSummary[] = summaries
): TaskBoardColumn[] => {
  const sorted = [...summaries].sort((a, b) => getLastActivityMs(b) - getLastActivityMs(a));
  const notStarted: P1ChatConversationSummary[] = [];
  const inProgress: P1ChatConversationSummary[] = [];
  const blocked: P1ChatConversationSummary[] = [];
  const done: P1ChatConversationSummary[] = [];
  const recurring: P1ChatConversationSummary[] = [];

  for (const summary of sorted) {
    switch (getTaskStatusBucket(summary, { summaries: dependencySummaries, issueKeyBySummaryId })) {
      case 'not-started':
        notStarted.push(summary);
        break;
      case 'blocked':
        blocked.push(summary);
        break;
      case 'done':
        done.push(summary);
        break;
      case 'recurring':
        recurring.push(summary);
        break;
      case 'in-progress':
      default:
        inProgress.push(summary);
        break;
    }
  }

  return [
    {
      id: 'not-started',
      title: 'Not Started',
      icon: <Clock3 className="h-4 w-4" />,
      items: notStarted,
    },
    {
      id: 'in-progress',
      title: 'In Progress',
      icon: <Loader2 className="h-4 w-4" />,
      items: inProgress,
    },
    {
      id: 'blocked',
      title: 'Blocked',
      icon: <AlertCircle className="h-4 w-4" />,
      items: blocked,
    },
    {
      id: 'done',
      title: 'Completed',
      icon: <CheckCircle2 className="h-4 w-4" />,
      items: done,
    },
    {
      id: 'recurring',
      title: 'Recurring',
      icon: <Repeat2 className="h-4 w-4" />,
      items: recurring,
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
  searchQuery = '',
  showHeader = true,
  boardHref,
  listHref,
  onViewChange,
  onNewTask,
}: TaskBoardPanelProps) {
  const taskAgentName = agentName.trim() || 'Aglit AI';
  const storeSummaries = useSessionHistoryStore(state => state.summaries);
  const loading = useSessionHistoryStore(state => state.loading);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const clearPausedAction = useSessionStreamingStore(state => state.clearPausedAction);
  const { success: showSuccess, error: showError } = useToast();
  const [approvingId, setApprovingId] = React.useState<string | null>(null);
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
    () => buildColumns(summaries, issueKeyBySummaryId, dependencySummaries),
    [dependencySummaries, issueKeyBySummaryId, summaries]
  );
  const [activeMobileColumnId, setActiveMobileColumnId] =
    React.useState<TaskStatusBucket>('in-progress');
  React.useEffect(() => {
    if (columns.some(column => column.id === activeMobileColumnId)) {
      return;
    }
    setActiveMobileColumnId(columns[0]?.id ?? 'in-progress');
  }, [activeMobileColumnId, columns]);

  React.useEffect(() => {
    if (getRemoteRuntime().enabled && !isRemoteAccessAuthReady()) {
      return;
    }
    void loadRecentConversations(40, undefined, 0, { force: true });
  }, [loadRecentConversations]);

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
        await loadRecentConversations(40, undefined, 0, { force: true });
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

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent text-neutral-950">
      {showHeader ? (
        <div className="flex shrink-0 flex-wrap items-end justify-between gap-4 pb-5">
          <div>
            <h1 className="text-[28px] font-semibold leading-8 text-neutral-950">Tasks</h1>
            <p className="mt-1 text-[15px] font-medium leading-6 text-slate-700">
              Track work across {taskAgentName}. Manage recurring work, scheduled work, and ad hoc
              work.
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
            <button
              type="button"
              onClick={onNewTask}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-neutral-950 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-neutral-800"
            >
              <Plus className="h-4 w-4" />
              <span>New task</span>
            </button>
          </div>
        </div>
      ) : null}
      <div className="mb-3 flex shrink-0 gap-2 overflow-x-auto pb-1 md:hidden">
        {columns.map(column => {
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
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 overflow-y-auto overflow-x-hidden pb-2 md:grid-cols-5 md:overflow-auto">
        {columns.map(column => (
          <section
            key={column.id}
            className={`min-h-[220px] min-w-0 flex-col rounded-lg border border-neutral-200 bg-white/82 shadow-[0_18px_70px_-50px_rgba(15,23,42,0.44)] md:flex ${
              column.id === activeMobileColumnId ? 'flex' : 'hidden'
            }`}
          >
            <div className="flex h-14 shrink-0 items-center gap-2 border-b border-neutral-100 px-4 text-sm font-semibold text-neutral-900">
              <span className="text-neutral-500">{column.icon}</span>
              <span className="min-w-0 truncate">{column.title}</span>
              <span className="ml-auto rounded-full bg-white px-2 py-0.5 text-xs text-neutral-500 ring-1 ring-neutral-200">
                {column.items.length}
              </span>
            </div>
            <div className="min-h-0 flex-1 space-y-3 p-3 md:overflow-auto">
              {loading && summaries.length === 0 ? (
                <div className="flex h-24 items-center justify-center rounded-md border border-dashed border-neutral-200 bg-white text-xs text-neutral-400">
                  Loading
                </div>
              ) : column.items.length === 0 ? (
                <div className="flex h-24 items-center justify-center rounded-md border border-dashed border-neutral-200 bg-white text-xs text-neutral-400">
                  Empty
                </div>
              ) : (
                column.items.map(summary => {
                  const { description, agentUpdate, latestKind } = getTaskCardPreviewParts(summary);
                  const fallbackPreview = getSummaryPreview(summary);
                  const blockedReason = column.id === 'blocked' ? getBlockedReason(summary) : null;
                  const pendingApprovalId =
                    column.id === 'blocked' ? getPendingApprovalId(summary) : null;
                  const previewFrameSrc = getPreviewFrameSrc(summary);
                  const issueKey = issueKeyBySummaryId.get(summary.id) ?? `${issuePrefix}-?`;
                  const parentTaskId = formatTaskReference(
                    getTaskParentId(summary),
                    issueKeyBySummaryId
                  );
                  const blockedByTaskIds = formatTaskReferences(
                    getTaskDependencyIds(summary),
                    issueKeyBySummaryId
                  );
                  const isFocusedTask = isTaskSummaryFocused(summary, focusedTaskId);
                  const triggerTags = getTaskTriggerTags(summary);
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
                        <span>{issueKey}</span>
                        <span>{formatRelativeActivity(summary)}</span>
                      </div>
                      {parentTaskId ? (
                        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-400">
                          Parent {parentTaskId}
                        </div>
                      ) : null}
                      <div className="truncate text-sm font-medium text-neutral-950">
                        {summary.title || summary.id}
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
                          Blocked by {blockedByTaskIds.join(', ')}
                        </div>
                      ) : null}
                      {previewFrameSrc || agentUpdate || fallbackPreview ? (
                        <div className="mt-2 flex gap-2 rounded-md border border-neutral-200 bg-neutral-50 p-1.5">
                          {previewFrameSrc ? (
                            <div className="h-14 w-16 shrink-0 overflow-hidden rounded border border-neutral-200 bg-neutral-100">
                              <SecureImage
                                src={previewFrameSrc}
                                alt={`${issueKey} proof frame`}
                                className="h-full w-full object-cover object-center"
                                loading="lazy"
                                decoding="async"
                              />
                            </div>
                          ) : null}
                          <div className="min-w-0 flex-1">
                            <div className="mb-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">
                              <Bot className="h-3 w-3" />
                              <span>Update</span>
                            </div>
                            <div
                              className={`line-clamp-3 text-xs leading-5 text-neutral-600 ${
                                latestKind === 'thought' || latestKind === 'reason' ? 'italic' : ''
                              }`}
                            >
                              {agentUpdate || fallbackPreview}
                            </div>
                          </div>
                        </div>
                      ) : null}
                      <div className="mt-3 flex items-center justify-between gap-2 text-[11px] font-medium text-neutral-400">
                        <span className="truncate">{summary.agentName || summary.agentId}</span>
                        <span className="shrink-0">{summary.messageCount ?? 0} messages</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
