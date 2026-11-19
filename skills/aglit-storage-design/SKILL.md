---
name: aglit-storage-design
description: Design or review Aglit SQL schemas, storage-manager access paths, caches, and realtime subscriptions. Use when adding persisted resources, list APIs, background runtime state, or investigating database-related latency.
---

# Storage design

Read the relevant product architecture and development validation skills. Inspect the real storage backend and representative query timing before selecting a schema or changing behavior.

## Design from reads and writes

1. List the authorized read scopes, sorting, filters, expected cardinality, mutation rate, and retention requirements. IDs and requested workspace selectors do not grant access.
2. Choose canonical records and their access paths together. JSON rows in SQLite provide persistence, but a primary key does not index JSON fields or make full catalogue hydration efficient.
3. For growing filtered lists, use relational columns or a maintained read projection with indexes matching the authorized predicates and cursor ordering. Apply authorization before pagination. Inspect EXPLAIN QUERY PLAN with realistic cardinality.
4. Bound list reads and payloads. Keep migration, reconciliation, pruning, and session enrichment out of frequent list paths where possible. Do not hydrate all records just to serve one page.
5. Run SQL in the existing storage worker. Use transactions for related state and uniqueness constraints for idempotency. Preserve compatibility with overlapping runtime generations and legacy import/tombstone behavior.
6. Version persistent read projections and migrate their triggers atomically. Derive execution ownership from the canonical Task record: a manager's delegation mirror is not a second employee execution. Keep owner/device/chat/run enrichment bounded, and report offline or stale owners as partial results rather than empty boards.

## Retire duplicate persistence

Before adding another cache or write guard, trace live callers. Delete unreachable stores, mirrors, migration scanners and their retry/cache machinery once the replacement is active and the compatibility window has elapsed. Verify the retired request behavior locally. Preserve shared runtime classes and stored-state cleanup still used by other features; do not treat deleting code as permission to delete live data.

## Realtime and caches

- Prefer the storage manager's committed namespace subscription to browser full-list polling. Share a stream per authenticated principal/device/workspace and reference count consumers.
- Keep change events free of inaccessible record data. Reconcile through the authorized snapshot/list contract on initial connection and every reconnect. Never assume a stream grants read access.
- Cross-process changes must invalidate caches. Revisions/triggers must commit in the same transaction as records, ignore no-op writes, and survive rollback correctly. Watch only indexed revision points, with one bounded worker watcher instead of one catalogue scan per client.
- Separate definition changes from runtime lease heartbeats. Notify on user-visible state changes, not every scheduler renewal.
- Empty snapshots are valid cached results. Deduplicate in-flight work, preserve the previous snapshot while fetching, and guarantee a trailing refresh if another change arrives during that fetch.
- Request-local storage read coalescing must keep namespace-wrapper identity stable for existing isolate caches, invalidate before and after mutations, reject late stale fills, and stop caching when the HTTP response completes. Async context inherited by streaming or background callbacks must not prolong an authorization snapshot. Keep revocation reads fresh and never log storage keys or credential values.
- Release subscriptions, readers, retry timers, and streams on last unsubscribe, scope change, page inactivity, or access denial. Bound parser buffers and server backpressure. Preserve encryption and per-device credential isolation.

## Verification

Exercise actual behavior: scoped cursor reads, query plans, independent-process writes, no-op updates, rollback, deletion, overlapping subscriptions, reconnect reconciliation, access denial, and cleanup. Use the smallest focused tests and modular checks. For a performance claim, record representative before/after timings and request counts on the actual affected surface; distinguish network/proxy latency from SQL work. Do not infer a cause from polling alone.

## SQLite write contention

See [SQLite write contention](references/sqlite-write-contention.md) for runtime retry ordering,
worker availability, packaged-byte verification and the focused independent-connection tests.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
