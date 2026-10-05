import { completedTodoTaskUpdate } from "./task-todo-completion";
import type { Task, SessionTodoItem } from "@aglit-ai/types";

const task = (overrides = {}) =>
  ({
    id: "owning-task",
    status: "active",
    trigger: [],
    ...overrides,
  }) as unknown as Task;
const todo = (status = "completed", overrides = {}) =>
  ({
    id: "todo",
    type: "todo",
    status,
    ...overrides,
  }) as SessionTodoItem;

describe("completed todo task transition", () => {
  it("preserves an acceptance gap despite a completed checklist", () => {
    expect(completedTodoTaskUpdate(task({ attentionReason: 'Missing working proof' }), [todo()])).toBeNull();
    expect(completedTodoTaskUpdate(task({ attentionReason: null }), [todo()])).toMatchObject({ status: 'completed' });
  });
  it("completes the one-off task and clears future scheduling", () => {
    expect(
      completedTodoTaskUpdate(task({ nextRunAt: "2026-10-06T00:00:00Z" }), [
        todo(),
      ]),
    ).toMatchObject({
      status: "completed",
      resolution: "completed",
      nextRunAt: null,
    });
  });
  it.each(["pending", "in_progress", "processing", "cancelled"])(
    "preserves %s acceptance work",
    (status) => {
      expect(
        completedTodoTaskUpdate(task(), [todo(), todo(status)]),
      ).toBeNull();
    },
  );
  it("does not turn an empty or message-only queue into success", () => {
    expect(completedTodoTaskUpdate(task(), [])).toBeNull();
    expect(
      completedTodoTaskUpdate(task(), [todo("completed", { type: "message" })]),
    ).toBeNull();
  });
  it("preserves a pending follow-up after the final todo", () => {
    expect(
      completedTodoTaskUpdate(task(), [
        todo(),
        todo("pending", { type: "message" }),
      ]),
    ).toBeNull();
  });
  it.each(["draft", "paused", "completed"])(
    "preserves %s task lifecycle",
    (status) => {
      expect(completedTodoTaskUpdate(task({ status }), [todo()])).toBeNull();
    },
  );
  it.each([
    { type: "time", frequency: "hourly" },
    { type: "email" },
    { type: "webhook" },
  ])("retains repeated trigger %j", (trigger) => {
    expect(
      completedTodoTaskUpdate(task({ trigger: [trigger] }), [todo()]),
    ).toBeNull();
  });
  it("completes a once-only scheduled task", () => {
    expect(
      completedTodoTaskUpdate(
        task({ trigger: [{ type: "time", frequency: "once" }] }),
        [todo()],
      ),
    ).toMatchObject({ status: "completed" });
  });
  it("allows employee completion while preserving manager review and project acceptance", () => {
    expect(
      completedTodoTaskUpdate(
        task({ delegatedExecution: { role: "employee" } }),
        [todo()],
      ),
    ).toMatchObject({ status: "completed" });
    expect(
      completedTodoTaskUpdate(
        task({ delegatedExecution: { role: "manager" } }),
        [todo()],
      ),
    ).toBeNull();
    expect(
      completedTodoTaskUpdate(task({ kind: "project" }), [todo()]),
    ).toBeNull();
  });
});
