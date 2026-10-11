# Remote-access storage contention

SQLite WAL permits concurrent readers but only one writer across the active runtime, draining
runtime and supervisor. A process-local mutation queue alone cannot prevent contention between
those processes. The storage worker uses short native busy waits and bounded asynchronous
retries; independent reads must not sit in the global mutation queue. Durable task reads still
wait behind earlier runtime mutations to preserve read-after-write ordering.

## Auth snapshot backpressure

`RemoteSessionService` stores the existing version-one auth snapshot under
`security/remote-access.twoFactorState`. Snapshot size grows with the session/key catalogue;
concurrent requests must not each serialize and enqueue a complete copy of that catalogue.

`DirtyStateWriter` tracks changed and committed revisions and permits one snapshot write in
flight per service. Changes before snapshot construction collapse into that snapshot. Changes
during its write collapse into a trailing snapshot. Each caller succeeds only after its requested
revision is committed; continuing later activity cannot strand an already saved rotation. A rejected
write rejects the waiters, preserves the dirty revision, and allows a later caller to retry. An older completion cannot clear newer changes.

```mermaid
sequenceDiagram
  participant Requests as Concurrent auth requests
  participant Writer as DirtyStateWriter
  participant Storage as Existing storage worker
  Requests->>Writer: Mark changes and flush
  Writer->>Storage: Construct and write one current snapshot
  Requests->>Writer: More changes while write is pending
  Storage-->>Writer: Commit first snapshot
  Writer-->>Requests: Resolve callers covered by first snapshot
  Writer->>Storage: Construct and write latest trailing snapshot
  Storage-->>Writer: Commit trailing snapshot
  Writer-->>Requests: Resolve callers covered by trailing snapshot
```

This preserves the snapshot schema and compatibility with overlapping generations. It does not
prune sessions, change token lifetime, or migrate auth records. Those require a separate storage
and authorization migration, including compatibility with older generations. Earlier generations
retain their existing write behavior until an authorized rollout retires them.

Focused coverage exercises concurrent token rotations against the real service, changes during
an in-flight write, rejected persistence and retry, and SQLite lock recovery/read ordering. These
checks establish the changed boundary; they do not establish live rollout performance or billing
savings. Cloudflare discovery budgets are documented in [the KV operation budget](../cloudflare-kv-operation-budget.md).
