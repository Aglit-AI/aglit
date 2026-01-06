import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle2, Circle, CircleDot, XCircle } from 'lucide-react';

export interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'processing' | 'completed' | 'cancelled';
  cancelledType?: string;
  cancelledReason?: string;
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

  // Count by status
  const counts = todos.reduce(
    (acc, todo) => {
      if (todo.status === 'completed') acc.completed++;
      else if (todo.status === 'cancelled') acc.cancelled++;
      else if (todo.status === 'in_progress' || todo.status === 'processing') acc.inProgress++;
      else acc.pending++;
      return acc;
    },
    { completed: 0, cancelled: 0, inProgress: 0, pending: 0 }
  );

  if (todos.length === 0) {
    return (
      <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5 text-center text-[10px] text-slate-400">
        {t('toolResponse.noTodosInList')}
      </div>
    );
  }

  return (
    <div className="rounded border border-slate-700/60 bg-slate-900/60 overflow-hidden">
      <div className="divide-y divide-slate-700/40">
        {displayTodos.map(todo => (
          <TodoItemRow key={todo.id} item={todo} />
        ))}
      </div>
      {hasMore && (
        <div className="px-2 py-1 text-[10px] text-slate-500 border-t border-slate-700/40 bg-slate-800/30">
          {t('toolResponse.moreItems', { count: todos.length - maxItems })}
        </div>
      )}
      <div className="px-2 py-1 text-[10px] text-slate-400 border-t border-slate-700/40 bg-slate-800/30 flex gap-2">
        <span className="text-emerald-400">
          {t('toolResponse.countDone', { count: counts.completed })}
        </span>
        {counts.inProgress > 0 && (
          <span className="text-sky-400">
            {t('toolResponse.countInProgress', { count: counts.inProgress })}
          </span>
        )}
        <span className="text-slate-400">
          {t('toolResponse.countPending', { count: counts.pending })}
        </span>
        {counts.cancelled > 0 && (
          <span className="text-rose-400">
            {t('toolResponse.countCancelled', { count: counts.cancelled })}
          </span>
        )}
      </div>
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
        return <CheckCircle2 size={12} className="text-emerald-400 shrink-0" />;
      case 'cancelled':
        return <XCircle size={12} className="text-rose-400 shrink-0" />;
      case 'in_progress':
      case 'processing':
        return <CircleDot size={12} className="text-sky-400 shrink-0 animate-pulse" />;
      case 'pending':
      default:
        return <Circle size={12} className="text-slate-400 shrink-0" />;
    }
  };

  const getStatusColor = () => {
    switch (item.status) {
      case 'completed':
        return 'border-emerald-500/30 bg-emerald-500/5';
      case 'cancelled':
        return 'border-rose-500/30 bg-rose-500/5';
      case 'in_progress':
      case 'processing':
        return 'border-sky-500/30 bg-sky-500/5';
      default:
        return '';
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

  const getStatusBadgeColor = () => {
    switch (item.status) {
      case 'completed':
        return 'bg-emerald-500/20 text-emerald-300';
      case 'cancelled':
        return 'bg-rose-500/20 text-rose-300';
      case 'in_progress':
      case 'processing':
        return 'bg-sky-500/20 text-sky-300';
      default:
        return 'bg-slate-500/20 text-slate-300';
    }
  };

  return (
    <div className={`px-2 py-1.5 flex items-start gap-1.5 ${getStatusColor()}`}>
      <div className="pt-0.5">
        <StatusIcon />
      </div>
      <div className="flex-1 min-w-0">
        <p
          className={`text-[10px] leading-relaxed break-words ${
            item.status === 'completed' || item.status === 'cancelled'
              ? 'text-slate-300/80'
              : 'text-slate-200'
          }`}
        >
          {item.content || (
            <span className="italic text-slate-500">{t('toolResponse.noContent')}</span>
          )}
        </p>
        {item.status === 'cancelled' && item.cancelledReason && (
          <p className="mt-0.5 text-[9px] text-rose-300/80 italic">
            {t('toolResponse.reason')}: {item.cancelledReason}
          </p>
        )}
      </div>
      <span
        className={`shrink-0 inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-medium ${getStatusBadgeColor()}`}
      >
        {getStatusLabel()}
      </span>
    </div>
  );
});
TodoItemRow.displayName = 'TodoItemRow';
