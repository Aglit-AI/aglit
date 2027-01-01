import { readAgentChatPolicy } from "./agent-chat-policy";
import type { Task, SessionTodoItem, UpdateTaskRequest } from "@aglit-ai/types";

/** Match the legacy file formats used by the task progress reader. */
export function taskTodoItems(value: unknown): SessionTodoItem[] | null {
  const record = value as { items?: unknown; todos?: unknown } | null;
  const items = Array.isArray(value) ? value : record?.items ?? record?.todos;
  return Array.isArray(items) && items.every(item =>
    item && typeof item === 'object' && !Array.isArray(item)
  ) ? items : null;
}

export function taskTodoReviewUpdate(
  task: Task,
  items: SessionTodoItem[],
  allowEmptyChecklist = false,
): UpdateTaskRequest | null {
  if (task.status === "completed" || task.kind === "project" || task.kind === "chat")
    return null;
  // A recurring schedule finishes every occurrence's checklist. That ends the occurrence, not the
  // task: parking it in review disabled the schedule, so later occurrences never ran.
  if (hasRecurringTimeTrigger(task)) {
    return task.status === "ready_for_review" ? { status: "active" } : null;
  }
  const todos = items.filter((item) => !item.type || item.type === "todo");
  const readyForReview = (todos.length > 0 || allowEmptyChecklist) && todos.every(item =>
    item.status === "completed" || item.status === "cancelled"
  );
  // Only explicit opt-outs bypass review. Reconcile previously stranded
  // one-time tasks without reopening held work or marking human approval.
  if (readAgentChatPolicy(task)?.requireReview === false) {
    if (task.status !== "active" && task.status !== "ready_for_review") return null;
    if (readyForReview && (allowEmptyChecklist || todos.some(item => item.status === "completed"))) {
      return { status: "completed", nextRunAt: null, waitingReason: null };
    }
  }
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

/** A time trigger that repeats (daily, weekly, ...), not a one-time run. */
export function hasRecurringTimeTrigger(task: Pick<Task, "trigger">): boolean {
  return Array.isArray(task.trigger) && task.trigger.some(trigger =>
    trigger.type === "time" && (trigger as { frequency?: unknown }).frequency !== "once"
  );
}
