import { memo } from 'react';

import { ListPlus } from 'lucide-react';

import { TodoListSnapshot, type TodoItem } from '../../response/system/TodoListSnapshot';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_todo action=add - the unchecked items the agent asked to add. */
export const AddTodosRequest = memo(({ args }: ToolRequestProps) => {
  const itemsFromArray: string[] = Array.isArray(args.items)
    ? args.items
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(item => item.length > 0)
    : [];
  const fallbackSingleItem = [
    args.item,
    args.todo,
    args.content,
    args.text,
    args.message,
    typeof args.item === 'object' && args.item !== null
      ? (args.item as Record<string, unknown>).content
      : undefined,
  ].find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const items: string[] =
    itemsFromArray.length > 0 ? itemsFromArray : fallbackSingleItem ? [fallbackSingleItem] : [];
  const todos: TodoItem[] = items.map((content, index) => ({ id: `request-${index}`, content, status: 'pending' }));

  return (
    <section aria-label="Add checklist items" className="min-w-0 space-y-1.5 text-[10px] leading-[14px] tool-preview-text">
      <div className="flex items-center gap-1.5">
        <ListPlus size={12} aria-hidden className="shrink-0" />
        <span className="text-[11px] font-semibold">
          Add {items.length} checklist {items.length === 1 ? 'item' : 'items'}
        </span>
      </div>
      {todos.length > 0 ? (
        <TodoListSnapshot todos={todos} />
      ) : (
        <p className="tool-preview-secondary">No item text was recorded.</p>
      )}
    </section>
  );
});
AddTodosRequest.displayName = 'AddTodosRequest';
