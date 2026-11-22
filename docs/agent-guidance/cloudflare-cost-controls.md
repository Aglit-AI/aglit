# Cloudflare cost controls

Production managed devices resolve their stable device API origin from the bundled
registry and origin template without reading `SUBDOMAIN_REGISTRY`. The production
subdomain proxy already forwards these named-tunnel aliases directly. Development
(including isolated localhost squads) and unmanaged devices retain registered-origin
lookups. This is transport resolution only: session validation, signed employee
requests, team policy and device authorization still run at their existing boundaries.
Do not replace this with a negative cache that delays new registration discovery.

```mermaid
flowchart LR
  A[Existing request authentication and authorization] --> B{Production managed device?}
  B -->|Yes| C[Stable device API origin: zero routing KV reads]
  B -->|No| D[Current registered-origin lookup]
  C --> E[Existing signed tunnel forwarding and runtime checks]
  D --> E
```

Production notification attention uses authenticated user-global SSE, not five-second KV polling. Preserve that path and its reconnect replay and visibility cleanup when deploying.

Native push sends verify the managed-device signature and recipient authorization without writing a replay marker to R2. Existing notification replay objects can expire under the bucket lifecycle rule.

Notification audit history shares the existing `USER_NOTIFICATION_EVENTS` Durable Object. Keep at most 100 records per authenticated user for 30 days; SSE replays only the last ten minutes. Normal sends do not duplicate the audit into `PUSH_DEVICES` or list KV records for pruning. The authenticated history endpoint imports the bounded legacy KV history once, then reads only a recovery marker from KV. An object outage writes a legacy audit and updates that marker, so the recovered object imports the missing records without repeating OS push delivery. Legacy data and the seven-day latest-notification compatibility endpoint remain available.

The canonical audit uses the object's `audit` key; the legacy `events` key owns only stream replay. Keep these separate so an overlapping older Worker or its ten-minute alarm cannot prune canonical audit history. Non-attention audit records are persisted without being broadcast to stream listeners.

Successful device delivery updates `lastNotificationAt` at most once every five minutes; exact delivery times remain in the audit. Invalid push tokens still expire immediately. Device records and notification preferences remain authoritative KV reads; do not cache them in a way that extends access or delivers to a revoked installation.

```mermaid
sequenceDiagram
  participant Sender
  participant API as Authenticated Worker
  participant KV
  participant Events as Per-user Durable Object
  Sender->>API: Send notification
  API->>KV: Read authorized recipients, devices and preferences
  API->>Sender: Deliver OS push
  API->>Events: Persist bounded audit and fan out SSE
  Note over API,KV: KV audit write/list only if the object is unavailable
  Sender->>API: Read notification history
  API->>Events: History for verified principal
  Events->>KV: Check recovery marker; bounded import when needed
  Events-->>Sender: Recent audit records
```

Optional signed-in name/photo enrichment uses a bounded 30-second cache keyed by the USER_REGISTRY binding, shared across request-local service instances. Profiles do not grant access: session validation, CSRF, revocation and route authorization still execute independently. Another isolate may show updated profile presentation earlier; all isolates refresh within the existing profile TTL.

Realtime scope reads always fetch the current snapshot. When it is absent and the legacy index is empty, suppress repeat legacy lists for five seconds in a bounded namespace-specific isolate cache. Successful scope writes invalidate that marker. No empty KV snapshot is persisted, avoiding an empty-reader write racing with a new publisher. A legacy-only change from another isolate is discovered after at most five seconds, subject to KV's existing consistency behavior.

Public API and subdomain Workers retain ten percent of diagnostic invocations/logs. Persistent product audit records and notification history remain complete. Do not use sampled diagnostic logs as an exhaustive audit trail.

Replay nonces are atomically claimed in R2 with onlyIf. Signature verification accepts at most five minutes of clock skew; even a future-dated request becomes invalid within ten minutes of its first possible acceptance. Keep nonce objects for a full day, then expire only the managed-model/nonces/ and employee-delegation/nonces/ prefixes. Lifecycle cleanup is asynchronous. Package artifacts and VM images retain their existing policies.

Preview lifecycle changes with `node scripts/deploy/cloudflare-nonce-retention.cjs`; apply only in an authorized production release with `--apply`. The script preserves existing rules, rejects conflicts and verifies readback. Worker releases must use an isolated output directory, preserve the current notification bindings/migrations, and pass focused profile-cache, realtime-scope and authentication checks before upload.

Remote login/status responses may repeat the same runtime session token. Routing mappings read shared KV state and skip unchanged writes for 24 hours, renewing their seven-day expiry daily. Token rotation, device reassignment, expired and invalid timestamps write immediately. These mappings remain routing hints; do not bypass session validation or device authorization. Ready publisher replicas populate the active discovery index during their initial session write instead of repeating the session and scope writes afterward. Half-started publishers still preserve the prior ready source.

Cloudflare's Durable Object aggregate `errors` includes `clientDisconnected` outcomes. Report invocation status alongside the count and distinguish canceled SSE readers from exceptions, overload and resource limits. Do not call disconnects notification-delivery failures or suppress genuine failures. Compare KV operations by namespace and API request volume: `USER_SESSIONS` also stores desktop realtime records and routing hints, so namespace writes are not necessarily authentication-session writes.

Task lists and task-title consumers share one live refresh owner per QueryClient,
authenticated identity, device and exact query key. Sharing only the SSE transport
is insufficient: independent view timers can join the same in-flight request and
each schedule an unnecessary trailing fetch. Reference counting the refresh owner
coalesces those timers while retaining a trailing refresh when an event overlaps
an independent older fetch. The last consumer releases its timer and stream claim.

All live task-query consumers pause when document/mobile visibility becomes
inactive, including task titles in chat headers. Task-title queries retain cached
data while inactive and become enabled again on return. The existing authenticated
task stream publishes an initial invalidation after subscribing, so reconnects
reconcile missed changes through the ordinary authorized query. Explicit browser
automation activity continues to use the shared visibility lease. Backend tasks
continue running while presentation reads are paused.

```mermaid
flowchart LR
  A[Visible task list or title consumers] --> B[One reference-counted owner per scoped query]
  B --> C[Shared authenticated device stream]
  C --> D[Coalesced query refresh and one trailing refresh if needed]
  D --> A
  A -->|Last consumer hides or unmounts| E[Release timer and stream claim; retain snapshot]
  E -->|Visible again| B
```

A bounded replay using the actual hook and repository-pinned TanStack Query core
5.100.9 measured three title consumers receiving one synthetic change: loader
calls fell from three to one, and hidden-tab calls from three to zero. An event
overlapping an older independent fetch still caused the required trailing read
(two total loader calls after the change). These are isolated request-count
measurements, not a production cost or latency forecast.

Large failed-build retention candidate pages batch their pin lookup in the same
selection transaction. Four bounded groups cover release references, baseline
references, active jobs at the same SHA and jobs with build metadata at that SHA.
Each group retains its row count and sole owner so a candidate's self-reference
does not protect itself. The result contains at most four groups per candidate,
with a hard 100-candidate input bound. Pages with four or fewer eligible records
retain their original early-exit queries; recent, leased, invalid or built jobs
are filtered before batching. No indexes or heartbeat writes are added.

Final `retention-authorize` still rereads the exact current job and repeats the
original individual pin query. Batch selection is not deletion authorization.
Age, state, artifact, host scope, lease, cursor and filesystem ownership guards
remain in force; no retention policy or cleanup cadence changes.

```mermaid
flowchart LR
  A[Authorized bounded failed-build page] --> B[Existing eligibility guards]
  B --> C{More than four eligible candidates?}
  C -->|Yes| D[One bounded grouped pin query]
  C -->|No| E[Original individual pin lookups]
  D --> F[Candidate IDs and unchanged revision]
  E --> F
  F --> G[Separate final authorization: fresh exact-job read and original pin query]
```

Pipeline SQL cost diagnostics use request-scoped AsyncLocalStorage for HTTP,
WebSocket runner frames and alarms. Native SQL cursors are returned unchanged;
row counters are read after the operation consumes them. Operations reading at
least 2,000 rows always emit `[PipelineSqlCost]`; smaller operations are sampled
at 1/128. Each event includes the operation/action from closed allowlists, total
SQL rows read/written, call count and the top three static SQL fingerprints.
It excludes bindings, result data, job/device IDs, source revisions and credentials.
The collector holds at most 512 cursor references per operation and reports an
omitted count if that bound is exceeded. Its diagnostic failures cannot replace
a runner result or lease outcome. It adds no database queries or writes.

This identifies expensive production operations before changing their cadence,
ownership or release guards. A SQL fingerprint is the eight-digit unsigned
FNV-1a hash of the exact statement text (UTF-16 code units); map it against source
or a bounded native replay. Cloudflare account totals remain the authority for
overall usage, and log sampling is not a substitute for those totals.

The Pipeline dashboard batches host-history selection across configured devices.
One indexed build cursor preserves early exit once every device has its latest
build and latest successful build. Three SQL window queries select each device's
latest deployment, latest non-cancelled deployment and latest successful receipt.
The receipt query retains SQLite's original checkedAt/createdAt ordering, including
null and legacy scalar values. The returned display projection contains at most
five candidates per device; final job-ID deduplication and lease redaction remain
unchanged. This is a read-path change: no indexes, projection tables, triggers,
heartbeat writes, ownership gates or retention policies are added.

User-owned Anywhere Access registration is separate from presence. The Desktop
publishes registration on enablement or stable metadata changes; its minute
refresh sends only platform/spec telemetry to the authenticated device heartbeat.
Battery, free disk space and last-seen changes do not invalidate registration.
The heartbeat rereads the current owner's enabled device record and never creates
or re-enables a registration. Device lists merge telemetry only after selecting
the caller's authorized personal, shared and managed devices.

Older clients and process restarts may repeat the registration request. When its
stable registration fields match, the API writes presence to the existing SQL
telemetry store instead of rewriting USER_TUNNELS, the global device row and its
two indexes. Unbound development environments retain registration compatibility;
the new heartbeat fails closed when telemetry persistence is unavailable.
Managed employee devices retain their signed telemetry route.

```mermaid
flowchart LR
  Enable[Enable or change registration metadata] --> Register[Authenticated registration and indexes]
  Monitor[Healthy tunnel monitor] --> Heartbeat[Owner-authorized telemetry heartbeat]
  Heartbeat --> Presence[Existing SQL telemetry ledger]
  Register --> Catalog[Authorized device catalog]
  Catalog --> Merge[Merge live telemetry for visible devices]
  Presence --> Merge
```

Validate registration/heartbeat counts separately from account totals. Namespace
metrics alone cannot distinguish registrations, telemetry and other device writes.
Do not claim dollar savings until the source-bound release and a comparable live
billing window have been observed.

## Background Pipeline requests

The runner queues a signed receipt-ready event on device when an attempt
closes. The controller reads the original receipt and logs on that event
and uses the existing closure checks before admitting dependent steps.
The hint is authenticated and coalesced at the controller. It does not
require an R2 replay marker because it cannot authorize or apply a result.
Existing attempts get one recovery read and newly requested cancellations
trigger an observation. Failed delivery retries remain device-owned.
Roll this out with the relay and both endpoint versions together.

The device outbox retries failed Pipeline push delivery after one minute,
then doubles the delay up to 15 minutes while the same controller owns the
outbox. A successful acknowledgment clears the retry. Device inventory
and legacy chat-star export authorization use the authenticated subject and
checked team catalog directly, without loading unused legacy company memberships.

## Chat-star cutover

The owning desktop stores remote star preferences in SQLite, keyed by the
verified viewer email, employee, and chat. The tunnel relays requests only.
Use the device star routes from an updated client before retiring the cloud
writer. Coordinate the renderer, desktop runtime and Public API versions:
older clients cannot save stars once the cloud writer is retired.

Retain the read-only legacy export during migration. The client imports
choices for reachable authorized devices, including explicit unstars, only
when the export email matches the verified device viewer. Import never replaces
a device choice. Verify readback for existing users and handle offline devices
before removing the export and its Durable Object binding. Removing an API
route does not authorize deleting deployed preference data.

## Measure OpenOrange usage

Run the KV collector on the original host with the Worker stdout log and a completed UTC window. The collector reads at most the last 16 MiB. It reports complete aggregate batches per worker and binding, boundary exclusions, and whether it skipped the log prefix. An empty window has unknown usage. Use a stable, bounded log extract covering the window for older or rotated logs. Verify that the installation was serving OpenOrange throughout the interval.

```sh
node scripts/dev/open-orange-cost.cjs --log "$WORKER_STDOUT" --start "$START_UTC" --end "$END_UTC" --save
node scripts/dev/cloudflare-cost.cjs --origin https://staging.aglit.ai --samples 15
```

The first command estimates the Cloudflare-equivalent marginal cost of observed KV operations before shared allowances. It includes attempted operations. Host compute, disk, networking, R2, D1 and Durable Object usage require separate evidence. For hosted services use provider usage and invoices. [Workers KV pricing](https://developers.cloudflare.com/kv/platform/pricing/)

The second command measures HTTP timing and status on the serving endpoint. A read-only authenticated route on Staging or loopback accepts a session through `AGLIT_COST_SESSION` with `--session`. Use `--save` on either command for private, dated reports in `~/.aglit-ai/cloudflare-cost/`. Compare the same revision, route and workload. Historical reports retain their original measurement mode.


### Replay an API build on OpenOrange

Run the trusted compiled API artifact with its matching `bindings.json`. The replay starts a loopback OpenOrange instance in a temporary directory and seeds a synthetic account. Cases run sequentially against that one disposable store. The default workload includes health, provider discovery, signed-out profile, signed-in profile and an empty device inventory. Use repeated `--case` arguments to select a subset.

```sh
node scripts/dev/open-orange-cost-replay.cjs --dist "$SERVER_DIST" --samples 10 --save
```

Each case reports response status, operation counts, and a Cloudflare-equivalent subtotal for the sample and per million requests. Artifact hashes identify the build. Seeding is outside the measurement. The meter observes foreground API binding calls including per-key KV reads, R2 Standard Class A/B operations, and Durable Object fetch requests. CPU defaults to unpriced. Supply `--cpu-ms` only with an independently measured mean appropriate for the selected cases. Internal SQL, downstream handlers, background work, storage, allowances and hosting costs require separate evidence. [Workers](https://developers.cloudflare.com/workers/platform/pricing/) · [KV](https://developers.cloudflare.com/kv/platform/pricing/) · [R2](https://developers.cloudflare.com/r2/pricing/) · [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/)
