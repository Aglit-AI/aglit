# Pending-todo native chat continuation

An ordinary successful Codex turn can yield while its chat still has unfinished todos.
Before closing that native conversation, the current orchestrator owner checks the
chat's lifecycle and queues the following visible, persisted input from **Task Automation**:

> You have pending todos. Please complete them or mark them as cancelled if they cannot be completed.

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
sub-invocations, prewarm and mismatched/non-running durable task runs suppress automation.
Inspection errors fail closed. Native completion replay is deduplicated, and asynchronous
inspection blocks mailbox polling until the lifecycle decision is finished.

Human or delegated input already in the mailbox takes priority. Timeline metadata stores
the unresolved todo identities, so a new owner cannot reset the reminder budget: unchanged
todos receive one reminder, subsequent reminders require a strict subset of those original
identities, and at most three reminders follow one external input. Completed/cancelled todos
and queued message entries are excluded. A new external input resets this bounded budget.

Run the focused checks serially:

```sh
pnpm test:focused -- packages/desktop-app/api/src/services/chat/pending-todo-follow-up.unit.test.ts packages/desktop-app/api/src/services/provider/codex-native-invocation.unit.test.ts
```

For product acceptance, use an owned authenticated local chat with one unfinished todo,
verify the author/text in its persisted timeline and the unchanged native thread identity,
then verify no duplicate continuation after a turn with no todo progress. Include stop/pause
and an in-flight approval/input wait. Do not deploy solely to obtain this evidence.