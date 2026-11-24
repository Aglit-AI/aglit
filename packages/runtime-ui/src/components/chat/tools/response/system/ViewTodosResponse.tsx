import { memo, useMemo, useRef } from 'react';

import { ListChecks, Loader2 } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';
import {
  TodoItem,
  TodoListSnapshot,
  describeTodoCounts,
  normalizeTodoStatus,
  resolveTodoCounts,
} from './TodoListSnapshot';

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
    cancelledType?: string;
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
  // Extract typed output from execution._meta.result (first-party tools nest data here)
  const typedResult = extractTypedOutput<ViewTodosToolOutput>(result, _meta);
  const structuredTodos = useMemo<TodoItem[]>(
    () =>
      (Array.isArray(typedResult?.items) ? typedResult.items : [])
        .filter(item => !item.type || item.type === 'todo')
        .map(item => ({
          id: item.id || '',
          content: item.content || '',
          status: normalizeTodoStatus(item.status),
          cancelledType: item.cancelledType,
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
  const counts = resolveTodoCounts(structuredTodos.length > 0 ? typedResult?.summary : null, todos);
  const hasDefinitiveEmptyState =
    Array.isArray(typedResult?.items) && typedResult.items.length === 0;
  const allDone = counts !== null && counts.total > 0 &&
    counts.completed + (counts.cancelled ?? 0) === counts.total;

  return (
    <section aria-label="Checklist" className="min-w-0 space-y-1.5 text-[10px] leading-[14px] tool-preview-text">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <ListChecks size={12} aria-hidden className="shrink-0" />
        <span className="text-[11px] font-semibold">
          {counts ? (allDone ? 'Checklist complete' : 'Checklist') : 'Checklist'}
        </span>
        {counts ? <span className="tool-preview-secondary">{describeTodoCounts(counts)}</span> : null}
      </div>
      {todos.length > 0 ? (
        <TodoListSnapshot todos={todos} />
      ) : hasDefinitiveEmptyState ? (
        <p className="tool-preview-secondary">The checklist is empty.</p>
      ) : (result != null || isError || _meta?.isExecuting === false) ? (
        <p className="tool-preview-secondary">{isError ? 'Could not read the checklist.' : 'No checklist was returned.'}</p>
      ) : (
        <p className="flex items-center gap-1.5 tool-preview-secondary">
          <Loader2 size={11} className="animate-spin" aria-hidden="true" />
          <span>Reading the checklist…</span>
        </p>
      )}
    </section>
  );
});
ViewTodosResponse.displayName = 'ViewTodosResponse';
