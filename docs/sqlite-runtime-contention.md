# SQLite runtime contention

Task-board pagination uses a connection-local `TEMP` snapshot index. Those requests
must remain in their own ordered scope but bypass the durable mutation queue.
Otherwise a blocked auth, deploy or scheduler write prevents both existing pages
and cold snapshot creation, despite SQLite WAL allowing independent reads. Building
the temporary index does not mutate canonical tasks or grant access: TaskService
still supplies the authorized snapshot before pagination. Requests within that
snapshot scope remain ordered, and durable read-after-write ordering is unchanged.

The contention regression holds a real writer lock on another connection, queues
a durable write, and verifies cached pages, missing-snapshot lookup and cold snapshot
creation all finish before that writer is released. It failed with a one-second
starvation timeout before the queue change and passed afterward.

Managed generations share `storage-v2.sqlite` while providers drain. SQLite WAL
allows readers to proceed during another connection's write transaction, but even
an UPDATE matching no rows still needs the single writer lock.

Scheduler `run.claim` and `run.recover-expired` therefore probe for eligible work
before attempting a mutation. An empty, future-only, or resource-leased queue
returns without taking the writer lock. Recovery returns zero when no active lease
has expired. A later scheduler tick observes newly committed work.

Real claims repeat eligibility selection under `BEGIN IMMEDIATE`, then update the
selected run and resource lease atomically. The preflight is an optimization, not
a claim or authority to execute. Recovery retains its state/expiry predicate on
the UPDATE so another generation's heartbeat cannot be overwritten.

```mermaid
flowchart TD
  A[Scheduler poll] --> B[Read eligible candidate from WAL]
  B -->|None| C[Return without writer lock]
  B -->|Candidate| D[Acquire writer transaction]
  D --> E[Repeat eligibility check]
  E --> F[Claim atomically or return if another generation won]
```

Focused regression check:

```sh
node --test --test-concurrency=1 packages/desktop-app/api/src/services/core/sqlite-storage-contention.test.cjs
```

The test holds a real writer transaction on a second connection, checks idle polls
with future and leased work, races two generation workers for a single claim, and
checks actual expiry recovery. This change reduces avoidable writer contention;
it does not release another process's active transaction or establish fleet recovery.
