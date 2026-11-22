import type { Task, SessionTodoItem, UpdateTaskRequest } from "@aglit-ai/types";

/** Match the legacy file formats used by the task progress reader. */
export function taskTodoItems(value: unknown): SessionTodoItem[] | null {
  const record = value as { items?: unknown; todos?: unknown } | null;
  const items = Array.isArray(value) ? value : record?.items ?? record?.todos;
  return Array.isArray(items) && items.every(item =>
    item && typeof item === 'object' && !Array.isArray(item)
  ) ? items : null;
}

/** A resolved, nonempty checklist awaits human review. */
export function taskTodoReviewUpdate(
  task: Task,
  items: SessionTodoItem[],
): UpdateTaskRequest | null {
  if (task.status === "completed" || task.kind === "project" || task.kind === "chat")
    return null;
  const todos = items.filter((item) => !item.type || item.type === "todo");
  const readyForReview = todos.length > 0 && todos.every(item =>
    item.status === "completed" || item.status === "cancelled"
  );
  if (task.status === "ready_for_review") {
    return readyForReview ? null : { status: "active" };
  }
  if (!readyForReview) return null;
  return {
    status: "ready_for_review",
    nextRunAt: null,
    waitingReason: null,
  };
}
