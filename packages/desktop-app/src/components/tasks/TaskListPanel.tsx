import type { P1ChatConversationSummary } from '@aglit-ai/types';
import {
  Bot,
  CheckCircle2,
  CircleDot,
  Clock3,
  FolderKanban,
  ListTree,
  Loader2,
  PauseCircle,
  Play,
  Settings2,
} from 'lucide-react';

import {
  type RecentConversationContext,
  RecentConversationsPanel,
} from '../RecentConversationsPanel';
import { SecureImage, resolveSessionAssetSrc } from '../shared/SecureMedia';
import { buildTaskIssueKeyMap, getTaskTriggerTags } from './TaskBoardPanel';
import {
  TaskAssigneeAvatar,
  TaskCompactMetadata,
  getTaskAssigneeName,
} from './TaskCompactMetadata';
import { isTaskSummaryFocused } from './taskFocus';
import { isTaskRunActive } from './taskMetadata';
import { resolveTaskRecordProofPath } from './taskProofPreview';
import { getTaskDependencyIds } from './taskStatus';

type TaskListPanelProps = {
  onTaskClick?: (summary: P1ChatConversationSummary, context: RecentConversationContext) => void;
  onTaskSettings?: (summary: P1ChatConversationSummary) => void;
  onRunTask?: (summary: P1ChatConversationSummary) => void;
  runningTaskId?: string | null;
  focusedTaskId?: string | null;
  summaries?: P1ChatConversationSummary[];
  issuePrefix?: string;
  issueKeyBySummaryId?: Map<string, string>;
  projectLabels?: Map<string, { name: string; color: string }>;
  assigneeNames?: Map<string, string>;
  onOpenParentTask?: (parentId: string) => void;
  compactRows?: boolean;
  loading?: boolean;
};

const formatTaskListDate = (value: unknown): string => {
  if (!value) {
    return '';
  }
  const timestamp = Date.parse(String(value));
  if (!Number.isFinite(timestamp)) {
    return '';
  }
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(timestamp));
};

const getTaskPreview = (summary: P1ChatConversationSummary): string => {
  const context =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? (summary.sessionContext as Record<string, unknown>)
      : null;
  const monitorSummary =
    typeof context?.repairMonitorSummary === 'string' ? context.repairMonitorSummary.trim() : '';
  const latestUpdate =
    typeof context?.recentPreviewLatestMessage === 'string'
      ? context.recentPreviewLatestMessage.trim()
      : '';
  if (monitorSummary) {
    return latestUpdate ? `${monitorSummary} — ${latestUpdate}` : monitorSummary;
  }
  return (
    latestUpdate ||
    (typeof context?.recentPreviewFirstMessage === 'string'
      ? context.recentPreviewFirstMessage.trim()
      : '') ||
    summary.preview?.trim() ||
    ''
  );
};

const pickString = (...values: unknown[]): string | null => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
};

const getTaskChatSessionId = (summary: P1ChatConversationSummary): string => {
  const context =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? (summary.sessionContext as Record<string, unknown>)
      : null;
  return pickString(context?.chatSessionId, context?.sessionId) ?? summary.id;
};

const getTaskActionId = (summary: P1ChatConversationSummary): string | null => {
  const context =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? (summary.sessionContext as Record<string, unknown>)
      : null;
  const task =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  return pickString(context?.taskId, task?.id, task?.taskId, context?.sourceTaskId, summary.id);
};

const getTaskPreviewFrameSrc = (summary: P1ChatConversationSummary): string | null => {
  const context =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? (summary.sessionContext as Record<string, unknown>)
      : null;
  const task =
    context?.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  const runCandidates = [
    context?.run,
    context?.currentRun,
    context?.latestRun,
    context?.lastRun,
    context?.taskRun,
    task?.run,
    task?.currentRun,
    task?.latestRun,
    task?.lastRun,
    task?.taskRun,
  ].filter(
    (value): value is Record<string, unknown> =>
      Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  );
  const framePath =
    resolveTaskRecordProofPath(task) ??
    resolveTaskRecordProofPath(context) ??
    runCandidates.map(resolveTaskRecordProofPath).find(Boolean);
  if (!framePath) {
    return null;
  }
  return (
    resolveSessionAssetSrc([framePath], {
      hostFileContext: {
        agentId: summary.agentId,
        sessionId: getTaskChatSessionId(summary),
      },
    }) ?? framePath
  );
};

const getRequesterEmail = (summary: P1ChatConversationSummary): string | null => {
  const context =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? (summary.sessionContext as Record<string, unknown>)
      : null;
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

export function TaskListPanel({
  onTaskClick,
  onTaskSettings,
  onRunTask,
  runningTaskId,
  focusedTaskId,
  summaries,
  issuePrefix = 'TASK',
  issueKeyBySummaryId: providedIssueKeyBySummaryId,
  projectLabels,
  assigneeNames,
  onOpenParentTask,
  compactRows = false,
  loading = false,
}: TaskListPanelProps) {
  if (!summaries) {
    return (
      <div className="h-full min-h-0 bg-white text-neutral-950">
        <RecentConversationsPanel
          title="Tasks"
          emptyStateMessage="No recent tasks or chats"
          includeTaskConversations={true}
          onConversationClick={onTaskClick}
          isConversationHighlighted={summary => isTaskSummaryFocused(summary, focusedTaskId)}
        />
      </div>
    );
  }
  const fallbackIssueKeyBySummaryId = buildTaskIssueKeyMap(summaries, issuePrefix);
  const issueKeyBySummaryId = providedIssueKeyBySummaryId ?? fallbackIssueKeyBySummaryId;

  return (
    <div
      className={`${compactRows ? 'overflow-visible' : 'h-full min-h-0 overflow-y-auto overflow-x-hidden'} rounded-lg border border-neutral-200 bg-white/86 text-neutral-950 shadow-[0_18px_70px_-50px_rgba(15,23,42,0.44)]`}
    >
      {loading ? (
        <div className="sticky top-0 z-10 flex h-9 items-center gap-2 border-b border-neutral-100 bg-white/95 px-4 text-xs font-semibold text-neutral-500 shadow-sm backdrop-blur">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Refreshing tasks</span>
        </div>
      ) : null}
      {!compactRows ? (
        <div className="hidden grid-cols-[minmax(220px,1.6fr)_minmax(260px,2fr)_160px_140px] border-b border-neutral-100 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-neutral-400 md:grid">
          <div>Task</div>
          <div>Latest update</div>
          <div>Agent</div>
          <div>Activity</div>
        </div>
      ) : null}
      {loading && summaries.length === 0 ? (
        <div className="flex h-32 items-center justify-center gap-2 text-sm text-neutral-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading tasks</span>
        </div>
      ) : summaries.length === 0 ? (
        <div className="flex h-32 items-center justify-center text-sm text-neutral-400">
          No tasks found
        </div>
      ) : (
        <div className="divide-y divide-neutral-100">
          {summaries.map(summary => {
            const focused = isTaskSummaryFocused(summary, focusedTaskId);
            const preview = getTaskPreview(summary);
            const previewFrameSrc = getTaskPreviewFrameSrc(summary);
            const requesterEmail = getRequesterEmail(summary);
            const triggerTags = getTaskTriggerTags(summary);
            const taskActionId = getTaskActionId(summary);
            const canRunTask = Boolean(onRunTask && taskActionId && triggerTags.length > 0);
            const isRunningTask =
              isTaskRunActive(summary) || Boolean(taskActionId && runningTaskId === taskActionId);
            const issueKey = issueKeyBySummaryId.get(summary.id) ?? summary.id;
            const context = summary.sessionContext as Record<string, unknown> | undefined;
            const task = context?.task as Record<string, unknown> | undefined;
            const parentId = pickString(task?.parentTaskId, context?.parentTaskId);
            const project = parentId ? projectLabels?.get(parentId) : undefined;
            const blockedByTaskIds = getTaskDependencyIds(summary).map(
              taskId => issueKeyBySummaryId.get(taskId) ?? taskId
            );
            if (compactRows) {
              const status =
                task?.status === 'paused'
                  ? 'Paused'
                  : task?.status === 'completed'
                    ? 'Completed'
                    : task?.latestRunStatus === 'running'
                      ? 'In Progress'
                      : task?.latestRunStatus === 'pending'
                        ? 'Queued'
                        : 'Not Started';
              const openChat = () =>
                onTaskClick?.(summary, {
                  isActive: false,
                  isSynthetic: false,
                  source: 'history',
                });
              return (
                <div
                  key={summary.id}
                  role="button"
                  tabIndex={0}
                  onClick={openChat}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      openChat();
                    }
                  }}
                  className={`group flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left transition hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/10 ${focused ? 'bg-cyan-50/70' : 'bg-transparent'}`}
                >
                  <span title={status} aria-label={status} className="shrink-0 text-neutral-500">
                    {status === 'Paused' ? (
                      <PauseCircle className="h-4 w-4" />
                    ) : status === 'Completed' ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : status === 'Queued' ? (
                      <Clock3 className="h-4 w-4" />
                    ) : isRunningTask ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CircleDot className="h-4 w-4" />
                    )}
                  </span>
                  <span
                    className="hidden w-20 shrink-0 truncate text-xs font-medium text-neutral-400 sm:block"
                    title={issueKey}
                  >
                    {issueKey}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div
                      className="truncate text-sm font-medium text-neutral-950"
                      title={summary.title || summary.id}
                    >
                      {summary.title || summary.id}
                    </div>
                    <div className="mt-0.5 flex gap-2 text-[10px] text-neutral-500 sm:hidden">
                      <span>{issueKey}</span>
                      <span>{status}</span>
                    </div>
                  </div>
                  {project ? (
                    <span
                      className="hidden min-w-0 max-w-40 items-center gap-1.5 text-xs text-neutral-500 md:inline-flex"
                      title={project.name}
                    >
                      <FolderKanban
                        className="h-3.5 w-3.5 shrink-0"
                        style={{ color: project.color }}
                      />
                      <span className="truncate">{project.name}</span>
                    </span>
                  ) : null}
                  {parentId && onOpenParentTask ? (
                    <button
                      type="button"
                      aria-label={`Open parent task ${parentId}`}
                      title="Open parent task"
                      className="hidden h-7 w-7 shrink-0 items-center justify-center rounded text-neutral-400 hover:bg-neutral-100 sm:inline-flex"
                      onClick={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenParentTask(parentId);
                      }}
                    >
                      <ListTree className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                  <TaskAssigneeAvatar name={getTaskAssigneeName(summary, assigneeNames)} />
                  {canRunTask ? (
                    <button
                      type="button"
                      aria-label={`Run ${summary.title || issueKey}`}
                      title="Run task"
                      disabled={isRunningTask}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-neutral-400 opacity-0 transition hover:bg-neutral-100 hover:text-neutral-700 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 disabled:cursor-wait disabled:opacity-50"
                      onClick={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        onRunTask?.(summary);
                      }}
                    >
                      {isRunningTask ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                    </button>
                  ) : null}
                  {onTaskSettings ? (
                    <button
                      type="button"
                      aria-label={`Task settings for ${summary.title || issueKey}`}
                      title="Task settings"
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700"
                      onClick={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        onTaskSettings(summary);
                      }}
                    >
                      <Settings2 className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
              );
            }
            return (
              <div
                key={summary.id}
                role="button"
                tabIndex={0}
                onClick={() =>
                  onTaskClick?.(summary, {
                    isActive: false,
                    isSynthetic: false,
                    source: 'history',
                  })
                }
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onTaskClick?.(summary, {
                      isActive: false,
                      isSynthetic: false,
                      source: 'history',
                    });
                  }
                }}
                className={`grid w-full grid-cols-1 gap-3 px-4 ${compactRows ? 'py-2.5' : 'py-4'} text-left transition hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/10 ${compactRows ? '' : 'md:grid-cols-[minmax(220px,1.6fr)_minmax(260px,2fr)_160px_140px] md:gap-4'} ${
                  focused ? 'bg-cyan-50/70' : 'bg-transparent'
                }`}
              >
                <div className="min-w-0">
                  <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-400 md:hidden">
                    <span>{issueKey}</span>
                    {!compactRows ? (
                      <span>{formatTaskListDate(summary.lastActivity) || 'No activity'}</span>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 items-center gap-2">
                    <div
                      className={`min-w-0 flex-1 text-sm font-semibold text-neutral-950 ${compactRows ? 'line-clamp-2' : 'truncate'}`}
                    >
                      {summary.title || summary.id}
                    </div>
                    {compactRows ? (
                      <TaskAssigneeAvatar name={getTaskAssigneeName(summary, assigneeNames)} />
                    ) : null}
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
                        aria-label={`Run ${summary.title || issueKey}`}
                      >
                        {isRunningTask ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                      </button>
                    ) : null}
                    {onTaskSettings ? (
                      <button
                        type="button"
                        onClick={event => {
                          event.preventDefault();
                          event.stopPropagation();
                          onTaskSettings(summary);
                        }}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-neutral-200 bg-white text-neutral-500 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-800"
                        aria-label={`Task settings for ${summary.title || issueKey}`}
                        title="Task settings"
                      >
                        <Settings2 className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                  <div className="mt-1 hidden truncate text-xs font-medium text-neutral-400 md:block">
                    {issueKey}
                  </div>
                  {!compactRows && project ? (
                    <span className="mt-1 inline-flex max-w-full items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[11px] font-medium text-neutral-700">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: project.color }}
                      />
                      <span className="truncate">{project.name}</span>
                    </span>
                  ) : null}
                  {compactRows ? (
                    <TaskCompactMetadata
                      summary={summary}
                      project={project}
                      onOpenParentTask={onOpenParentTask}
                    />
                  ) : null}
                  {!compactRows && (isRunningTask || triggerTags.length > 0) ? (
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
                  {!compactRows && blockedByTaskIds.length > 0 ? (
                    <div className="mt-2 truncate text-xs font-medium text-red-600">
                      Waiting on {blockedByTaskIds.join(', ')}
                    </div>
                  ) : null}
                </div>
                {!compactRows ? (
                  <div className="min-w-0">
                    <div className="flex min-w-0 gap-3">
                      {!compactRows && previewFrameSrc ? (
                        <div className="h-16 w-24 shrink-0 overflow-hidden rounded-md border border-neutral-200 bg-neutral-100">
                          <SecureImage
                            src={previewFrameSrc}
                            alt={`${issueKey} latest frame`}
                            className="h-full w-full object-cover object-center"
                            loading="lazy"
                            decoding="async"
                          />
                        </div>
                      ) : null}
                      <div className="flex min-w-0 items-start gap-1.5 text-sm leading-5 text-neutral-600">
                        <Bot className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-400" />
                        <span className="min-w-0 line-clamp-3 md:line-clamp-2">
                          {preview || 'No update yet'}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : null}
                {!compactRows ? (
                  <div className="truncate text-sm font-medium text-neutral-600">
                    {requesterEmail ? `Requested by ${requesterEmail}` : null}
                  </div>
                ) : null}
                {!compactRows ? (
                  <div className="hidden truncate text-sm font-medium text-neutral-500 md:block">
                    {formatTaskListDate(summary.lastActivity) || 'No activity'}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
