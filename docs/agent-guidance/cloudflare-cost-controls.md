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
