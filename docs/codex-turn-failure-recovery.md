# Codex terminal failure recovery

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

For changes to this path, check an actual Codex failure and recovery in Staging. Confirm the retry keeps the same chat, native thread, task run, and history. If recovery fails, the chat should show one error and no success notification or handoff.
