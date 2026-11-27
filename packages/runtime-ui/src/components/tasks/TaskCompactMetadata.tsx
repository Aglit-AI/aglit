import type { ReactNode } from 'react';

import type { P1ChatConversationSummary, SessionModelUsage } from '@aglit-ai/types';
import { AlertTriangle, CircleDot, ListChecks } from 'lucide-react';

import { ChatParticipantAvatar } from '../chat/shared/ChatParticipantAvatar';
import { formatUsageCost } from '../chat/shared/UsageSummary';
import { TaskChecklistProgress } from './TaskChecklistProgress';
import { getTaskDisplayCategories } from './taskDisplayCategories';
import { getTaskPriority } from './taskMetadata';
import { getTaskExecutionLabel } from './taskStatus';

export type ParentTaskLabel = { name: string; color?: string };

const TASK_METADATA_PILL_CLASS =
  'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[10px] font-medium leading-[14px] text-neutral-700';

export function TaskMetadataPill({
  children,
  title,
  onActivate,
}: {
  children: ReactNode;
  title: string;
  onActivate?: () => void;
}) {
  if (onActivate) {
    return (
      <button
        type="button"
        className={`${TASK_METADATA_PILL_CLASS} text-left hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/10`}
        title={title}
        onKeyDown={event => event.stopPropagation()}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          onActivate();
        }}
      >
        {children}
      </button>
    );
  }
  return (
    <span className={TASK_METADATA_PILL_CLASS} title={title}>
      {children}
    </span>
  );
}

export function getTaskAssigneeName(
  summary: P1ChatConversationSummary,
  names?: Map<string, string>
) {
  const context = summary.sessionContext as Record<string, unknown> | undefined;
  const deviceId = typeof context?.deviceId === 'string' ? context.deviceId : '';
  return deviceId ? names?.get(`${deviceId}:${summary.employeeId}`) : undefined;
}

export function TaskAssigneeAvatar({ name }: { name?: string }) {
  return name ? <ChatParticipantAvatar name={name} compact /> : null;
}

export function TaskCompactMetadata({
  summary,
  requesterEmail,
  issueKey,
  parentTaskLabels,
  onOpenParentTask,
  showStatus = true,
  showUsage,
  conversation,
  progressLoading = false,
}: {
  summary: P1ChatConversationSummary;
  requesterEmail?: string;
  issueKey?: string;
  parentTaskLabels?: Map<string, ParentTaskLabel>;
  onOpenParentTask?: (parentId: string) => void;
  showStatus?: boolean;
  showUsage?: 'cost' | 'tokens-and-cost';
  conversation?: { sessionContext?: unknown };
  progressLoading?: boolean;
}) {
  const context = summary.sessionContext;
  const task =
    context &&
    typeof context === 'object' &&
    'task' in context &&
    context.task &&
    typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  const categories = getTaskDisplayCategories(task?.categories);
  const priority = getTaskPriority(summary)?.toUpperCase();
  const reference = task?.parentTaskReference as Record<string, unknown> | undefined;
  const parentId =
    typeof reference?.parentId === 'string'
      ? reference.parentId
      : typeof task?.parentTaskId === 'string'
        ? task.parentTaskId
        : '';
  const parent =
    parentId && parentId !== task?.id && parentId !== summary.id
      ? parentTaskLabels?.get(parentId) ??
        (typeof reference?.parentName === 'string'
          ? {
              name: reference.parentName,
              color: typeof reference.parentColor === 'string' ? reference.parentColor : undefined,
            }
          : undefined)
      : undefined;
  const requester =
    requesterEmail ??
    (typeof task?.requestedByEmail === 'string' ? task.requestedByEmail.trim() : '');
  const status = getTaskExecutionLabel(summary);
  const usage = task?.usage as SessionModelUsage | undefined;
  const estimatedCost = usage?.estimatedCostUsd;

  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5 text-[10px] font-medium text-neutral-500">
      {issueKey ? (
        <TaskMetadataPill title={issueKey}>
          <ListChecks className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="break-words">{issueKey}</span>
        </TaskMetadataPill>
      ) : null}
      {showStatus && status && status !== 'Execution unavailable' ? (
        <span className="inline-flex shrink-0 items-center gap-1" title={status}>
          {status === 'Needs input' || status === 'Approval needed' ? (
            <AlertTriangle className="h-3 w-3 text-amber-600" aria-hidden="true" />
          ) : <CircleDot className="h-3 w-3" aria-hidden="true" />}
          {status}
        </span>
      ) : null}
      {priority ? (
        <TaskMetadataPill title={`Priority ${priority}`}>{priority}</TaskMetadataPill>
      ) : null}
      {showUsage === 'tokens-and-cost' && usage ? (
        <span className="tabular-nums">
          {(usage.inputTokens + usage.outputTokens).toLocaleString()} tokens
        </span>
      ) : null}
      {showUsage && typeof estimatedCost === 'number' && Number.isFinite(estimatedCost) ? (
        <span className="shrink-0 whitespace-nowrap tabular-nums" title="Estimated model cost (USD)">
          Est. {formatUsageCost(estimatedCost)}
        </span>
      ) : null}
      {categories.slice(0, 2).map(category => (
        <TaskMetadataPill key={category} title={category}>
          <span className="break-words">{category}</span>
        </TaskMetadataPill>
      ))}
      {categories.length > 2 ? (
        <span title={categories.slice(2).join(', ')}>+{categories.length - 2}</span>
      ) : null}
      {parent?.name.trim() && onOpenParentTask ? (
        <TaskMetadataPill
          title={`Parent task: ${parent.name}`}
          onActivate={parentTaskLabels?.has(parentId) ? () => onOpenParentTask(parentId) : undefined}
        >
          <ListChecks className="h-3 w-3 shrink-0" style={{ color: parent.color ?? '#6366f1' }} aria-hidden="true" />
          <span className="min-w-0 break-words">{parent.name}</span>
        </TaskMetadataPill>
      ) : null}
      {requester ? (
        <span
          className="min-w-0 truncate text-[10px] font-normal leading-4 text-neutral-500"
          title={`Requested by ${requester}`}
          aria-label={`Requested by ${requester}`}
        >
          {requester}
        </span>
      ) : null}
      <span className="min-w-0">
        <TaskChecklistProgress
          summary={summary}
          conversation={conversation}
          loading={progressLoading}
          compact
        />
      </span>
    </div>
  );
}
