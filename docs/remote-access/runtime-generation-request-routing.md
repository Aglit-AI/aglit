# Runtime generation request routing

Managed desktop deploys keep the previous generation alive while process-local work finishes.
The stable supervisor routes each request by the state it needs, not merely by the presence of a
session identifier.

```mermaid
flowchart TD
  R[Authenticated request reaches stable supervisor] --> L{Process-local route?}
  L -->|Yes| P{Exact live owner pin exists?}
  P -->|Yes| O[Route to pinned generation]
  P -->|No| A[Route to promoted generation]
  L -->|No: durable/shared state| A
  O --> CO[Per-generation admission accounting]
  A --> CA[Per-generation admission accounting]
  CO --> H[Generation handler]
  CA --> H
```

Process-local routes—including tool approval and live event-stream traffic—honor the exact
generation pin because the owning process may hold an in-flight waiter. Shared durable routes use
the promoted generation. These currently include chat-history reads, session proof/media assets,
voice-mode persistence, and proactive-example generation.

Short-request admission is tracked by a unique request id with the target generation id, method,
path, and start time. Capacity is isolated per generation so a retired generation cannot consume
the promoted generation's request budget. Loopback supervisor status exposes these records for
diagnosis; the public health surface does not expose them.

`request_clarification` and `respond_to_user` are durable user-input handoffs. Once their visible
message and waiting state are persisted, they do not retain a retired generation. A later user
reply resumes through the persisted session lifecycle. Other active tools remain drain-blocking
until they unregister.
