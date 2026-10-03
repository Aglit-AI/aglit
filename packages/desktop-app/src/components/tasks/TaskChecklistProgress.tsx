import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { ListChecks, Loader2 } from 'lucide-react';

import { getTaskTodoProgress } from './taskMetadata';

type Props = {
  summary: P1ChatConversationSummary;
  conversation?: { sessionContext?: unknown };
  loading?: boolean;
};

function getChecklistSummary({ summary, conversation }: Props): Record<string, unknown> | null {
  const record = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const context = record(summary.sessionContext);
  const task = record(context?.task);
  return (
    record(record(conversation?.sessionContext)?.todoSummary) ??
    record(context?.todoSummary) ??
    record(task?.todoSummary)
  );
}

// A running task has no measurable progress until its persisted checklist is available.
export function TaskChecklistProgress(props: Props) {
  const { summary, conversation, loading = false } = props;
  const progress = getTaskTodoProgress(summary, conversation);
  if (!progress) {
    const checklist = getChecklistSummary(props);
    const label = loading
      ? 'Loading progress'
      : checklist?.total === 0
        ? 'No checklist'
        : 'Progress unavailable';
    return (
      <span className="inline-flex items-center gap-1.5 text-[10px] text-neutral-500">
        {loading ? (
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
        ) : (
          <ListChecks className="h-3 w-3" aria-hidden="true" />
        )}
        <span>{label}</span>
      </span>
    );
  }
  // The canonical resolver includes cancelled todos as resolved. Keep the label truthful.
  const label = `${progress.completed} of ${progress.total} todos resolved`;
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1.5 text-[10px] text-neutral-500"
      title={label}
    >
      <ListChecks className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span
        role="progressbar"
        aria-label="Checklist progress"
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.completed}
        aria-valuetext={label}
        className="h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-neutral-200"
      >
        <span
          className={`block h-full rounded-full ${progress.completed === progress.total ? 'bg-emerald-600' : 'bg-neutral-900'}`}
          style={{ width: `${progress.percent}%` }}
        />
      </span>
      <span className="tabular-nums">
        {progress.completed}/{progress.total} resolved
      </span>
    </span>
  );
}
