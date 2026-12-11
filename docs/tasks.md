# Task chats and lifecycle

The task definition owns task identity. A task chat stores that link, and navigation uses the canonical chat target, including the owning device and agent. This target routes a request; it does not grant access. An explicitly requested missing chat must fail rather than silently opening another one.

A scheduler-generated task can reserve a session ID before the chat exists. The first launch creates that reserved session; later launches resume it once there is persisted conversation history. A reserved ID or launch receipt alone does not prove that a provider is running.

Opening a task chat only restores an authorized existing chat; it does not start a run. Waiting indicators use the exact run and session. Live provider activity takes precedence over a stale wait, and a queued user message is not proof that execution started.

An explicit pause survives provider teardown. A stop event arriving after a pause must not turn the task into a cancelled completion. Lifecycle cards reflect committed task changes and appear in the affected task's own timeline. Preserve the authenticated actor; do not guess missing attribution.

## Scheduling and recovery

Cancelling a task removes its schedule, email and webhook triggers, and any pending recheck. A cancelled task keeps its chat and run history. An explicit follow-up can reopen it, but does not restore its old triggers.

The scheduler validates persisted task definitions against their version and tool schemas. It migrates known legacy records before admission and rejects unknown versions. On automatic ticks, it rechecks the current task and due time before enqueuing work.

Durable run records and leases prevent duplicate execution. Recover an interrupted run with the existing task, run, and chat IDs; startup or a generation change alone is not permission to create a replacement. A normal follow-up after a successful run does not reopen that run. Preserve explicit pauses during recovery.

## Continuation and complexity

Continue the existing task and chat. Record the authenticated caller as the message sender, independently of who requested the task or which agent receives it. Internal recovery without a caller identifies the task runtime as sender. Message attribution does not grant permissions or select the target.

Task complexity controls reasoning effort, not priority or service tier. Default to `low`; use `medium` for difficult reasoning and `high` for frontier or novel work. The scheduler applies the stored setting when launching a run.

Urgent admission does not override an explicit pause or start a duplicate provider for a session that already has a live owner.

Pending task approvals belong to the original run and session. Inventory for one task does not cover unrelated chats, and a clarification request is not a tool approval. Use the current [runtime controls](agent-guidance/current-runtime-tools.md).

## Completion and proof

Reconcile task completion from persisted todos and their required proof. A new unfinished todo can reopen completed work, but does not override an explicit pause. Completing the checklist does not stop the provider before it can deliver its final reply.

Proof review compares the claimed outcome and attached evidence against the relevant request and later corrections. Request text defines the expected outcome; it is not proof. A subtask can be verified at its own scope without proving the entire parent task.

To complete a todo, provide a summary and use an inspected scoped asset or a successful source execution from this work. Do not use the completion call itself, another todo result, or a status receipt as evidence. If required proof cannot be resolved, leave the todo unfinished. A notification preview does not replace the original evidence in the chat.

See [Tasks in the project wiki](../.aglit/wiki/product/tasks.md).
