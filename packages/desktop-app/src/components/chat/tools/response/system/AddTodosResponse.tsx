import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { ListChecks } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';
import { TodoItem, TodoListSnapshot } from './TodoListSnapshot';

/** Actual tool output format from add-todos.ts */
interface AddTodosToolOutput {
  addedCount: number;
  addedItems: Array<{ id: string; content: string }>;
  summary: {
    total: number;
    pending: number;
    inProgress: number;
    completed: number;
    cancelled: number;
  };
}

/** Response preview for p1_system_add_todos - shows the added todos */
export const AddTodosResponse = memo(({ result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta.result (first-party tools nest data here)
  const typedResult = extractTypedOutput<AddTodosToolOutput>(result, _meta);
  const success = !isError && typedResult !== null;
  const addedCount = typedResult?.addedCount ?? 0;
  const summary = typedResult?.summary;

  // Map addedItems to TodoItem format - all newly added items are pending
  const todos: TodoItem[] = (typedResult?.addedItems || []).map(item => ({
    id: item.id || '',
    content: item.content || '',
    status: 'pending' as const,
  }));

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-emerald-300">
        <ListChecks size={12} />
        <span className="font-medium text-xs">
          {success
            ? t('toolResponse.addedTodos', { count: addedCount })
            : t('toolResponse.failedToAddTodos')}
        </span>
        {summary && (
          <span className="text-[10px] text-slate-400 ml-auto">
            {t('toolResponse.todoProgress', { completed: summary.completed, total: summary.total })}
          </span>
        )}
      </div>
      {todos.length > 0 && <TodoListSnapshot todos={todos} />}
    </div>
  );
});
AddTodosResponse.displayName = 'AddTodosResponse';
