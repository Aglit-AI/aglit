import type { P1ChatConversationSummary } from '@aglit-ai/types';

import {
  type RecentConversationContext,
  RecentConversationsPanel,
} from '../RecentConversationsPanel';
import { getTaskTriggerTags } from './TaskBoardPanel';
import { isTaskSummaryFocused } from './taskFocus';

type TaskListPanelProps = {
  onTaskClick?: (summary: P1ChatConversationSummary, context: RecentConversationContext) => void;
  focusedTaskId?: string | null;
  summaries?: P1ChatConversationSummary[];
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
  return (
    (typeof context?.recentPreviewLatestMessage === 'string'
      ? context.recentPreviewLatestMessage.trim()
      : '') ||
    (typeof context?.recentPreviewFirstMessage === 'string'
      ? context.recentPreviewFirstMessage.trim()
      : '') ||
    summary.preview?.trim() ||
    ''
  );
};

export function TaskListPanel({
  onTaskClick,
  focusedTaskId,
  summaries,
  loading = false,
}: TaskListPanelProps) {
  if (!summaries) {
    return (
      <div className="h-full min-h-0 bg-white text-neutral-950">
        <RecentConversationsPanel
          title="Tasks"
          emptyStateMessage="No recent tasks or chats"
          onConversationClick={onTaskClick}
          isConversationHighlighted={summary => isTaskSummaryFocused(summary, focusedTaskId)}
        />
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 overflow-auto rounded-lg border border-neutral-200 bg-white/86 text-neutral-950 shadow-[0_18px_70px_-50px_rgba(15,23,42,0.44)]">
      <div className="grid min-w-[760px] grid-cols-[minmax(220px,1.6fr)_minmax(260px,2fr)_160px_140px] border-b border-neutral-100 px-4 py-3 text-xs font-semibold uppercase tracking-wide text-neutral-400">
        <div>Task</div>
        <div>Latest update</div>
        <div>Agent</div>
        <div>Activity</div>
      </div>
      {loading && summaries.length === 0 ? (
        <div className="flex h-32 items-center justify-center text-sm text-neutral-400">
          Loading tasks
        </div>
      ) : summaries.length === 0 ? (
        <div className="flex h-32 items-center justify-center text-sm text-neutral-400">
          No tasks found
        </div>
      ) : (
        <div className="min-w-[760px] divide-y divide-neutral-100">
          {summaries.map(summary => {
            const focused = isTaskSummaryFocused(summary, focusedTaskId);
            const preview = getTaskPreview(summary);
            const triggerTags = getTaskTriggerTags(summary);
            return (
              <button
                key={summary.id}
                type="button"
                onClick={() =>
                  onTaskClick?.(summary, {
                    isActive: false,
                    isSynthetic: false,
                    source: 'history',
                  })
                }
                className={`grid w-full grid-cols-[minmax(220px,1.6fr)_minmax(260px,2fr)_160px_140px] gap-4 px-4 py-4 text-left transition hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/10 ${
                  focused ? 'bg-cyan-50/70' : 'bg-transparent'
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-neutral-950">
                    {summary.title || summary.id}
                  </div>
                  <div className="mt-1 truncate text-xs font-medium text-neutral-400">
                    {summary.id}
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
                </div>
                <div className="min-w-0 line-clamp-2 text-sm leading-5 text-neutral-600">
                  {preview || 'No update yet'}
                </div>
                <div className="truncate text-sm font-medium text-neutral-600">
                  {summary.agentName || summary.agentId || 'Aglit'}
                </div>
                <div className="truncate text-sm font-medium text-neutral-500">
                  {formatTaskListDate(summary.lastActivity) || 'No activity'}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
