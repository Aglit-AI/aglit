import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { ListChecks, Loader2 } from 'lucide-react';

import { useSessionTodoProgress } from '../../stores/sessionTodoProgressStore';
import { readTaskCompletionStatus, resolveSessionTaskId } from '../../utils/persistedTaskTitle';
import { TaskCompletionIndicator } from './TaskCompletionIndicator';
import { getTaskTodoProgress } from './taskMetadata';

type Props = {
  summary: P1ChatConversationSummary;
  conversation?: { sessionContext?: unknown };
  loading?: boolean;
  compact?: boolean;
  todosOnly?: boolean;
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const validPercentage = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;

const REASONS: Record<string, string> = {
  original_acceptance_scope_unavailable: 'Original acceptance scope unavailable',
  original_delivery_scope_unavailable: 'Original delivery scope unavailable',
  empty_original_scope: 'Original scope is empty',
};

function describeMeasure(name: string, measure: Record<string, unknown> | null): string {
  const percentage = validPercentage(measure?.percentageComplete);
  return `${name}: ${percentage === null ? 'unavailable' : `${percentage}%`}`;
}

// Acceptance progress comes from the bounded task list, never mutable checklist counts or status.
export function TaskChecklistProgress(props: Props) {
  const { summary, conversation, loading = false, compact = false } = props;
  const context = record(summary.sessionContext);
  const task = record(context?.task);
  const chatTarget = record(task?.chatTarget);
  const chatEmployeeId =
    typeof chatTarget?.employeeId === 'string' ? chatTarget.employeeId : summary.employeeId;
  const chatSessionId = typeof chatTarget?.sessionId === 'string'
    ? chatTarget.sessionId
    : typeof context?.chatSessionId === 'string'
      ? context.chatSessionId
      : task ? undefined : summary.id;
  const liveCounts = useSessionTodoProgress(chatEmployeeId, chatSessionId);
  const savedCounts = getTaskTodoProgress(summary, conversation);
  const checklist =
    liveCounts && liveCounts.latestTodoUpdate >= (savedCounts?.latestTodoUpdate ?? 0)
      ? liveCounts
      : savedCounts;
  if (props.todosOnly) {
    return checklist && checklist.total > 0 ? (
      <span className="shrink-0 whitespace-nowrap border-l border-neutral-300 pl-1.5 tabular-nums dark:border-neutral-700"
        aria-label={`${checklist.completed} of ${checklist.total} todos resolved`}>
        {checklist.completed}/{checklist.total} todos
      </span>
    ) : null;
  }
  const checklistMetadata = checklist && checklist.total > 0 ? (
    <span className="block text-[10px] text-neutral-500">
      Checklist: {checklist.completed}/{checklist.total} resolved
    </span>
  ) : null;
  const progress = record(task?.progress);
  const percentage = validPercentage(task?.percentageComplete);
  const completed = progress?.completed;
  const total = progress?.total;
  const acceptanceCounts =
    typeof completed === 'number' &&
    Number.isInteger(completed) &&
    completed >= 0 &&
    typeof total === 'number' &&
    Number.isInteger(total) &&
    total > 0 &&
    completed <= total
      ? { completed, total }
      : null;
  if (compact) {
    const tracksAcceptance = progress?.basis === 'accepted_canonical_deliverables';
    const counts = tracksAcceptance ? acceptanceCounts : checklist;
    const countPercent = counts && counts.total > 0 ? (counts.completed / counts.total) * 100 : null;
    const percent = tracksAcceptance ? percentage ?? countPercent : countPercent;
    const taskCompletionStatus = readTaskCompletionStatus(task);
    const indicator = checklist || taskCompletionStatus ? (
      <TaskCompletionIndicator taskId={resolveSessionTaskId(summary)} taskCompletionStatus={taskCompletionStatus}
        progress={checklist?.total ? checklist.completed / checklist.total : 0} sizeClass="h-4 w-4" iconSize={11} />
    ) : null;
    if (percent === null) return indicator;
    const unit = tracksAcceptance ? 'tasks' : 'todos';
    const label = counts ? `${counts.completed}/${counts.total} ${unit}` : `${percent}%`;
    return (
      <span
        role="progressbar"
        aria-label={tracksAcceptance ? 'Task acceptance progress' : 'Todo progress'}
        aria-valuemin={0}
        aria-valuemax={counts?.total ?? 100}
        aria-valuenow={counts?.completed ?? percent}
        aria-valuetext={
          counts
            ? `${counts.completed} of ${counts.total} ${unit} ${tracksAcceptance ? 'accepted' : 'resolved'}`
            : `${percent}% complete`
        }
        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular-nums text-neutral-600"
      >
        {indicator}
        {tracksAcceptance && <svg aria-hidden="true" viewBox="0 0 56 6" className="h-1.5 w-14 shrink-0">
          <rect width="56" height="6" rx="3" className="fill-neutral-200" />
          <rect
            width={56 * (percent / 100)}
            height="6"
            rx="3"
            className={percent === 100 ? 'fill-emerald-600' : 'fill-neutral-900'}
          />
        </svg>}
        <span>{label}</span>
      </span>
    );
  }
  const isLoading =
    loading && !Object.prototype.hasOwnProperty.call(task ?? {}, 'percentageComplete');
  const stageLabels = progress
    ? [
        describeMeasure('Implementation', record(progress.implementation)),
        describeMeasure('Review', record(progress.review)),
        describeMeasure('Deployment', record(progress.deployment)),
      ]
    : [];
  const details = [
    typeof progress?.reason === 'string'
      ? (REASONS[progress.reason] ?? 'Canonical evidence unavailable')
      : null,
    ...stageLabels,
    typeof progress?.asOf === 'string' ? `Observed: ${progress.asOf}` : null,
    typeof progress?.sourceAsOf === 'string' ? `Evidence: ${progress.sourceAsOf}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  const stages = stageLabels.length ? (
    <span className="block text-[10px] text-neutral-500" title={details}>
      {stageLabels.join(' · ')}
    </span>
  ) : null;
  if (percentage === null) {
    const label = isLoading ? 'Loading progress' : 'Progress unavailable';
    return (
      <span title={details || undefined}>
        <span className="inline-flex items-center gap-1.5 text-[10px] text-neutral-500">
          {isLoading ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <ListChecks className="h-3 w-3" aria-hidden="true" />
          )}
          <span>{label}</span>
        </span>
        {typeof progress?.reason === 'string' ? (
          <span className="block text-[10px] text-neutral-500">
            {REASONS[progress.reason] ?? 'Canonical evidence unavailable'}
          </span>
        ) : null}
        {checklistMetadata}
        {stages}
      </span>
    );
  }
  const outcome =
    progress?.basis === 'accepted_canonical_deliverables'
      ? 'delivered'
      : 'complete';
  const counts = acceptanceCounts ? `${acceptanceCounts.completed}/${acceptanceCounts.total} · ` : '';
  const label = `${counts}${percentage}% ${outcome}`;
  return (
    <span>
      <span
        className="inline-flex min-w-0 items-center gap-1.5 text-[10px] text-neutral-500"
        title={[label, details].filter(Boolean).join('\n')}
      >
        <ListChecks className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span
          role="progressbar"
          aria-label="Acceptance progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percentage}
          aria-valuetext={label}
          className="h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-neutral-200"
        >
          <span
            className={`block h-full rounded-full ${percentage === 100 ? 'bg-emerald-600' : 'bg-neutral-900'}`}
            style={{ width: `${percentage}%` }}
          />
        </span>
        <span className="tabular-nums">{label}</span>
      </span>
      {checklistMetadata}
      {stages}
    </span>
  );
}
