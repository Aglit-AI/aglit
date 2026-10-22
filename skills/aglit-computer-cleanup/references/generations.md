# Compiler and application generations

- Generations: retain zero inactive application copies for rollback. The October 20
  user policy recovers by a fresh deploy. Use the supported collector to retire old
  app payloads and reconcile their rollback selections after verified handoff.
  Preserve the current or deliberately paused selected app, actual native helpers,
  session/provider/peer use and deployment/build leases. Preserve referenced builds
  used as incremental or delta bases independently of application rollback policy;
  an inactive process or an older artifact alone does not make a build base obsolete.
  An unknown active-use pin
  requires reconciliation; an old rollback label alone does not require retention.
  Preserve source, Git history, user data, credentials and small provenance receipts.


Managed cleanup workflows must ship the canonical code-owned runbook and required
native collectors from the same reviewed release, with source revision and file hashes.
Do not require a repo checkout or a missing local skill catalog on artifact-only devices.
Read the workflow-supplied canonical skill file directly and retain the existing task/run.
Its compiler collector and Windows native adapter are adjacent to the shipped skill.
Pass the exact verified compiler root with `--root` and each verified runtime
user-data location with `--state-root`; the artifact directory is not a generation
root. Start with `--summary`, then use bounded serial `--apply --max-candidates 4`
batches only after native guards pass. Preserve current/rollback selections and
record the item ledger and actual free-byte change. Explicit Pipeline operator
scope and capacity targets take precedence over older daily defaults. Managed
system prompts and tool definitions remain the installed code-owned workspace
versions; do not create alternate copies or infer tool authority from this skill.
A missing shipped collector is a concrete packaging blocker, never permission to bypass
native ownership, mapping, release-pin or approval checks.

Include the exact owning project's
`packages/desktop-app/dist-dev-electron/generations` compiler output even when its
source checkout is dirty or protected: count direct generation directories and measure
only that provenance-known payload with a bounded ledger. Treat it separately from
managed deployment bundles. Protection of source does not explain or reclaim compiler
output. In the observed Windows incident, 469 compiler generations contained
52,732,222,884 logical bytes in just 938 measured executable/entry files; this was a
lower bound, not an exclusive allocated-byte reclaim or a daily growth rate.

Use `node packages/desktop-app/scripts/prune-dev-generations.js --summary` first on
the owning platform. A failed process, mapping/open-file, controller or durable-pin
inventory means preserve; never bypass it with manual deletion. Windows inspection
must retain file mappings, an exact shell cwd and unexpected junctions as well as
command-line references. Use bounded native read-only diagnosis before actual collection. Use small
serial bounded batches; keep a disposition for every deferred generation, preserve
current/rollback/runtime data, and measure actual free-byte delta after each accepted
batch. Inspect original errors and repair the supported collector under its existing
source owner. Keep paused release-generation cleanup with its original release owner.

On macOS, the compiler collector inventories `/bin/ps` plus `/usr/sbin/lsof`, reads
durable selections in `~/Library/Application Support/Aglit AI{, (Dev)}/deploy/runtime-generations.json`,
and checks the existing launcher owner under `os.tmpdir()/aglit-ai-dev-electron-launch.lock`.
On Windows it inventories `Win32_Process`, expands executable/argument path aliases,
reads `%APPDATA%/Aglit AI{, (Dev)}/deploy/runtime-generations.json`, and checks every
candidate file/directory through the native adapter before removing any surrounding
content. Resolve actual owning user-data, temporary and project paths; custom or unknown
locations must be accounted for before collection. Include the configured
`AGLIT_USER_DATA_PATH` and repeat
`--state-root <absolute-owning-user-data>` for additional verified supervisor roots.
The collector preserves both the platform temporary launcher lease and the existing
legacy `TMPDIR || /tmp` lease; never move a live lock as cleanup.
Windows keeps its persistent PowerShell policy unchanged. Invoke the shipped native
adapter with process-local `-ExecutionPolicy Bypass`, as the managed installer does.
On Eglit, the collector failed before inventory under `Restricted`; the exact adapter
completed read-only inventory with that process-local option. Diagnose the original
adapter failure before treating a generic deferred summary as a locked generation.
The authoritative supervisor selection is the `deploy/runtime-generations` key in
`storage-v2.sqlite` (`storage_entries`), with `deploy.json` and
`deploy/runtime-generations.json` retained as conservative legacy inputs. The collector
reads only that key through read-only native Node SQLite, and refreshes it after native
inspection immediately before removal. Missing SQLite support or an unreadable/invalid
existing database means defer, never treat the removed legacy file as empty pins.
Never transfer a Mac pin inventory
to Windows or use process command lines as its only safety proof. Use bounded native summaries, syntax checks and actual device outcome checks. On macOS verify the real
read-only summary and fresh process/open-file/controller/durable selections; on Windows
retain native fixture errors and correct the collector before any accepted batch.

For a legacy Windows launcher lease without `controllerPath`, use the supported
read-only exact-PID probe and collector compatibility path. The observed launcher uses
three positional argv tokens, not `--controller`. Bind the lease to live Node executable,
creation time (lease written within one second after creation), exact existing launcher
script and absolute existing generation controller. Unknown fields, PID reuse, missing
paths and malformed/ambiguous arguments remain protected. Never rewrite the lease,
restart its owner, bypass native mapping/cwd guards or delete generations manually.
