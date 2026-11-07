import type { ReactNode } from 'react';

import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { AlertTriangle, CircleDot, FolderKanban, ListChecks } from 'lucide-react';

import { ChatParticipantAvatar } from '../chat/shared/ChatParticipantAvatar';
import { TaskChecklistProgress } from './TaskChecklistProgress';
import { getTaskDisplayCategories } from './taskDisplayCategories';
import { getTaskPriority } from './taskMetadata';
import { getTaskExecutionLabel } from './taskStatus';

type ProjectLabel = { name: string; color: string };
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

export function TaskParentCard({
  parentId,
  parent,
  onOpenParentTask,
}: {
  parentId: string;
  parent?: ParentTaskLabel;
  onOpenParentTask: (parentId: string) => void;
}) {
  const name = parent?.name.trim() || 'Parent task unavailable';
  return (
    <button
      type="button"
      className={`${TASK_METADATA_PILL_CLASS} text-left hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/10 disabled:opacity-60`}
      title={`Open parent task: ${name}`}
      aria-label={`Open parent task: ${name}`}
      disabled={!parent?.name.trim()}
      onKeyDown={event => event.stopPropagation()}
      onClick={event => {
        event.preventDefault();
        event.stopPropagation();
        onOpenParentTask(parentId);
      }}
    >
      <ListChecks
        className="h-3 w-3 shrink-0"
        style={{ color: parent?.color }}
        aria-hidden="true"
      />
      <span className="min-w-0 break-words">{name}</span>
    </button>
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
  project: fallbackProject,
  requesterEmail,
  issueKey,
  parentTaskLabels,
  onOpenParentTask,
  showStatus = true,
  conversation,
  progressLoading = false,
}: {
  summary: P1ChatConversationSummary;
  project?: ProjectLabel;
  requesterEmail?: string;
  issueKey?: string;
  parentTaskLabels?: Map<string, ParentTaskLabel>;
  onOpenParentTask?: (parentId: string) => void;
  showStatus?: boolean;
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
  const reference = task?.projectReference as Record<string, unknown> | undefined;
  const parentId =
    typeof reference?.parentId === 'string'
      ? reference.parentId
      : typeof task?.parentTaskId === 'string'
        ? task.parentTaskId
        : '';
  const projectId = typeof reference?.projectId === 'string' ? reference.projectId : '';
  const project =
    reference?.status === 'none'
      ? undefined
      : reference?.status === 'project' && typeof reference.projectName === 'string'
        ? {
            name: reference.projectName,
            color: /^#[0-9A-Fa-f]{6}$/.test(String(reference.projectColor ?? ''))
              ? String(reference.projectColor)
              : '#6366f1',
          }
        : reference?.status === 'unavailable'
          ? undefined
          : fallbackProject;
  const visibleProject =
    project &&
    (reference?.status === 'project' ||
      !['Project loading', 'Project unavailable', 'No Project'].includes(project.name))
      ? project
      : undefined;
  const projectTargetId =
    reference?.status === 'project'
      ? projectId
      : !reference && project && !['Project loading', 'Project unavailable'].includes(project.name)
        ? parentId
        : '';
  const requester =
    requesterEmail ??
    (typeof task?.requestedByEmail === 'string' ? task.requestedByEmail.trim() : '');
  const status = getTaskExecutionLabel(summary);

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
      {categories.slice(0, 2).map(category => (
        <TaskMetadataPill key={category} title={category}>
          <span className="break-words">{category}</span>
        </TaskMetadataPill>
      ))}
      {categories.length > 2 ? (
        <span title={categories.slice(2).join(', ')}>+{categories.length - 2}</span>
      ) : null}
      {parentId &&
      (reference?.parentKind === 'task' || (!reference && !project)) &&
      onOpenParentTask &&
      parentTaskLabels?.get(parentId)?.name.trim() ? (
        <TaskParentCard
          parentId={parentId}
          parent={parentTaskLabels?.get(parentId)}
          onOpenParentTask={onOpenParentTask}
        />
      ) : null}
      {visibleProject ? (
        <TaskMetadataPill
          title={visibleProject.name}
          onActivate={
            projectTargetId && onOpenParentTask
              ? () => onOpenParentTask(projectTargetId)
              : undefined
          }
        >
          <FolderKanban className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">{visibleProject.name}</span>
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
