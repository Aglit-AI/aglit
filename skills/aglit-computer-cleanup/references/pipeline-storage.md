# Pipeline output custody and retention


Pipeline and local release output belongs under ~/.aglit-ai/pipelines.
Reuse fixed target build/output folders. Automatic Pipeline, pnpm-prune,
mobile-output and guest deploy-cache cleanup jobs have been removed at Allen's
request; do not restore them or make their retired metadata checks a release
prerequisite. For an explicitly authorized purge, stop the relevant writers,
preserve authored source, device data and the running app, remove the exact
generated paths with ordinary filesystem commands, and verify actual free bytes.
Older retention case notes are historical evidence, not instructions to recreate
the removed jobs.

Keep the current reusable source/build trees, compiler/CAS/Nx caches and every
referenced delta base. Trace actual build, archive and controller input selectors
before classifying old output as disposable; runtime inactivity alone is not
sufficient. Permit a replacement candidate alongside its selected base, and retire
only a superseded owned output after verified replacement and native closure.
Do not force a base purge to satisfy an output quota or claim nominal cloned sizes
as recovered space. Preserve paths and input identity needed by pending builds.

Desktop and Host package builds must retain the old selected receipt until the
replacement is verified and atomically published. Deleting the selector before
building strands its original output when replacement fails. Use the bounded
private package-build operation capsule, archive exact previous/built bytes,
reserve all UUID workspace/controller/customer paths before allocation, and hold
artifact identities through source and selector revalidation. Preserve interrupted
capsules; terminal outcome records do not prove native descendant closure or
authorize output retirement. Verify the next actual producer independently.

Pipeline builds use one real artifact root, resolved by
`scripts/deploy/pipeline-build-workspace.cjs`: `artifactDirectory`, the legacy explicit
`buildDirectory`, or `<stateDirectory>/artifacts`. It contains `jobs/<job>/outputs`,
`candidates`, `admitted-releases`, `cache` and `logs`. Keep credentials, device/runtime
state and deployment current/rollback selections outside that disposable root.
Update the actual builder configuration and every output producer; a symlink does not
establish adoption and another restoration script can replace it with a real directory.
Never relocate a live source checkout or installed runtime to achieve this layout.

The build runner calls `pipeline-artifact-retention.cjs` at startup, before build
admission and in its finalizer after success, failure or cancellation. Keep the newest
admitted build set and any actively leased build/deploy payloads; remove older private
output, candidate and admission directories. Failed attempts do not replace the last
admitted build. Keep their small manifests and bounded diagnostic logs, not their full
installer payloads. Unknown manifests/owners remain protected and reported. Process
owner/child markers and the collector lock support interrupted-run recovery; do not
clear an unknown or live lock manually. Source and Git history are separate from
reproducible payload and are never deleted by this collector.

The October 26 native package pass found a false deferral when an operation's
original `sourceAdmission` metadata and a branding-only publisher revision were
not recognized. Validate that metadata against its unchanged original record and
bound admission file; review exact publisher/helper digests for input-scope
compatibility. Keep current selectors, registered readers and native use checks.
The repaired original-host pass reclaimed measured space; an empty pass had not.

Existing artifact roots need an explicit provenance ledger and migration/cleanup pass.
The collector deliberately does not adopt legacy unknown directories or remove arbitrary
home caches. Verify the installed runner revision, artifact configuration and fresh
`retention.json` before claiming prevention is active. For an authorized update, ship
workspace, collector and bounded-log helpers with the runner. Use the existing cleanup
workflow, not another cron/task. Retain before/after free bytes separately from APFS
reported allocation; growth during compression or a purge can indicate concurrent writers.

Storage fixes must cover the existing pool and the installed writers together.
A new target/ABI, source SHA, dependency protocol or artifact root must not create
an unbounded replacement pool while leaving the previous pool outside retention.
Unknown publication custody blocks a bounded source slot; it is not permission
to allocate another permanent source/cache per commit. Retain a migration ledger
for legacy roots and stores, including explicit protection and actual free-byte
readback. Agle's reusable source transition left an independent historical public-api
lane install outside registered-worktree cleanup. Use the exact closed migration
cohort in `pipeline-failed-candidate-retention.py` through its existing manual
dependency plan/recover entry point, with the durable merged recovery ref and
original native owner/alternate, idle lane/store and pnpm entry checks. Retain all
source, caches and publication records; no general clone adoption is implied.
That historical public-api install was still the configured model proxy compiler.
Preserve its pin until the original provisioner's fixed small compiler slot passes
byte readback and the unchanged semantic compiler, then switch only that existing
builder configuration field under original leases. Provisioning and service release
are distinct; no model proxy restart or traffic change is needed for this migration.


A merged patch, a successful empty cleanup pass, an empty candidate
page or a low-space admission guard alone is not completed disk recovery.
Verify every installed listener/helper revision, a real retention invocation and
the requested free-space target. Failed or occupied retention attempts must not
consume the successful cleanup cadence. Temporary shared-inventory failures must exit
nonzero so the existing service retries with a bounded throttle. On macOS keep
CPU nice priority while revoking only the collector's inherited Darwin background
role before process creation. A subprocess timeout cannot bound a stall that
happens before process creation returns. Read-only Git inspections must disable implicit
partial-clone downloads (`GIT_NO_LAZY_FETCH=1`) and interactive authentication.
Run each native command in its own process group; timeout and cancellation must
stop its fetch/index-pack descendants too, then restore prior signal handlers.
An unavailable local object is unknown evidence, never a reason to fetch during
an inspection or waive preservation. Verify the real installed next pass. The canonical worktree maintenance wrapper
keeps the original nice=15 policy and bounds the entire owned operation to twenty
minutes. Reserve the complete native removal timeout plus shutdown margin before
starting deletion; insufficient time means defer and retry, never partial disposal.

Persistent Pipeline lanes use the lifecycle described in
[Pipeline storage lifecycle](../../../scripts/deploy/pipeline-storage-lifecycle.md).
Deploy tooling must use the reusable deployment lane rather than creating per-release
source/dependency copies. Serialize shared package-store writers with the owned store
lock; retire unused download data only through supported pnpm pruning in the existing
idle heavy-lease path. Resolve the original producer's actual cache namespace first.
On Mike, pnpm11 reported a successful prune of its macOS default while 727 MB
remained under `~/.cache/pnpm/v11`; the supported prune needed the original
`XDG_CACHE_HOME` context. Confirm the exact namespace and measured free-byte
change; preserve installed dependencies, provider runtimes and unknown stores.
Keep runtime snapshot use/completion evidence and Git-alternate pins. Historical
snapshots without lifecycle evidence require separate owner-aware migration, never automatic adoption based on their names. Admission byte limits do not
prove a filesystem quota or actual reclaimed free bytes. Verify the installed runner
and fresh lifecycle receipts before reporting enforcement as active.

When Pipeline moves a cache namespace, include the abandoned predecessor in
retention. Agle retained 144 validated global Nx v1 entries (1.67 GB) after v2
lanes took over. Use the bounded legacy Nx collector through the original idle
heavy-lease entry point described in [Pipeline storage lifecycle](../../../scripts/deploy/pipeline-storage-lifecycle.md). Preserve
current v2 caches, signed artifacts and unknown/owned entries; namespace age
alone never grants deletion. Native eligibility and merged code are separate
from actual cleanup and installed next-pass adoption.

QA commands must keep small receipts separate from large disposable payloads.
Reuse the owning target/ABI tool cache and an explicitly owned, bounded artifact
staging folder; do not install a new dependency/store tree under each release-qa
experiment. After the original command and native children close, retire only
its unselected temporary copies through that owner's existing custody path and
retain the small result/hash records. A failed check does not justify permanent
installer, candidate and expanded-app copies outside Pipeline retention. Existing
QA payloads stay with their original recovery owner until pins and closure are
verified; do not blindly adopt or delete them.

Generated-cache recovery must inventory each fixed allowlisted target independently.
Agle retained 2.9 GB in Gradle 8.14.3 while the absent build-cache-1 made the
entire original preview fail. Record absence in the reviewed plan, revalidate it
at apply, and preserve all existing native owner, file, store and cache-tag
guards. Never create a missing cache just to satisfy cleanup admission.

When all old package components defer with zero matched references, inspect the
bounded unknown reader families. Agle was held by the selected GitHub publisher
revision after Windows publication changes; its Mac existing-input first-byte
registration and helper were unchanged. Review those exact bytes and extend only
that consumer compatibility set, then verify a real native collection and free
bytes. Never treat an unrelated code revision as an active artifact reference.

After an Agle guest reboot, closed publication-copy cleanup rejected unchanged
inodes because st_dev changed from 16777230 to 16777229. The original volume
UUID, physical binding and every other directory identity field still matched.
Use that already-verified stable volume UUID while comparing saved identities;
require all current payload paths to remain on that same current native device,
and retain exact inode/birth/owner/metadata, byte hashes and native closure checks.

A successful release can be followed by an unrelated Wrangler transport failure.
Do not purge its pending publication or replay it from `fetch failed` alone. The
exact native reconciliation may record `unchanged` only after original publisher
closure and two complete fresh observations matching all four original Worker
identities. Keep the native output and reconciliation receipt, then use the normal
new-publication path. This outcome is distinct from provider rejection and success.

On Agle's replacement VM, the admitted iOS compiled-resource cache was absent.
The device build then failed in actool because no Simulator runtime was available.
Preserve `~/.aglit-ai/release-artifacts/ios-compiled-resources/current` during
original-host VM recovery and storage maintenance. The existing
`scripts/deploy/ios-compiled-resources.cjs` reader supports reuse of unchanged
image and launch resources. Restore them only from a retained original IPA bound
to its selected build receipt and full SHA-256, verified distribution signature
and team, and identical complete source-asset Git/disk hashes. Keep the actual
original producer SHA and archive hash; do not relabel a build or alter its IPA.
Verify reader admission and the normal builder's archived-resource hashes.
This route does not require installing or booting a mobile Simulator.

An isolated pnpm graph can be complete while Metro's old flat lookup fails on a
transitive dependency such as React Native's `nullthrows`. Exercise the actual
Metro dependency graph before deleting or reinstalling dependencies. Preserve
mobile React and its subpath routing when enabling dependency-local lookup.
A real dependency-admission capacity exit 75 must also survive the mobile CLI
boundary with its original terminal frame. The outer native runner still verifies
that frame and command closure before treating the result as a resumable wait.


Native pnpm refusal diagnostics report only the fixed `aglit-native-pnpm-refusal-v1` phase/code enums. The original exit, caller/source/lease/native-use predicates and uncertain-owner preservation remain authoritative; a diagnostic is not successful installation, cleanup or permission to retry. Inspect the next genuine registered producer occurrence after source adoption; never substitute an observer invocation or print raw exceptions, arguments, environment or configuration.
