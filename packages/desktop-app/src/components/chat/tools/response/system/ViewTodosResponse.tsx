import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { ListChecks } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';
import { TodoItem, TodoListSnapshot } from './TodoListSnapshot';

/** Actual tool output format from view-todos.ts */
interface ViewTodosToolOutput {
  items: Array<{
    id: string;
    content: string;
    status: string;
    type?: string;
    order?: number;
    proof?: {
      id: string;
      toolName: string;
      displayName?: string;
    };
    cancelledReason?: string;
  }>;
  summary: {
    total: number;
    pending: number;
    inProgress: number;
    completed: number;
    cancelled: number;
  };
  canFinalize: boolean;
}

/** Response preview for p1_system_view_todos - shows the current todo list snapshot */
export const ViewTodosResponse = memo(({ result, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta.result (first-party tools nest data here)
  const typedResult = extractTypedOutput<ViewTodosToolOutput>(result, _meta);
  const summary = typedResult?.summary;

  // Map items to TodoItem format
  const todos: TodoItem[] = (typedResult?.items || []).map(item => ({
    id: item.id || '',
    content: item.content || '',
    status: (item.status as TodoItem['status']) || 'pending',
  }));

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-emerald-300">
        <ListChecks size={12} />
        <span className="font-medium text-xs">{t('toolResponse.todoList')}</span>
        {summary && (
          <span className="text-[10px] text-slate-400 ml-auto">
            {t('toolResponse.todoProgress', { completed: summary.completed, total: summary.total })}
          </span>
        )}
      </div>
      {todos.length > 0 ? (
        <TodoListSnapshot todos={todos} />
      ) : (
        <div className="text-[10px] text-slate-400 italic">{t('toolResponse.noTodos')}</div>
      )}
    </div>
  );
});
ViewTodosResponse.displayName = 'ViewTodosResponse';
