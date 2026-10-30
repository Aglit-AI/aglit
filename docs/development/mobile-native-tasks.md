# Tasks on a mobile computer

Each native computer owns its task and run snapshots in the app sandbox, scoped by the verified native account and computer registry. Task IDs select records within that scope; renderer-supplied IDs do not grant access. The shared Tasks UI uses the private native runtime bridge.

The native Codex harness registers only its supported computer tool and the local `p1_task` adapter. New chats and task runs receive the task tool. Existing provider threads retain their original tool catalog and history.

Supported actions: create, update, delete, list, get, run, cancel, list_runs, get_run, get_active_count and open_project_chat. Runs use this computer's agent and saved instructions. Attachments, workflow execution overrides, remote notification recipients, email/webhook triggers and custom cron are unavailable and rejected.

Time schedules support once, hourly, daily, weekly and monthly. Execution starts while the computer is open and the app is in the foreground; an occupied provider leaves work queued. Saved overdue schedules are reconciled on reopening. OS reminders can notify while the app is closed, but do not provide an always-running background agent.

Finishing a provider turn records a run result, not task completion. The agent or user explicitly completes a task. Completion permits an already running turn to finish; pause/cancel interrupts it. Run snapshots preserve the original instructions and chat binding after task edits.

Local notification content is not end-to-end encrypted. Native receipt validation binds presentation and taps to the verified account, computer and notice. Restoring the same account retains pending reminders; account revocation removes foreign reminders.

## Validation recorded for this change

Direct local actions exercised task creation, the shared editor payload, manual run admission, cancellation, persistence, reopened history and native bridge validation. The full development-signed iPhone build succeeded. The initial physical installation attempts stalled; a bounded, data-preserving in-place upgrade completed after explicitly backgrounding the old app. Actual provider execution, notification delivery/taps, Allen sign-in and Back navigation remain unverified on the changed app. No production release was performed.
