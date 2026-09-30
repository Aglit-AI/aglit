import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { CircleDot, FolderKanban } from 'lucide-react';

import { ChatParticipantAvatar } from '../chat/shared/ChatParticipantAvatar';

type ProjectLabel = { name: string; color: string };
const CATEGORY_COLORS = [
  { backgroundColor: '#eef2ff', color: '#3730a3' },
  { backgroundColor: '#ecfdf5', color: '#065f46' },
  { backgroundColor: '#fffbeb', color: '#92400e' },
  { backgroundColor: '#fff1f2', color: '#9f1239' },
];

export function TaskAssigneeAvatar({ name }: { name?: string }) {
  return name ? <ChatParticipantAvatar name={name} compact /> : null;
}

export function TaskCompactMetadata({
  summary,
  project,
}: {
  summary: P1ChatConversationSummary;
  project?: ProjectLabel;
}) {
  const context = summary.sessionContext;
  const task = context && typeof context === 'object' &&
    'task' in context && context.task && typeof context.task === 'object'
    ? context.task as Record<string, unknown> : null;
  const category = Array.isArray(task?.categories)
    ? task.categories.find((value): value is string => typeof value === 'string' && !!value.trim())
    : undefined;
  const categoryColor = category
    ? CATEGORY_COLORS[Array.from(category).reduce((hash, character) => hash + character.charCodeAt(0), 0) % CATEGORY_COLORS.length]
    : undefined;
  const requester = typeof task?.requestedByEmail === 'string' ? task.requestedByEmail.trim() : '';
  const status = typeof task?.status === 'string' ? task.status : '';

  return (
    <div className="mt-2 flex min-w-0 items-center gap-1.5 text-[10px] font-medium text-neutral-500">
      {status ? <span className="inline-flex shrink-0 items-center gap-1 capitalize" title={status}>
        <CircleDot className="h-3 w-3" aria-hidden="true" />{status}
      </span> : null}
      {category ? <span className="max-w-20 truncate rounded border border-transparent px-1.5 py-0.5" style={categoryColor} title={category}>{category}</span> : null}
      {project ? <span className="inline-flex min-w-0 max-w-28 items-center gap-1 rounded border border-neutral-200 bg-neutral-50 px-1.5 py-0.5" title={project.name}>
        <FolderKanban className="h-3 w-3 shrink-0" style={{ color: project.color }} aria-hidden="true" />
        <span className="truncate">{project.name}</span>
      </span> : null}
      {requester ? <span className="ml-auto min-w-0 truncate text-right text-neutral-500" title={`Requested by ${requester}`} aria-label={`Requested by ${requester}`}>
        {requester}
      </span> : null}
    </div>
  );
}