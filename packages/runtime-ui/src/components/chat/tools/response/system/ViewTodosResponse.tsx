import { useTypedTranslation } from '@/i18n';

import { memo, useMemo, useRef } from 'react';

import { ListChecks, Loader2 } from 'lucide-react';

import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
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
    completionSummary?: string;
  }>;
  summary: {
    total: number;
    pending: number;
    inProgress: number;
    completed: number;
    cancelled: number;
  };
}

const normalizeTodoStatus = (status: string | undefined): TodoItem['status'] => {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'completed':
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

const extractToolText = (result: unknown): string => {
  if (typeof result === 'string') {
    return result;
  }
  if (!result || typeof result !== 'object') return '';
  const text = (result as { text?: unknown }).text;
  if (typeof text === 'string') return text;
  const content = (result as { content?: unknown }).content;
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) return '';
  return content
    .map(item =>
      item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string'
        ? ((item as { text: string }).text ?? '')
        : ''
    )
    .filter(Boolean)
    .join('\n');
};

export const parseTodoItemsFromToolText = (text: string): TodoItem[] =>
  text
    .split('\n')
    .map(line => {
      const match = line.match(
        /^\s*\d+\.\s+(?:[^[]+\s+)?\[[^\]]+\]\s+\[([^\]]+)\]\s+(.+?)(?:\s+\(id:\s*([^)]+)\))?\s*$/u
      );
      if (!match) return null;
      const content = match[2].replace(/\s+\(id:\s*[^)]+\)\s*$/u, '').trim();
      if (!content) return null;
      return {
        id: match[3]?.trim() || `persisted-${content}`,
        content,
        status: normalizeTodoStatus(match[1]),
      } satisfies TodoItem;
    })
    .filter((item): item is TodoItem => Boolean(item));

/** Response preview for p1_todo action=view - shows the current todo list snapshot */
export const ViewTodosResponse = memo(({ result, _meta, isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta.result (first-party tools nest data here)
  const typedResult = extractTypedOutput<ViewTodosToolOutput>(result, _meta);
  const structuredTodos = useMemo<TodoItem[]>(
    () =>
      (Array.isArray(typedResult?.items) ? typedResult.items : []).map(item => ({
        id: item.id || '',
        content: item.content || '',
        status: normalizeTodoStatus(item.status),
        cancelledReason: item.cancelledReason,
        completionSummary: item.completionSummary,
      })),
    [typedResult?.items]
  );
  const persistedTodos = useMemo(
    () => parseTodoItemsFromToolText(extractToolText(result)),
    [result]
  );
  const nextTodos = structuredTodos.length > 0 ? structuredTodos : persistedTodos;
  const retainedTodosRef = useRef<TodoItem[]>([]);
  if (nextTodos.length > 0 || Array.isArray(typedResult?.items)) {
    retainedTodosRef.current = nextTodos;
  }
  const todos = nextTodos.length > 0 ? nextTodos : retainedTodosRef.current;
  const completed = todos.filter(todo => todo.status === 'completed').length;
  const summary =
    typedResult?.summary ?? (todos.length > 0 ? { total: todos.length, completed } : null);
  const hasDefinitiveEmptyState =
    Array.isArray(typedResult?.items) && typedResult.items.length === 0;

  return (
    <div className="space-y-1.5 tool-preview-text">
      <ToolPreviewHeader
        icon={<ListChecks size={12} className="tool-preview-text" />}
        title={
          summary
            ? `${t('toolResponse.todoList')} · ${t('toolResponse.todoProgress', { completed: summary.completed, total: summary.total })}`
            : t('toolResponse.todoList')
        }
      />
      {todos.length > 0 ? (
        <TodoListSnapshot todos={todos} />
      ) : hasDefinitiveEmptyState ? (
        <div className="text-[10px] tool-preview-secondary italic">{t('toolResponse.noTodos')}</div>
      ) : (result != null || isError || _meta?.isExecuting === false) ? (
        <div className="text-[10px] tool-preview-secondary italic">{isError ? 'Could not load todos.' : 'No todo list returned.'}</div>
      ) : (
        <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <Loader2 size={11} className="animate-spin" aria-hidden="true" />
          <span>Loading todos…</span>
        </div>
      )}
    </div>
  );
});
ViewTodosResponse.displayName = 'ViewTodosResponse';
