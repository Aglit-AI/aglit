# HTTP approval dependency cancellation

A tool request can wait behind an existing session approval without owning that approval.
If its HTTP caller disconnects before the dependency resolves, `EmployeeManagementService`
releases that request's dependency waiter and returns without dispatching its tool or writing
a response. The original approval, execution owner, and other waiters remain intact.

The handler listens for request `aborted` and response `close`. It does not interpret normal
request `close` as cancellation: a fully parsed request body can close while its response
is still legitimately waiting for approval. Listeners are removed when the gate finishes.
`PausedToolService` clears only the cancelled waiter's resolver, timer, and poller count;
already-aborted signals never register a waiter. A cancellation that races with execution-owner
persistence is checked again when the abort listener is registered.

The localhost SDK carries a caller's `AbortSignal` through its typed client and HTTP transport.
Caller cancellation aborts the active fetch and stops credential/runtime fallback, including
for read-only calls. The SDK's own timeout and existing pre-dispatch fallback policy remain
separate from explicit caller cancellation.

```mermaid
sequenceDiagram
    participant Caller
    participant SDK
    participant HTTP as Tool HTTP handler
    participant Approval as PausedToolService
    Caller->>SDK: Tool call with AbortSignal
    SDK->>HTTP: Authenticated localhost request
    HTTP->>Approval: Wait as dependency waiter
    Note over Approval: Original execution owner stays registered
    Caller->>SDK: Abort
    SDK--xHTTP: Close request connection
    HTTP->>Approval: Abort dependency signal
    Approval->>Approval: Remove this resolver, timer, and poller
    Approval-->>HTTP: Aborted
    Note over HTTP: Return without dispatch or response
    Note over Approval: Approval still awaits its original decision
```

This boundary does not cancel tools that have already passed the approval dependency gate,
or resolve an approval merely because a dependent caller disappeared. Structured cleanup logs
report the remaining waiter, owner, and resolver counts to support runtime verification.

For a gate against one runtime, use the SDK's existing private configuration with
`httpFallbackDisabled: true` and that runtime's explicit localhost `httpBaseUrl`.
Normal SDK discovery can fall back to the packaged supervisor after a development
endpoint times out; a successful status response from that fallback does not prove
the requested development generation is healthy or contains the changed source.
Keep credentials in the private configuration, never in validation output.

## Runtime validation

On 2026-09-09, an authenticated SDK request against the pinned development supervisor
was aborted while waiting behind a temporary read-only approval in an existing dormant
session. The server removed the dependency within approximately 50 ms and reported one
remaining waiter, execution owner, and resolver with approval status still `pending`.
An independent client-process disconnect produced the same counts. Rejecting that exact
test approval afterward left no pending test approvals and no persisted execution for
the abandoned dependent action. The isolated session's normal post-decision continuation
finished and exited. This validates cancellation at the real localhost SDK/HTTP/runtime
boundary; the focused handler test gate is tracked separately from this runtime evidence.
