import { memo } from 'react';

import { ListChecks } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';
import {
  type TodoChange,
  type TodoItem,
  TodoListSnapshot,
  describeTodoCounts,
  resolveTodoCounts,
} from './TodoListSnapshot';

/** Actual tool output format from p1_todo action=add */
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

/** Response preview for p1_todo action=add - the new unchecked items and the list's progress. */
export const AddTodosResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const typedResult = extractTypedOutput<AddTodosToolOutput>(result, _meta);
  const argItems = Array.isArray(args.items)
    ? args.items.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const success = !isError && (typedResult !== null || argItems.length > 0);
  const addedItems: TodoItem[] = (
    Array.isArray(typedResult?.addedItems)
      ? typedResult.addedItems
      : argItems.map((content, index) => ({ content, id: `arg-${index}` }))
  ).map(item => ({ id: item.id, content: item.content, status: 'pending' }));
  const addedCount = typedResult?.addedCount ?? addedItems.length;
  const counts = resolveTodoCounts(typedResult?.summary, []);
  const changes = Object.fromEntries(addedItems.map(item => [item.id, 'added' as TodoChange]));

  return (
    <section aria-label="Checklist items added" className="min-w-0 space-y-1.5 text-[10px] leading-[14px] tool-preview-text">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <ListChecks size={12} aria-hidden className="shrink-0" />
        <span className="text-[11px] font-semibold">
          {success
            ? `Added ${addedCount} checklist ${addedCount === 1 ? 'item' : 'items'}`
            : 'Could not add checklist items'}
        </span>
        {counts ? <span className="tool-preview-secondary">Checklist now {describeTodoCounts(counts)}</span> : null}
      </div>
      {addedItems.length > 0 ? <TodoListSnapshot todos={addedItems} changes={success ? changes : undefined} /> : null}
    </section>
  );
});
AddTodosResponse.displayName = 'AddTodosResponse';
