# Reads during large remote-auth snapshots

The Agle incident captured a 28 MB remote-auth snapshot write taking 17.9 seconds. A 430-byte settings read waited 13 seconds behind it, exceeding tool-routing admission deadlines even though /health was green. Yielding between requests does not preempt one synchronous SQLite write.

FileStorageManager retains one reference-counted backend and one mutation worker. A second worker opens the same canonical SQLite database read-only after schema initialization. It serves committed CRUD reads and task-board queries without durable writes or legacy imports. Temporary task-list indexes live only in that connection. Missing migration markers fall back to the primary writer. Locally preceding namespace writes remain barriers for subsequent reads, and every query observes the current WAL snapshot rather than a value cache. Last-owner disposal closes both workers.

Validated authentication no longer awaits persistence of IP, user-agent and last-access activity. Those metadata updates coalesce for 30 seconds. Credential changes, revocations, challenges and expiry changes retain their synchronous durable-write requirements. Failed metadata saves remain dirty and retry in the background.

Validation: CJS and TypeScript syntax checks; read-only worker queried the affected live settings record in 169 ms including startup, with no record contents exposed. Release acceptance requires agent and task-board reads, authenticated routing, a completed chat reply, and a stable serving generation.

Capacity reads use the same read-only worker, including their existing restricted workspace/OAuth selectors. The shared capacity reader preserves exact/alias/runtime snapshot transactions and input validation; only the mutation worker installs its existing indexes. Live read-only verification returned 39 workspace references in 93 ms and one task capacity selector in 341 ms.

Point lookups (`get`, `get-readonly`, and health) use a second bounded read-only
connection, separate from bulk list/discovery/capacity queries. This prevents a
catalogue read from blocking request-admission settings. Namespace ordering and
the single durable writer remain shared across both lanes; later reads still
wait for preceding writes in their scope. Both read workers terminate on close.

The `security/remoteAccess` snapshot remains on the bulk reader even for `get`: it
can be tens of megabytes and must not occupy the point/settings lane. Bootstrap
auth uses the normal bounded proxy budget because credential rotation awaits
durability. Resolve its assigned agent from authoritative device metadata; a
short latency timeout must not substitute the root persona.

Routine session activity is stored as version-1 rows in
`security/remote-session-activity`, keyed by session ID. Each row contains only
last-access time, IP and user-agent metadata. Startup overlays newer activity
onto existing canonical sessions; activity cannot create a session, rotate a
credential, change status, or extend expiry. Validated requests coalesce these
small writes for 30 seconds, retaining failed/newer writes for retry. Credential,
revocation, challenge, key and expiry changes still await the canonical snapshot.
Older generations retain compatibility with that snapshot; metadata may lag on
old code until it is upgraded. No auth record migration or pruning is performed.

Nonpersistent, user-initiated board list reads (`p1_employee` and `p1_task`)
await the final result when resolved tool metadata declares the action read-only.
They cannot resolve a deferred receipt through the session-file wait contract.
Use a 25-second execution ceiling, retaining any shorter configured timeout;
authorization, input validation, and approval checks still precede execution.

Apply the configured managed-workspace scope after merging bundled and stored
references. Stored imports cannot widen that scope; otherwise agent/chat and
task reads hydrate every historical local package despite a single assigned
workspace. Unmanaged runtimes and managed runtimes without an explicit scope
retain their existing reference selection behavior.

The bounded `run.get-latest-summaries` task-page query is a read in the shared
request classifier. It reads scalar run fields without changing persistent state,
so unrelated storage mutations must not delay it or wait behind it. Earlier
task-runtime operations remain ordering barriers for this query.
