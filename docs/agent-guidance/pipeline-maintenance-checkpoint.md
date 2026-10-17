# Native Pipeline maintenance checkpoint

This entry is an explicit original-profile recovery operation for the existing
Pipeline cleanup task. It is not called by deployments or task retries. It does
not expose an HTTP route or add employee SDK permissions.

The coordinator first verifies the device's registered physical host through
the existing Pipeline inventory. Run the reviewed source inside that original
device/profile, with its existing private key and stable SDK configuration.
Keep the same device, task, run, chat, approvals and serving app throughout.

## Contract and phases

`packages/types/schema/pipeline-maintenance-checkpoint.schema.json` is the closed
input contract. Pass one JSON object on stdin to
`scripts/deploy/pipeline-maintenance-checkpoint.cjs` using the device's existing
Node runtime with `node:sqlite`. Source revision must equal the clean checkout
HEAD. Unknown inputs fail before any operation.

1. **inspect**: read-only point lookups verify the private Pipeline journal,
   original task/run/chat, current key and idle single-runtime supervisor.
   Inspect the exact provider PID, parent PID, normalized native birth time,
   executable and original registry start time. Hash the current task/run
   projection, every pending approval row and its exact recovery files.
   Record the returned `snapshotSha256` with the original request.
2. **checkpoint**: use that value as `expectedSnapshotSha256`. Under an exclusive
   native maintenance lock, a backend transaction compares the original task/run
   owner and inspection snapshot, pauses only that task and run, releases its
   exact lease, and persists an idempotently named checkpoint audit event.
   Approvals and history are not written. A prior checkpoint is observed rather
   than replayed. The serving app and provider are not signalled in this phase.
   The same transaction installs and verifies canonical writer-fence triggers.
   Once its checkpoint event commits, old writers cannot insert, update or delete
   this task, its run projection, durable run or lease, even when their earlier
   application-level pause check preceded an await. Other tasks are unaffected.
3. **quiesce**: a separate explicit request, with the original snapshot hash,
   verifies the persisted checkpoint, unchanged approvals/recovery files and
   original owner/process identity again. It sends SIGTERM only to the exact held
   Grok provider, waits at most ten seconds, and rechecks pause/approval custody
   before recording quiescence. It does not signal the app, process group, host,
   other provider, or any helper process. No SIGKILL, restart or resume is used.

After an uncertain result, inspect the checkpoint and actual process first.
An error can follow a committed pause or delivered signal. Preserve that state;
do not retry a different checkpoint ID, restore an active task, or replay a job.
The empty-reason paused-run exception is not resume authority.

## Installed-owner limits and acceptance

The backend store opens the existing database without importing legacy data,
starting a general worker/scheduler or running general schema migrations. The installed
owner must already have the required tables and storage/task revision triggers.
Unsupported schemas require separate reviewed adoption. The native entry
currently supports the exact macOS Grok cleanup provider boundary only.
The explicit checkpoint installs nine dedicated fence triggers atomically with
its pause. Unknown trigger definitions abort that transaction. An older
checkpoint without this fence cannot quiesce. The hold persists after provider
exit; ordinary resume/terminal writes are rejected until a separately reviewed
explicit maintenance-release operation is adopted. This entry provides no
automatic release, audit deletion or resume path.

Source checks and read-only inspection do not prove quiescence. Before native
execution, review the exact source and checkpoint request. After an authorized
execution, verify the same app stays healthy, the exact provider exits, the
original task/run remain paused, both approval rows and recovery files remain
unchanged, and no replacement provider/queue owner appears. Preserve original
history and show the pending approvals on the product surface when available.
Concurrent original-runtime finalization is an acceptance risk; an approval
change or owner mismatch fails closed and does not automatically undo the pause.

A quiesced maintenance owner is not an event-continuity pass. The next authorized
release must independently satisfy readiness for every provider still retained
at candidate startup, including actual session/global events and task linkage.
Record a zero-owner bootstrap honestly; never fabricate an in-flight pass.
