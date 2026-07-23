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
| exact-scope orchestration query | members | 0 | pages |

This reduces mutation writes by 67% for viewers and 50% for publishers. Indexed publisher reads replace an unbounded list-plus-N-read lookup with one bounded read after the new publisher record exists.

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
