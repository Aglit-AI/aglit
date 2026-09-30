import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { CircleDot, FolderKanban, ListTree } from 'lucide-react';

import { ChatParticipantAvatar } from '../chat/shared/ChatParticipantAvatar';

type ProjectLabel = { name: string; color: string };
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
  onOpenParentTask,
}: {
  summary: P1ChatConversationSummary;
  project?: ProjectLabel;
  requesterEmail?: string;
  onOpenParentTask?: (parentId: string) => void;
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
  const categories = Array.isArray(task?.categories)
    ? task.categories.filter(
        (value): value is string => typeof value === 'string' && !!value.trim()
      )
    : [];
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
      {status ? (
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
          <span
            key={category}
            className="max-w-20 shrink-0 truncate rounded border border-transparent px-1.5 py-0.5"
            style={color}
            title={category}
          >
            {category}
          </span>
        );
      })}
      {parentId && onOpenParentTask ? (
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-neutral-100"
          title={`Open parent task ${parentId}`}
          aria-label={`Open parent task ${parentId}`}
          onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            onOpenParentTask(parentId);
          }}
        >
          <ListTree className="h-3 w-3" aria-hidden="true" />
        </button>
      ) : null}
      {project ? (
        <span
          className="inline-flex min-w-0 max-w-28 items-center gap-1 rounded border border-neutral-200 bg-neutral-50 px-1.5 py-0.5"
          title={project.name}
        >
          <FolderKanban
            className="h-3 w-3 shrink-0"
            style={{ color: project.color }}
            aria-hidden="true"
          />
          <span className="truncate">{project.name}</span>
        </span>
      ) : null}
      {requester ? (
        <span
          className="ml-auto shrink-0"
          title={`Requested by ${requester}`}
          aria-label={`Requested by ${requester}`}
        >
          <ChatParticipantAvatar name={requester} compact />
        </span>
      ) : null}
    </div>
  );
}
