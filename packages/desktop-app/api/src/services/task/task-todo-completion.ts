import type { Task, SessionTodoItem, UpdateTaskRequest } from "@aglit-ai/types";

/** Match the legacy file formats used by the task progress reader. */
export function taskTodoItems(value: unknown): SessionTodoItem[] | null {
  const record = value as { items?: unknown; todos?: unknown } | null;
  const items = Array.isArray(value) ? value : record?.items ?? record?.todos;
  return Array.isArray(items) && items.every(item =>
    item && typeof item === 'object' && !Array.isArray(item)
  ) ? items : null;
}

/** A nonempty completed checklist completes its task; cancelled todos do not count. */
export function completedTodoTaskUpdate(
  task: Task,
  items: SessionTodoItem[],
): UpdateTaskRequest | null {
  if (task.status === "completed" || task.kind === "project" || task.kind === "chat")
    return null;
  const todos = items.filter((item) => !item.type || item.type === "todo");
  if (!todos.length || todos.some((item) => item.status !== "completed"))
    return null;
  return {
    status: "completed",
    resolution: "completed",
    resolutionNote: `All ${todos.length} task todos completed.`,
    nextRunAt: null,
    waitingReason: null,
  };
}
