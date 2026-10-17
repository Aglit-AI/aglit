# Cloudflare KV operation budget

## Production baseline

The `USER_SESSIONS` namespace was the dominant hot namespace on 2026-07-22. Cloudflare's July 1–31 dashboard showed:

| Operation | Total | Last-24-hour rate at capture |
| --- | ---: | ---: |
| Reads | 24.1M | 14.3/s |
| Writes | 903.6k | 3.1/s |
| Lists | 102.03k | 0.4/s |
| Deletes | 1.31k | 0/s |
| Keys | 35.93k | n/a |

The realtime desktop adapter caused multiplicative work:

- a viewer mutation rewrote the primary record and two scope-membership keys (3 writes);
- a publisher mutation also rewrote the source-membership key (4 writes);
- every source lookup listed a prefix, then fetched every returned session record;
- orchestration polling similarly listed the exact-scope prefix and fetched every member;
- session creation checked the publisher prefix before creating each viewer.

Cloudflare KV metrics are namespace-wide, so sampled structured logs provide the route/prefix/caller split. Search Worker observability for `[CloudflareKVOperation]`. Each JSON payload contains `namespace`, `caller`, `flow`, `keyPrefix`, operation counts, cache outcome, `sampleRate`, and `estimatedMultiplier`. Multiply sampled counts by `estimatedMultiplier` when comparing callers. Never include session IDs, user IDs, tokens, or unhashed scope identifiers.

A 30-minute production capture after the realtime index deployment still showed 39.8k reads, 8.3k writes, 112 lists, and one delete. Live sampled logs confirmed the realtime publisher lookup was using the direct `remote-desktop-realtime-source-active:` index with a cache hit, while the same remote-access flow validated the `session:` auth record on every request. The auth validator explicitly bypassed Cloudflare caching and the service is constructed per request, making `authorization-session-validate` the remaining repeated-read hot path.

A follow-up capture on 2026-07-23 showed that an isolate-local one-second cache was insufficient: the last-24-hour rate reached 41.6 reads/s, 3.5 writes/s, and 0.2 lists/s. Isolate churn and concurrent authenticated polling repeatedly missed the local cache. The validation layer therefore uses the Worker Cache API as a POP-shared, one-second positive cache in front of the canonical KV record.

The first 30-minute window after deploying that auth cache still measured 70.2 reads/s, 2.6 writes/s, and 0.7 lists/s. Sampled events showed `authorization-session-validate` requests completing with zero KV reads, so the remaining read amplification was attributed to `realtime-session-load` for `remote-desktop-realtime-session:` records. Read-only scope enumeration and source-track validation now use the same bounded POP-shared caching pattern; mutation and deletion paths deliberately bypass it.

## Realtime storage contract

Realtime records remain inside the existing authenticated `USER_SESSIONS` boundary and retain a 24-hour TTL.

| Key | Value | Write policy |
| --- | --- | --- |
| `remote-desktop-realtime-session:{sessionId}` | Complete session record | Create and only when tracks/data channels change |
| `remote-desktop-realtime-scope:{scopeHash}:{sessionId}` | Session ID | Create/delete only; legacy exact-scope query compatibility |
| legacy device/stream scope key | Session ID | Create/delete only; remove after all supported clients use full scope |
| `remote-desktop-realtime-source-active:{deviceStreamHash}` | Complete active publisher record | Create and publisher mutation; direct indexed source lookup |
| `remote-desktop-realtime-source-scope:{deviceStreamHash}:{sessionId}` | Session ID | Read-only migration fallback for sessions created before this contract |

The direct publisher key is an indexed materialized view. It is updated in the same `Promise.all` as the primary record. A malformed or mismatched direct index is deleted and lookup falls back to the legacy prefix. New sessions do not create legacy source-membership records. Exact-scope membership remains immutable between create and delete, so hot track and data-channel mutations no longer rewrite indexes.

Operation budgets per logical call:

| Caller | Reads | Writes | Lists |
| --- | ---: | ---: | ---: |
| viewer create | 0 | 3 | 0 |
| publisher create | 0 | 4 | 0 |
| viewer mutation | 0 | 1 | 0 |
| publisher mutation | 0 | 2 | 0 |
| indexed publisher lookup | 1 | 0 | 0 |
| legacy publisher fallback | 1 + members | 0 | pages |
| repeated empty publisher lookup within 5 seconds | 1 | 0 | 0 |
| exact-scope orchestration query | at most 1/member/POP/s | 0 | pages |
| source-track validation | at most 1/session/POP/s | 0 | 0 |

This reduces mutation writes by 67% for viewers and 50% for publishers. Indexed publisher reads replace an unbounded list-plus-N-read lookup with one bounded read after the new publisher record exists.

### Publisher outage discovery

Concurrent source lookups for the same device/stream and concrete KV binding share an in-flight
lookup, including its active-index read. Settled results are not retained. Every later lookup
reads the active publisher index before consulting the five-second empty legacy-scan cache, so a
newly published live session is immediately discoverable. Failed scans are never negative-cached.
Both retained empty scopes and in-flight scopes are bounded at 512. The fallback still checks
device/stream membership and publisher leases; this discovery cache grants no authorization.

Caller `realtime-source-query-empty-cache` records the remaining active-index read when a legacy
scan is suppressed. This reduces KV reads/lists and work inside each invocation. It does not
reduce the number of incoming Worker requests; bill attribution still requires current Worker
and namespace analytics. Local SQLite contention can separately amplify retries at the client
or proxy and must not be reported as a measured Cloudflare billing cause without that evidence.

### Realtime read-cache contract

Read-only realtime consumers may use a one-second Worker Cache API entry in front of the canonical session record:

- the cache key contains a SHA-256 digest of the realtime session ID and no user, workspace, chat, agent, device, token, or unhashed session identifier;
- create and mutation writes refresh the cache only after scheduling the canonical storage writes, and delete evicts it;
- cache entries expire after one second and are accepted only when the embedded realtime session ID matches the requested ID;
- scope-member enumeration uses caller `realtime-scope-member-load`, source-member migration fallback uses `realtime-source-member-load`, and source-track authorization uses `realtime-source-track-validation`;
- cached records are permitted only for read-only filtering and source-scope comparison after route authentication and device authorization have succeeded;
- any operation that mutates or deletes a realtime session must load the canonical KV record. This rule prevents stale read-modify-write updates, lost track/data-channel changes, and authorization decisions based on a prior record version;
- cache lookup, population, and eviction failures fail open to canonical KV without weakening authorization or changing storage correctness.

During repeated reads of one realtime session, the billed-read target is at most one canonical read per active POP per second. The cache does not change the 24-hour canonical TTL or the existing scope indexes.

## Authorization validation cache contract

Authenticated requests still validate the canonical `session:{sessionId}` record in `USER_SESSIONS`; cookies and route authorization rules are unchanged. Two bounded positive-cache layers coalesce repeated validation for one second:

- an isolate-local cache is partitioned by the concrete KV namespace binding and capped at 256 sessions with least-recently-used eviction;
- the Worker Cache API shares positive validation across isolates in the same Cloudflare POP;
- the shared cache key contains only a SHA-256 digest of the opaque session ID, never the session ID, user ID, email, or token;
- only parsed, unexpired records with `isValid: true` are cached;
- missing, malformed, expired, and invalid records are never cached and continue to delete corrupt/expired canonical records;
- logout evicts both cache layers while deleting the canonical session and token records;
- the maximum cross-isolate revocation staleness introduced by the cache is one second;
- sampled `[CloudflareKVOperation]` events use caller `authorization-session-validate`, prefix `session:`, and `cache: isolate|edge|miss` without logging session or user identifiers.

This uses the Worker Cache API rather than KV's long-lived edge cache, preserving the existing one-second revocation bound. Under repeated polling for one authenticated session, billed reads are limited to roughly one read per active POP per second instead of one read per request or per isolate.

## Correctness and auth boundaries

- Route authentication and device-signature checks run before storage access and are unchanged.
- A direct publisher record is accepted only when its participant role is `publisher` and its device/stream scope matches the requested scope.
- Full workspace/chat/agent authorization remains enforced by the request handler; the direct index grants no access.
- TTLs are identical to the primary session TTL.
- Legacy fallback stays enabled through the migration window so in-flight sessions survive deployment.

## Alerts and response

Create Cloudflare notifications or the equivalent billing alerts for:

- `USER_SESSIONS` writes above 1.0/s for 15 minutes or above 75k/day;
- reads above 8.0/s for 15 minutes or above 500k/day;
- lists above 0.1/s for 15 minutes or above 5k/day;
- write/read ratio above 0.20 for 15 minutes;
- `realtime-source-query-legacy` above 5% of source lookups 24 hours after deployment;
- `authorization-session-validate` cache hit rate below 80% for 15 minutes during normal authenticated traffic;
- shared `cache: edge` hits below 50% of non-isolate validations for 15 minutes, indicating Cache API bypass or POP churn;
- more than two auth validation misses per active session per second, indicating isolate churn or a bypass regression;
- realtime read-cache hit rate below 80% for `realtime-scope-member-load`, `realtime-source-member-load`, or `realtime-source-track-validation` during repeated traffic;
- more than two canonical `remote-desktop-realtime-session:` reads per active realtime session per second in one POP;
- any cached realtime record used by a mutation or deletion caller; treat this as a correctness incident and roll back immediately;
- any caller whose sampled weighted operation count grows by more than 50% week over week;
- more than two production Worker deployments in one hour, to catch deploy/retry loops.

On alert, split sampled events by `caller`, `flow`, `keyPrefix`, and `cache`; correlate with Worker route request volume and deployment timestamps. Check for repeated create-session retries, orchestration polling, notification claim retries, health refreshes, and prefix scans before raising the namespace budget.

## Production validation

1. Capture the namespace rates over a stable 30-minute window before deployment.
2. Deploy once; record the Worker version and timestamp.
3. Exercise chat send/response, task completion, notification delivery/claim, desktop publisher startup, viewer connect/reconnect, input, and stream teardown.
4. Wait for a comparable production window and capture Cloudflare rates again.
5. Require at least a 40% write-rate reduction and a 30% combined read/list reduction during comparable desktop-stream traffic, with no increase in errors or reconnects.
6. Keep the deployment only if the product journeys pass and the direct-index cache hit rate exceeds 95% after the 24-hour migration window.


## Shared browser inventory and public asset routing (2026-10-17)

`remoteDeviceInventoryStore` is a memory-only Zustand vanilla store shared by remote
bootstrap, device-name projection, header refresh and global recent-chat target discovery.
The account inventory is global to the authenticated account; device/workspace selection
is not an authorization scope and does not create a separate roster cache.

The store shares in-flight work, caches valid empty snapshots, and revalidates after
30 seconds. Explicit refreshes join pending work. Credentials remain in a private
scope-fingerprint closure, never in Zustand state, devtools or persistence. Changed
auth headers, account email, auth generation or origin select a fresh cache epoch.
Logout, auth-change events, relevant cross-tab storage events, and device mutations
invalidate the store. Late pre-invalidation responses cannot repopulate the snapshot.
401/403 evict the old roster; transient failures retain only the previous UI snapshot,
without refreshing its timestamp. Server-side authorization still runs for every API.

```mermaid
sequenceDiagram
  participant C as Bootstrap / names / header / history
  participant Z as Account inventory Zustand store
  participant A as Authorized device-list API
  C->>Z: Load account inventory
  alt Fresh snapshot or pending request
    Z-->>C: Reuse snapshot or same promise
  else Expired or explicitly refreshed
    Z->>A: One device-list request
    A-->>Z: Authorized snapshot
    Z->>Z: Check account epoch and invalidation revision
    Z-->>C: Publish current snapshot
  end
```

Worker-first routing remains enabled for every path except the already-public
`/assets/*` build files and `/favicon.png`. API namespaces, scoped HTML, notification
capabilities and unknown paths still enter the Worker. `copy-chat-dist.cjs` copies the
static asset response protections into `_headers`, since direct assets no longer run
through the Worker security-header middleware. Apply routing changes to production
and dev Wrangler configurations together.

The existing `request-kv.ts` middleware already coalesces supported KV reads inside
one request. This change retains its authorization, mutation invalidation and bypass
semantics rather than adding another backend cache.

### Controlled measurement

Run `node scripts/benchmarks/measure-cloudflare-efficiency.cjs <before-revision>`
with the normal public-api development dependencies installed. An isolated dependency
package can be selected via `AGLIT_BENCH_DEPENDENCY_PACKAGE`; an optional
`AGLIT_BENCH_REPORT` saves JSON. The harness runs a local HTTP inventory endpoint
and the Cloudflare local runtime; it never deploys or calls production.

Against `33b35efd540b`, concurrent bootstrap/names/header/history followed by ten
history refreshes inside 30 seconds made 12 HTTP inventory requests before and 1
after (91.7% fewer). Twenty static requests made 20 Worker invocations before and 0
after. Four API/capability/scoped/unknown routing checks reached the Worker in both
configurations, and direct asset security headers were verified. These figures are
controlled measurements, not measured production invoice savings. Production savings
must compare stable traffic windows after the committed revision is deployed.
