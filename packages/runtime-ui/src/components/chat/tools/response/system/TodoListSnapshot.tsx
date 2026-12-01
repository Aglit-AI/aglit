import { memo } from 'react';

import { Square, SquareCheck, SquareDot, SquareX } from 'lucide-react';

import { ExpandableText } from '@/components/shared/ExpandableText';

export interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'processing' | 'completed' | 'cancelled';
  cancelledType?: string;
  cancelledReason?: string;
  completionSummary?: string;
}

/** What this tool call did to an item, shown next to it in plain words. */
export type TodoChange = 'added' | 'checked' | 'cancelled' | 'reopened';

type TodoCounts = {
  total: number;
  completed: number;
  pending?: number;
  inProgress?: number;
  cancelled?: number;
};

interface TodoListSnapshotProps {
  todos: TodoItem[];
  maxItems?: number;
  changes?: Readonly<Record<string, TodoChange>>;
}

const CHANGE_LABELS: Record<TodoChange, string> = {
  added: 'Added',
  checked: 'Checked off',
  cancelled: 'Cancelled now',
  reopened: 'Reopened',
};

const CANCELLED_LABELS: Record<string, string> = {
  not_possible: 'Not possible',
  no_longer_needed: 'No longer needed',
  blocked: 'Blocked',
  error: 'Failed',
};

export const normalizeTodoStatus = (status: unknown): TodoItem['status'] => {
  switch (String(status ?? '').trim().toLowerCase()) {
    case 'completed':
    case 'complete':
    case 'done':
      return 'completed';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    case 'in_progress':
    case 'in progress':
      return 'in_progress';
    case 'processing':
      return 'processing';
    default:
      return 'pending';
  }
};

/** Plain-word status for one checklist item. */
export const todoStatusWord = (item: Pick<TodoItem, 'status' | 'cancelledType'>): string => {
  switch (item.status) {
    case 'completed':
      return 'Done';
    case 'cancelled':
      return CANCELLED_LABELS[item.cancelledType ?? ''] ?? 'Cancelled';
    case 'in_progress':
    case 'processing':
      return 'In progress';
    default:
      return 'Not started';
  }
};

const readCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

/** Read a recorded summary, or count the items when no summary was returned. */
export const resolveTodoCounts = (summary: unknown, todos: TodoItem[]): TodoCounts | null => {
  const record = summary && typeof summary === 'object' ? (summary as Record<string, unknown>) : null;
  const total = readCount(record?.total);
  const completed = readCount(record?.completed);
  if (total !== undefined && completed !== undefined) {
    return {
      total,
      completed,
      pending: readCount(record?.pending),
      inProgress:
        readCount(record?.inProgress) !== undefined || readCount(record?.processing) !== undefined
          ? (readCount(record?.inProgress) ?? 0) + (readCount(record?.processing) ?? 0)
          : undefined,
      cancelled: readCount(record?.cancelled),
    };
  }
  if (todos.length === 0) return null;
  return {
    total: todos.length,
    completed: todos.filter(todo => todo.status === 'completed').length,
    pending: todos.filter(todo => todo.status === 'pending').length,
    inProgress: todos.filter(todo => todo.status === 'in_progress' || todo.status === 'processing').length,
    cancelled: todos.filter(todo => todo.status === 'cancelled').length,
  };
};

/** "1 of 4 done · 1 in progress · 1 not started · 1 cancelled" */
export const describeTodoCounts = (counts: TodoCounts): string =>
  [
    `${counts.completed} of ${counts.total} done`,
    counts.inProgress ? `${counts.inProgress} in progress` : '',
    counts.pending ? `${counts.pending} not started` : '',
    counts.cancelled ? `${counts.cancelled} cancelled` : '',
  ]
    .filter(Boolean)
    .join(' · ');

/** Renders the checklist as it was recorded by one tool call. */
export const TodoListSnapshot = memo(({ todos, maxItems = 10, changes }: TodoListSnapshotProps) => {
  // Keep changed items visible even when the list is longer than the preview.
  const changed = changes ? todos.filter(todo => changes[todo.id]) : [];
  const ordered = changed.length > 0 && todos.length > maxItems
    ? [...changed, ...todos.filter(todo => !changes?.[todo.id])]
    : todos;
  const displayTodos = ordered.slice(0, maxItems);
  const seenTodoKeys = new Map<string, number>();
  const hiddenCount = todos.length - displayTodos.length;

  if (todos.length === 0) {
    return (
      <p className="rounded border tool-preview-border tool-preview-raised px-2 py-1.5 text-[10px] tool-preview-secondary">
        The checklist is empty.
      </p>
    );
  }

  return (
    <div className="overflow-hidden rounded border tool-preview-border tool-preview-raised tool-preview-text">
      <ul className="divide-y tool-preview-divide" aria-label="Checklist">
        {displayTodos.map((todo, index) => {
          const count = seenTodoKeys.get(todo.id) ?? 0;
          seenTodoKeys.set(todo.id, count + 1);
          return (
            <TodoItemRow
              key={count === 0 ? todo.id : `${todo.id}:${index}`}
              item={todo}
              change={changes?.[todo.id]}
            />
          );
        })}
      </ul>
      {hiddenCount > 0 && (
        <p className="border-t tool-preview-border px-2 py-1 text-[10px] tool-preview-secondary">
          {hiddenCount} more {hiddenCount === 1 ? 'item' : 'items'} in Response.
        </p>
      )}
    </div>
  );
});
TodoListSnapshot.displayName = 'TodoListSnapshot';

const StatusIcon = ({ status }: { status: TodoItem['status'] }) => {
  switch (status) {
    case 'completed':
      return <SquareCheck size={12} aria-hidden className="shrink-0 tool-preview-text-success" />;
    case 'cancelled':
      return <SquareX size={12} aria-hidden className="shrink-0 tool-preview-text-danger" />;
    case 'in_progress':
    case 'processing':
      return <SquareDot size={12} aria-hidden className="shrink-0 tool-preview-text-info" />;
    default:
      return <Square size={12} aria-hidden className="shrink-0 tool-preview-secondary" />;
  }
};

/** One checklist row: checkbox icon, item text, and its status in words. */
const TodoItemRow = memo(({ item, change }: { item: TodoItem; change?: TodoChange }) => {
  const statusWord = todoStatusWord(item);
  const resolved = item.status === 'completed' || item.status === 'cancelled';
  return (
    <li className="flex items-start gap-1.5 px-2 py-1.5" aria-label={`${statusWord}: ${item.content}`}>
      <span className="pt-0.5">
        <StatusIcon status={item.status} />
      </span>
      <div className="min-w-0 flex-1">
        <ExpandableText
          text={item.content || 'No item text recorded.'}
          title="To-do"
          className={`text-[10px] leading-[14px] ${resolved ? 'tool-preview-secondary' : 'tool-preview-text'}`}
        />
        {item.status === 'completed' && item.completionSummary ? (
          <ExpandableText
            text={item.completionSummary}
            title="To-do completion"
            className="mt-0.5 text-[9px] leading-[13px] tool-preview-secondary"
          />
        ) : null}
        {item.status === 'cancelled' && item.cancelledReason ? (
          <ExpandableText
            text={`Reason: ${item.cancelledReason}`}
            title="To-do cancellation"
            className="mt-0.5 text-[9px] leading-[13px] tool-preview-secondary"
          />
        ) : null}
      </div>
      <span className="flex shrink-0 flex-col items-end gap-0.5 text-[9px] leading-[12px]">
        <span className={item.status === 'completed' ? 'tool-preview-text-success' : 'tool-preview-secondary'}>
          {statusWord}
        </span>
        {change ? <span className="font-semibold tool-preview-text">{CHANGE_LABELS[change]}</span> : null}
      </span>
    </li>
  );
});
TodoItemRow.displayName = 'TodoItemRow';
