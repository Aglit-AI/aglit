---
kind: cuj
target: task-scheduler-audited-closeout
---

# Task runs complete only after audited handoff

1. Run a real tracked task with a persisted user turn and resolved todos.
2. Let its provider emit final prose and exit without a completed `p1_system respond_to_user` execution.
3. Verify the durable run remains active and no success notification is emitted.
4. Resume the same session and complete `p1_system respond_to_user` successfully.
5. Verify the persisted tool result is newer than the latest user turn, then verify the durable run and task transition to completed exactly once.
