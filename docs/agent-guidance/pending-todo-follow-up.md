# Pending-todo native chat continuation

An ordinary successful Codex turn can yield while its chat still has unfinished todos.
Before closing that native conversation, the current orchestrator owner checks the
chat's lifecycle. The visible **Task Automation** reminder lists the open todos,
the recorded blocker when available and the next actions.

For an active task, the reminder explains how to schedule a wake-up with
`p1_system wait` and `until`. A follow-up may run after the previous run finished
or before the task has a run. Only the wait tool can attach a run and confirm the
wake-up. A standalone chat gets short wait guidance. A saved wait or resource
dependency takes priority over another reminder.

```mermaid
sequenceDiagram
    participant Codex as Existing native thread
    participant Owner as Current orchestrator owner
    participant Timeline as Chat timeline
    participant Mailbox as Durable native mailbox
    Codex->>Owner: Successful turn completion, MCP outputs drained
    Owner->>Owner: Check stop, pause, approval, input and run ownership
    Owner->>Owner: Inspect unfinished todos and persisted progress budget
    Owner->>Mailbox: Queue deterministic automation identity
    Owner->>Timeline: Persist Task Automation author and exact visible text
    Mailbox->>Codex: Start next turn in the same thread and process
    Codex->>Mailbox: Confirm exact native user item before acknowledgement
```

The callback does not launch another provider or reset the native thread. Explicit
release, terminal state, user stop/pause, pending approval/input, active tools,
sub-invocations, prewarm and mismatched task bindings suppress automation.
Inspection errors fail closed. Native completion replay is deduplicated, and asynchronous
inspection blocks mailbox polling until the lifecycle decision is finished.

Human or delegated input already in the mailbox takes priority. The saved
continuation limits reminders to three per external input. After the first,
another reminder requires todo progress or a successful work action such as a
file edit. Checking the attention list and saving a blocker alone do not qualify.
An unchanged task can pause for direction. A new external input resets the budget.

For product acceptance, use an owned authenticated local chat with one unfinished todo,
verify the author/text in its persisted timeline and the unchanged native thread identity,
then verify no duplicate continuation after a turn with no todo progress. Include stop/pause
and an in-flight approval/input wait. Do not deploy solely to obtain this evidence.