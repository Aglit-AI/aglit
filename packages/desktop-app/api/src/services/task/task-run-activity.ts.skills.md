# Inspect an employee task run without scraping

Use the real authenticated manager and an existing employee task/run. Keep the original task and session IDs.

1. Call installed `p1_task get_run` with the exact employee, task and run. Verify bounded recent visible messages and tool summaries match that same employee session, including timestamps and backend presentation labels.
2. Compare live provider ownership with the actual employee process/session and persisted durable run. A queued launch receipt or persisted `running` value alone is not execution proof.
3. Inspect an existing input/approval/execution blocker. Verify its returned description identifies the actionable current blocker without exposing credentials or raw tool arguments.
4. Attempt a mismatched employee/task/run through the authenticated tool path. Verify denial and no session content. A run without a matching persisted session binding must return unavailable activity, never another session.
5. Capture the real task-tool result in the product UI with session-scoped proof. Keep unit tests, fixtures and source inspection separate from this completion evidence.

Do not deploy, restart sessions, weaken authorization or create temporary agents for this check.
