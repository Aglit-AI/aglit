import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';
import { ExpandableText } from '@/components/shared/ExpandableText';

import { CheckCircle2, Circle, CircleDot, XCircle } from 'lucide-react';

export interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'processing' | 'completed' | 'cancelled';
  cancelledType?: string;
  cancelledReason?: string;
  completionSummary?: string;
}

interface TodoListSnapshotProps {
  todos: TodoItem[];
  maxItems?: number;
}

/** Renders a snapshot of the todo list as it was at a point in time */
export const TodoListSnapshot = memo(({ todos, maxItems = 10 }: TodoListSnapshotProps) => {
  const { t } = useTypedTranslation();
  const displayTodos = todos.slice(0, maxItems);
  const hasMore = todos.length > maxItems;

  if (todos.length === 0) {
    return (
      <div className="rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-center text-[10px] text-muted-foreground">
        {t('toolResponse.noTodosInList')}
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded border border-border/70 bg-muted/25 text-foreground">
      <div className="divide-y divide-border/60">
        {displayTodos.map(todo => (
          <TodoItemRow key={todo.id} item={todo} />
        ))}
      </div>
      {hasMore && (
        <div className="border-t border-border/60 px-2 py-1 text-[10px] text-muted-foreground">
          {t('toolResponse.moreItems', { count: todos.length - maxItems })}
        </div>
      )}
    </div>
  );
});
TodoListSnapshot.displayName = 'TodoListSnapshot';

interface TodoItemRowProps {
  item: TodoItem;
}

/** Renders a single todo item row with status icon and content */
const TodoItemRow = memo(({ item }: TodoItemRowProps) => {
  const { t } = useTypedTranslation();
  const StatusIcon = () => {
    switch (item.status) {
      case 'completed':
        return (
          <CheckCircle2 size={12} className="shrink-0 text-emerald-600 dark:text-emerald-300" />
        );
      case 'cancelled':
        return <XCircle size={12} className="shrink-0 text-rose-600 dark:text-rose-300" />;
      case 'in_progress':
      case 'processing':
        return (
          <CircleDot size={12} className="shrink-0 animate-pulse text-sky-600 dark:text-sky-300" />
        );
      case 'pending':
      default:
        return <Circle size={12} className="shrink-0 text-muted-foreground" />;
    }
  };

  const getStatusLabel = () => {
    switch (item.status) {
      case 'completed':
        return t('chat.todoStatus.done');
      case 'cancelled':
        if (item.cancelledType === 'not_possible') return t('chat.todoStatus.notPossible');
        if (item.cancelledType === 'no_longer_needed') return t('chat.todoStatus.noLongerNeeded');
        if (item.cancelledType === 'blocked') return t('chat.todoStatus.blocked');
        if (item.cancelledType === 'error') return t('chat.todoStatus.error');
        return t('chat.todoStatus.cancelled');
      case 'in_progress':
      case 'processing':
        return t('chat.todoStatus.inProgress');
      default:
        return t('chat.todoStatus.pending');
    }
  };

  return (
    <div className="flex items-start gap-1.5 px-2 py-1.5">
      <div className="pt-0.5">
        <StatusIcon />
      </div>
      <div className="flex-1 min-w-0">
        <ExpandableText
          text={item.content || t('toolResponse.noContent')}
          title="To-do"
          className={`text-[10px] leading-relaxed ${
            item.status === 'completed' || item.status === 'cancelled'
              ? 'text-muted-foreground'
              : 'text-foreground'
          }`}
        />
        {item.status === 'completed' && item.completionSummary ? (
          <ExpandableText text={item.completionSummary} title="To-do completion" className="mt-0.5 text-[9px] leading-relaxed text-neutral-600 dark:text-neutral-400" />
        ) : null}
        {item.status === 'cancelled' && item.cancelledReason && (
          <ExpandableText text={`${t('toolResponse.reason')}: ${item.cancelledReason}`} title="To-do cancellation" className="mt-0.5 text-[9px] italic text-muted-foreground" />
        )}
      </div>
      {item.status === 'completed' ? null : (
        <span className="inline-flex shrink-0 items-center text-[9px] font-medium text-muted-foreground">
          {getStatusLabel()}
        </span>
      )}
    </div>
  );
});
TodoItemRow.displayName = 'TodoItemRow';
