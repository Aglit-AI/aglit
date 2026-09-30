import type { CSSProperties, ReactNode } from 'react';

import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { CircleDot, FolderKanban, ListChecks } from 'lucide-react';

import { ChatParticipantAvatar } from '../chat/shared/ChatParticipantAvatar';
import { getTaskDisplayCategories } from './taskDisplayCategories';

type ProjectLabel = { name: string; color: string };
export type ParentTaskLabel = { name: string; color?: string };

const TASK_METADATA_PILL_CLASS =
  'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[10px] font-medium leading-[14px] text-neutral-700';

export function TaskMetadataPill({
  children,
  title,
  style,
  onActivate,
}: {
  children: ReactNode;
  title: string;
  style?: CSSProperties;
  onActivate?: () => void;
}) {
  if (onActivate) {
    return (
      <button
        type="button"
        className={`${TASK_METADATA_PILL_CLASS} text-left hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/10`}
        title={title}
        style={style}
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
    <span className={TASK_METADATA_PILL_CLASS} title={title} style={style}>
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
const CATEGORY_COLORS = [
  { backgroundColor: '#eef2ff', color: '#3730a3' },
  { backgroundColor: '#ecfdf5', color: '#065f46' },
  { backgroundColor: '#fffbeb', color: '#92400e' },
  { backgroundColor: '#fff1f2', color: '#9f1239' },
];

export function getTaskAssigneeName(
  summary: P1ChatConversationSummary,
  names?: Map<string, string>
) {
  const context = summary.sessionContext as Record<string, unknown> | undefined;
  const deviceId = typeof context?.deviceId === 'string' ? context.deviceId : '';
  return deviceId ? names?.get(`${deviceId}:${summary.agentId}`) : undefined;
}

export function TaskAssigneeAvatar({ name }: { name?: string }) {
  return name ? <ChatParticipantAvatar name={name} compact /> : null;
}

export function TaskCompactMetadata({
  summary,
  project,
  requesterEmail,
  issueKey,
  parentTaskLabels,
  onOpenParentTask,
  showStatus = true,
}: {
  summary: P1ChatConversationSummary;
  project?: ProjectLabel;
  requesterEmail?: string;
  issueKey?: string;
  parentTaskLabels?: Map<string, ParentTaskLabel>;
  onOpenParentTask?: (parentId: string) => void;
  showStatus?: boolean;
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
  const parentId = typeof task?.parentTaskId === 'string' ? task.parentTaskId : '';
  const requester =
    requesterEmail ??
    (typeof task?.requestedByEmail === 'string' ? task.requestedByEmail.trim() : '');
  const taskStatus = typeof task?.status === 'string' ? task.status : '';
  const runStatus = typeof task?.latestRunStatus === 'string' ? task.latestRunStatus : '';
  const status =
    taskStatus === 'paused'
      ? 'Paused'
      : taskStatus === 'completed'
        ? 'Completed'
        : runStatus === 'running'
          ? 'In Progress'
          : runStatus === 'pending'
            ? 'Queued'
            : 'Not Started';

  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5 text-[10px] font-medium text-neutral-500">
      {issueKey ? (
        <TaskMetadataPill title={issueKey}>
          <ListChecks className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="break-words">{issueKey}</span>
        </TaskMetadataPill>
      ) : null}
      {showStatus && status ? (
        <span className="inline-flex shrink-0 items-center gap-1 capitalize" title={status}>
          <CircleDot className="h-3 w-3" aria-hidden="true" />
          {status}
        </span>
      ) : null}
      {categories.map(category => {
        const color =
          CATEGORY_COLORS[
            Array.from(category).reduce((hash, character) => hash + character.charCodeAt(0), 0) %
              CATEGORY_COLORS.length
          ];
        return (
          <TaskMetadataPill key={category} style={color} title={category}>
            <span className="break-words">{category}</span>
          </TaskMetadataPill>
        );
      })}
      {parentId && !project && onOpenParentTask ? (
        <TaskParentCard
          parentId={parentId}
          parent={parentTaskLabels?.get(parentId)}
          onOpenParentTask={onOpenParentTask}
        />
      ) : null}
      {project ? (
        <TaskMetadataPill
          title={project.name}
          onActivate={parentId && onOpenParentTask ? () => onOpenParentTask(parentId) : undefined}
        >
          <FolderKanban
            className="h-3 w-3 shrink-0"
            style={{ color: project.color }}
            aria-hidden="true"
          />
          <span className="break-words">{project.name}</span>
        </TaskMetadataPill>
      ) : null}
      {requester ? (
        <span
          className="w-full min-w-0 break-words text-[10px] font-normal leading-4 text-neutral-500"
          title={`Requested by ${requester}`}
          aria-label={`Requested by ${requester}`}
        >
          {requester}
        </span>
      ) : null}
    </div>
  );
}
