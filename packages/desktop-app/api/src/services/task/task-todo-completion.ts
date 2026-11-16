import type { Task, SessionTodoItem, UpdateTaskRequest } from "@aglit-ai/types";

/** Match the legacy file formats used by the task progress reader. */
export function taskTodoItems(value: unknown): SessionTodoItem[] | null {
  const record = value as { items?: unknown; todos?: unknown } | null;
  const items = Array.isArray(value) ? value : record?.items ?? record?.todos;
  return Array.isArray(items) && items.every(item =>
    item && typeof item === 'object' && !Array.isArray(item)
  ) ? items : null;
}

/** A resolved queue is not necessarily successful work: cancelled todos do not count. */
export function completedTodoTaskUpdate(
  task: Task,
  items: SessionTodoItem[],
): UpdateTaskRequest | null {
  if (task.status !== "active" || task.kind === "project" || task.resolution || task.attentionReason?.trim())
    return null;
  if (
    task.trigger.some(
      (trigger) =>
        trigger.type === "email" ||
        trigger.type === "webhook" ||
        (trigger.type === "time" && trigger.frequency !== "once"),
    )
  )
    return null;
  // Manager records require review of the original employee evidence. The owning
  // employee task can finish independently; standup accepts the manager record.
  if (task.delegatedExecution?.role === "manager") return null;
  // A smaller current checklist must not erase unfinished original acceptance work.
  if (task.progress?.scopeRevision && task.progress.percentageComplete !== 100) return null;
  const todos = items.filter((item) => !item.type || item.type === "todo");
  if (!todos.length || todos.some((item) => item.status !== "completed"))
    return null;
  if (
    items.some(
      (item) =>
        item.type === "message" &&
        item.status !== "completed" &&
        item.status !== "cancelled",
    )
  )
    return null;
  return {
    status: "completed",
    resolution: "completed",
    resolutionNote: `All ${todos.length} task todos completed.`,
    nextRunAt: null,
    waitingReason: null,
  };
}
