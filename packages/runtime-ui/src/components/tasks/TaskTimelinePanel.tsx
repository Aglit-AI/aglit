import type { P1ChatConversationSummary } from '@aglit-ai/types';

import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { VirtualList } from '../shared/VirtualList';
import { TaskCardDetails } from './TaskCardDetails';
import { type ParentTaskLabel, TaskCompactMetadata } from './TaskCompactMetadata';
import { getTaskStatusBucket } from './taskStatus';
import { timelineDayKey } from './taskTimelineDate';

type Summary = P1ChatConversationSummary;
type Props = {
  summaries: Summary[];
  days: string[];
  loading?: boolean;
  hasMoreTasks?: boolean;
  issueKeyBySummaryId: Map<string, string>;
  parentTaskLabels: Map<string, ParentTaskLabel>;
  onOpenTask: (summary: Summary) => void;
  onOpenParentTask: (id: string) => void;
  onChangeWeek: (weeks: number) => void;
  onCurrentWeek: () => void;
};

function activitySpans(summary: Summary, days: string[]) {
  const context = summary.sessionContext as Record<string, unknown> | undefined;
  const task = context?.task as Record<string, unknown> | undefined;
  const dayKey = (value: unknown) => {
    if (typeof value === 'string') return timelineDayKey(value);
    const date = typeof value === 'number' ? new Date(value) : value;
    return date instanceof Date && Number.isFinite(date.getTime()) ? timelineDayKey(date.toISOString()) : null;
  };
  const lastMessage = (summary as Summary & { lastMessageActivity?: unknown }).lastMessageActivity;
  const started = task?.latestRunStatus === 'pending' ? null : dayKey(task?.latestRunStartedAt);
  const worked = new Set([
    ...(Array.isArray(task?.workDays) ? task.workDays.map(dayKey) : []),
    started,
    started ? dayKey(task?.latestRunFinishedAt) : null,
    dayKey(task?.lastRunAt),
    dayKey(context?.lastRunAt),
    dayKey(lastMessage ?? context?.lastMessageActivity),
  ]);
  const spans: { start: number; end: number }[] = [];
  days.forEach((day, index) => {
    if (!worked.has(day)) return;
    const previous = spans.at(-1);
    if (previous?.end === index) previous.end = index + 1;
    else spans.push({ start: index, end: index + 1 });
  });
  return spans;
}

const statusLabel = (summary: Summary) =>
  ({
    draft: 'Not Started',
    active: 'In Progress',
    paused: 'Paused',
    ready_for_review: 'Ready for review',
    completed: 'Completed',
    cancelled: 'Cancelled',
  })[getTaskStatusBucket(summary)];

export function TaskTimelinePanel(props: Props) {
  const { summaries, days, onOpenTask } = props;
  const conversations = useSessionConversationStore(state => state.conversations);
  const selected = summaries.map(summary => ({ summary, spans: activitySpans(summary, days) }))
    .filter(item => item.spans.length > 0);

  const metadata = (summary: Summary) => (
        <TaskCompactMetadata
          summary={summary}
          conversation={conversations[summary.id]}
          progressLoading={props.loading}
          issueKey={props.issueKeyBySummaryId.get(summary.id)}
          parentTaskLabels={props.parentTaskLabels}
          onOpenParentTask={props.onOpenParentTask}
        />
  );

  return (
    <div
      className="h-full overflow-y-auto rounded-xl border border-neutral-200 bg-white p-3 text-neutral-900 sm:p-5"
      aria-label="Task calendar"
    >
      <div aria-label="Selected calendar week">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-neutral-700">
            {days[0]} – {days[days.length - 1]}
          </h2>
          <div className="flex gap-2 text-xs">
            <button
              type="button"
              onClick={() => props.onChangeWeek(-1)}
              aria-label="Previous calendar week"
              className="rounded border border-neutral-200 px-2 py-1 hover:bg-neutral-50"
            >
              Previous
            </button>
            <button
              type="button"
              onClick={props.onCurrentWeek}
              aria-label="Current calendar week"
              className="rounded border border-neutral-200 px-2 py-1 hover:bg-neutral-50"
            >
              Current
            </button>
            <button
              type="button"
              onClick={() => props.onChangeWeek(1)}
              aria-label="Next calendar week"
              className="rounded border border-neutral-200 px-2 py-1 hover:bg-neutral-50"
            >
              Next
            </button>
          </div>
        </div>
        {selected.length === 0 ? (
          <p className="mb-2 text-sm text-neutral-500" role="status">
            {props.loading ? 'Loading tasks…' : props.hasMoreTasks
              ? 'No activity in the loaded tasks this week. Load more tasks to check older activity.'
              : 'No recorded task activity this week.'}
          </p>
        ) : null}
        <div className="overflow-x-auto rounded-lg border border-neutral-200">
          <div className="min-w-[616px] sm:min-w-[1040px]">
            <div className="flex border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600">
              <span className="hidden w-64 shrink-0 border-r border-neutral-200 px-3 py-2 sm:block">
                Task
              </span>
              <div
                className="grid flex-1"
                style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
              >
                {days.map(day => (
                  <span key={day} className="border-r border-neutral-200 px-1 py-2 text-center sm:px-2">
                    {new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      weekday: 'short',
                    })}
                  </span>
                ))}
              </div>
            </div>
                <VirtualList items={selected} itemKey={item => item.summary.id} estimatedHeight={160}>
                {({ summary, spans }) => (
                    <div
                      key={summary.id}
                      className="flex border-b border-neutral-100 text-sm last:border-b-0"
                    >
                      <div className="hidden w-64 shrink-0 border-r border-neutral-200 px-3 py-2 sm:block">
                        <button
                          type="button"
                          onClick={() => onOpenTask(summary)}
                          className="block w-full text-left hover:underline"
                          title={summary.title}
                        >
                          <span className="block break-words font-semibold text-neutral-900">
                            {summary.title}
                          </span>
                        </button>
                        <TaskCardDetails summary={summary} />
                        {metadata(summary)}
                      </div>
                      <div
                        className="grid flex-1"
                        style={{
                          gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`,
                        }}
                      >
                        {spans.map(({ start, end }) => <div
                          key={start}
                          className="flex min-h-14 items-center px-2"
                          style={{ gridColumn: `${start + 1} / ${end + 1}`, gridRow: 1 }}
                        >
                          <button
                            type="button"
                            onClick={() => onOpenTask(summary)}
                            className="w-full rounded-md bg-indigo-500 px-3 py-1.5 text-left text-xs font-semibold text-white shadow-sm hover:opacity-85"
                            aria-label={`Open ${summary.title}, worked ${days[start]}${end > start + 1 ? ` through ${days[end - 1]}` : ''}`}
                          >
                            <span className="block truncate" title={summary.title}>{summary.title}</span>
                            <span className="hidden sm:inline">{statusLabel(summary)}</span>
                          </button>
                        </div>)}
                      </div>
                    </div>
                )}
                </VirtualList>
          </div>
        </div>
      </div>
    </div>
  );
}
