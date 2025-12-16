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
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-emerald-300">
        <ListChecks size={16} />
        <span className="font-medium">Todo List</span>
        {summary && (
          <span className="text-xs text-slate-400 ml-auto">
            {summary.completed}/{summary.total} done
          </span>
        )}
      </div>
      {todos.length > 0 ? (
        <TodoListSnapshot todos={todos} />
      ) : (
        <div className="text-sm text-slate-400 italic">No todos</div>
      )}
    </div>
  );
});
ViewTodosResponse.displayName = 'ViewTodosResponse';
