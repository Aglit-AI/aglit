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

Run the focused behavioral checks serially:

```sh
node --test --test-concurrency=1 packages/desktop-app/api/src/services/core/sqlite-storage-worker-contention.test.cjs
```

The tests use disposable databases and actual independent SQLite connections. They exercise a
writer held past the previous five second timeout, unrelated read availability, ordered puts and
deletes, atomic task enqueue retries, conditional cursor ordering, exhausted retries and recovery
after validation errors. The existing `sqlite-storage-backend.unit.test.ts` covers subscriptions,
cross-generation writes, read coalescing and legacy import/tombstone compatibility.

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

Run the focused admission tests with the repository's TypeScript runner:

```sh
tsx --test --test-concurrency=1 packages/desktop-app/api/src/utils/route-admission.test.ts
node --test --test-concurrency=1 packages/desktop-app/api/src/services/core/sqlite-storage-contention.test.cjs
```

The storage check holds an independent writer beyond five seconds, tests health/settings reads,
and holds a permanent lock through the real 15-second recovery budget before verifying recovery.
These checks prevent admission from hanging or executing after abandonment; they do not guarantee
that storage, disk, native UI automation, or remote services will always be available.
