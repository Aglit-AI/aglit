import { normalizeToolIdentifier } from '../toolIdentifiers';

export const TODO_ACTIONS = ['add', 'view', 'mark_done'] as const;
export type TodoAction = (typeof TODO_ACTIONS)[number];

export const isManualTodoProofImage = (src: string | undefined): boolean =>
  /\/todos\/user-completed-[^/?#]+\.png(?:[?#]|$)/.test(src ?? '');

const TODO_ACTION_ALIASES: Record<string, TodoAction> = {
  add: 'add',
  add_item: 'add',
  add_items: 'add',
  view: 'view',
  mark_done: 'mark_done',
  complete: 'mark_done',
};

export const normalizeTodoAction = (value: unknown): TodoAction | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  return TODO_ACTION_ALIASES[normalized] ?? null;
};

export const getTodoActionFromToolIdentifier = (toolIdentifier: unknown): TodoAction | null => {
  if (typeof toolIdentifier !== 'string' || toolIdentifier.trim().length === 0) {
    return null;
  }
  const normalizedToolIdentifier = normalizeToolIdentifier(toolIdentifier);
  if (!normalizedToolIdentifier.startsWith('p1_todo_')) {
    return null;
  }
  return normalizeTodoAction(normalizedToolIdentifier.slice('p1_todo_'.length));
};

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export const resolveTodoAction = (
  args: unknown,
  rawNormalizedToolId?: string | null
): TodoAction | null => {
  const argsRecord = toRecord(args);
  const actionFromArgs = normalizeTodoAction(argsRecord?.action);
  if (actionFromArgs) {
    return actionFromArgs;
  }
  return getTodoActionFromToolIdentifier(rawNormalizedToolId ?? null);
};

export const todoActionLabel = (action: TodoAction): string => {
  switch (action) {
    case 'add':
      return 'Add Todos';
    case 'view':
      return 'View Todos';
    case 'mark_done':
      return 'Mark Todo Done';
  }
};
