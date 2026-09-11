# Codex terminal failure recovery

AGLI-30 owns terminal `turn.failed` handling in the Codex adapter and its request-handler exit path. Gateway preflight, supervisor promotion, history, and scheduler changes have separate owners.

A terminal provider failure must remain a failure even if the native process exits with code zero. Failure payloads must reach the request handler's existing bounded retry selector, and late final-answer events from the failed invocation must not finalize the chat. Missing error text does not turn `turn.failed` into a successful turn.

The request handler owns retry scheduling and final error delivery. The adapter retains the classified terminal error until process exit so an intermediate error cannot race a retry, appear twice, or independently close the session. Existing invocation guards and launch claims remain the retry ownership mechanism; no second recovery scheduler is introduced.

```mermaid
sequenceDiagram
  participant C as Codex invocation
  participant A as Codex adapter
  participant R as Request handler
  participant U as Product chat
  C->>A: turn.failed
  A->>A: Retain classified failure
  C-->>A: Optional late final text
  A->>A: Suppress failed invocation finalization
  C->>R: Process exits
  R->>A: Read exit result
  A-->>R: Terminal provider error
  R->>R: Existing bounded retry decision
  alt Retry allowed
    R->>C: Resume same session through existing owner
  else Retry unavailable or exhausted
    R->>U: Emit provider failure once
  end
```

## Acceptance evidence

Adapter regression checks are supporting evidence only. Completion still requires the authenticated product route, an existing real chat/task session, observed provider failure and recovery, unchanged chat/native-thread/task-run identity, persisted history, and a recording of the user-visible sequence. Also verify no successful task notification or audited handoff is invented from a failure. A successful reply must meet the existing audited completion contract.

At the current checkpoint the development product redirects to Google sign-in; the configured development login lookup returned `credential_not_configured`. Real product verification, completion todos, and commit/push remain open. No deployment is authorized for this employee task.
