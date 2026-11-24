# SQLite write contention

The application generation and deploy supervisor intentionally share `storage-v2.sqlite` in WAL
mode. SQLite serializes writers across those processes. A disk stall or draining generation can
hold the writer lock longer than one request deadline, even while HTTP health checks succeed.

The runtime storage worker uses a 25 ms native busy timeout and yields between retries, with a
15 second retry budget. Startup schema preparation retains its longer native timeout. All live
requests, including ordinary puts, tombstone deletes and durable task transactions, use the same
bounded retry path. A failed transaction rolls back before a retry waits.

Mutations keep their arrival order across namespaces. Reads wait for earlier requests in their
own namespace, including conditional task cursor writes, so they cannot overtake a queued update
or access revocation. Already initialized, unrelated namespaces can continue reading the WAL
while a writer is blocked. A cold namespace may still need its one-time legacy import and must
wait for that write. A failed request does not poison subsequent requests in its queue.

```mermaid
flowchart LR
    W[Queued task write] --> L{Writer lock available?}
    L -->|yes| C[Commit and release queued task reads]
    L -->|busy| Y[Yield and retry within the budget]
    Y --> L
    R[Unrelated settings read] --> S[Read committed WAL snapshot]
```

The retry queue stays inside `sqlite-storage-worker.cjs`. Existing desktop, controller and
isolated host packaging paths already copy and fingerprint that asset; no extra runtime file is
required. A source fix is not live until the installed application and supervisor worker bytes
have both been verified. Do not treat the checkout revision or a controller-only update as
evidence that the application worker has changed.

On an owned Staging runtime, verify that an enqueued task is claimed once and that reads stay responsive while writes are busy.

For a live incident, compare slow storage operations, generation proxy timeouts and runtime
event-loop/disk pressure at the same timestamp. Health success alone does not prove sign-in or
task execution. Keep namespace reads bounded, preserve authentication and active providers, and
do not delete the database or WAL to clear a transient writer lock.

## Routing admission during contention

The route layer reads VM routing settings before invoking a tool handler. That read now has a
10-second admission deadline. If settings remain unavailable, return an error without selecting
a local or VM execution target. A disconnected HTTP caller releases its admission listeners and
cannot reach the handler when the shared settings read later completes. Other callers can still
use that shared read; cancellation does not cancel or invalidate it. Explicit tool approvals and
long-running tool execution retain their existing execution budgets.

Compile the affected runtime package. In Staging, verify that a canceled request never starts its tool and that a fresh request can proceed after settings become available.
