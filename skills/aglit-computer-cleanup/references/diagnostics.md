# Diagnostic retention and generated plugin caches

Runner and child-command diagnostics use `pipeline-bounded-log.cjs`: one 8 MiB active
segment plus two predecessors per service under `artifacts/logs`, including stdout and
stderr. Do not forward the same bulk stream into unbounded LaunchAgent logs. Durable
chat/provider transcripts, SQLite databases/WAL, credentials and browser profiles are
not disposable runner logs. Optional MCP file diagnostics must remain explicit opt-in
through the provider adapters, with one shared byte cap enforced while writing; startup-only
rotation leaves long-running writers and an unbounded predecessor pool. Keep canonical stderr
forwarding complete. Never truncate durable records to meet a quota; fix repeated
full-context emission in the owning writer or use verified lossless storage compaction.
Bound optional captures at their producer and retire them through their canonical owner.

Codex diagnostic log pruning can fail independently of Pipeline builds. Query only
bounded diagnostic categories and allocation metadata first; a growing WAL that later
resets is not proof of permanent allocation growth. Agle's native Codex desktop
app-server repeatedly reported `SQLITE_CORRUPT_INDEX` (779) while pruning a 2.88 GB
`logs_2.sqlite`. A consistent read-only online-backup snapshot then showed damaged
`logs` table pages (root page 5), and a table scan returned `SQLITE_CORRUPT` (11).
The warning alone therefore did not qualify an index rebuild. Preserve the original
DB/WAL/SHM and all chat/state databases; never unlink a live diagnostic DB, checkpoint
or vacuum it as cleanup, or apply REINDEX without independently qualifying that the
damage is limited to indexes. Use supported app recovery only after its active work
is reconciled. Keep a private, verified snapshot outside Git; its apparent size is
separate from actual allocated overhead. Preserve unknown outcomes after interruption.

When a shipped cleanup policy leaves an eligible diagnostic pool untouched, verify
the actual runtime entry point. Agle shipped Wrangler retention through the standalone
API server, while Electron built its own HTTP server without starting that janitor.
Keep the shared idempotent janitor on both startup paths, after desktop HTTP readiness,
and preserve its production/dev boundary and open-file checks. Inspecting the helper
inside an ASAR proves packaging, not that the serving entry point calls it. Native
manual recovery and source integration remain separate from next-release adoption.

Session-scoped provider homes can retain generated plugin Git checkouts independently
of source worktrees. Mike's bounded native census observed 90 complete `.tmp/plugins`
scopes with 4.10 GB private allocation; ordinary Codex sessions still expanded about
47 MB each because shared-cache setup was gated on native computer control. Keep
ordinary managed sessions on the app-owned shared runtime cache too, while retaining
the customer browser's generated session-local plugin boundary. This source correction
does not retire dormant copies or prove installed runtime adoption. For historical
cleanup, distinguish exact generated cache roots from provider history, state databases,
authentication and active plugin owners; preserve unknown/modified content and measure
actual host and guest recovery separately. Miki's 308 ordinary copies and Brian's
300 copies exposed the same pool on other employees. Verify the actual guest
provider's packaged code and source revision: updating the physical Host app
alone does not deliver a guest adapter fix. Keep fleet cleanup and each installed
writer's next-cycle adoption as separate completion requirements.
