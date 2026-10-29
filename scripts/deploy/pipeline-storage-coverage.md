# Pipeline storage ownership and rollout

Storage prevention, collection, cold copying and native retirement are separate
operations. A quota refusal, source merge or successful copy does not establish
reclaimed bytes or installed adoption. Preserve current and rollback selections,
the newest two usable outputs, queued/review/publication inputs, active work and
unknown custody. Audit receipts and source history are not disposable payloads.

## Existing writers and lifecycle boundaries

| Target / pool | Writer and original owner | Existing collection / required change |
| --- | --- | --- |
| Legacy Pipeline jobs and resource output | `pipeline-runner.cjs`, `pipeline-build-workspace.cjs` | Startup, admission and finalizer invoke `pipeline-artifact-retention.cjs`; idle ownership invokes `pipeline-automatic-retention.cjs`. Unfinished manifests remain protected even if their PID disappeared. Keep two admitted/native outputs per platform and two settled resource outputs per kind. |
| PackageCD and generalized device execution | `package-cd.cjs`, `device-pipeline-service.cjs`, `pipeline-build-source.cjs` | One reusable target/ABI source prevents per-commit source trees. Capacity supervision is not collection. PackageCD now invokes a separate closed-output maintenance phase before allocating dispatch, under its actual runner lock and every configured package lane. Unresolved ownership refuses the phase. Its fixed scheduling record retries deferred/stopped/busy collectors after one minute and reserves the hourly cadence for completed admitted collection/inventory. It retries existing sealed Mac native collections and successful instrumented iOS scratch below build admission. Each collector still requires its complete current/queued graph, including legacy coexistence. Generalized device execution needs equivalent original-owner integration. No replacement scheduler or controller. |
| Desktop / Host Mac and Mac App Store output | `package-build-receipt.cjs`, `package-output-allocation.cjs` | Original completion seals components and invokes `package-output-retention.cjs`. Retain two usable packages; full reader/native/pin projection still governs every older component. Frozen/unknown readers and missing creation-time witnesses remain protected. |
| Desktop / Host Windows output | Native Windows build and publication owners | Existing Windows publication staging retirement has original Limited-user ACL/handle/task custody. It does not retire all Windows build output; the Mac collector does not apply. Native build-output witnesses and complete current/queued reader projection are required before extending collection. |
| iOS IPA / xcarchive / dSYM | `packages/mobile-app/scripts/package-commands.cjs`, `ios-copied-archive-custody.py` | Existing v2 internal-IPA and failed-log policies remain narrow. Archive creation-time seals are available; signed archives/symbols still need verified cold-container transfer, original Store/pin projection and native retirement. Legacy reserved/upload markers do not become v2 operation history. |
| iOS altool scratch | `ios-upload-scratch.cjs` | Retry instrumented, semantically successful deferred capsules during the original normal release build and the separate normal PackageCD idle phase. A fixed strict cursor provides up to eight fair visits within 45 seconds. The existing lock, device identity, native closure, full held hashes and durable intent still apply. Failed, legacy, active and unknown scratch remains protected. |
| Android AAB / Gradle | Mobile package producer and native Gradle owner | Darwin creation-time custody now binds the original native producer, source/receipt, complete AAB row and actual company/version/build manifest through a held descriptor; admission counts all original Android capsule bytes. Collection remains protected. A durable retirement policy still needs original upload/track/signing proof, current/rollback/queued/Play review state and fresh original native closure. Do not repurpose an incident-specific Gradle cleanup as general authority. |
| Astra / Faith / Verso / Disco / Macho | Five Persona release entrypoints in the separate Persona repo | Shared instrumented upload scratch, explicit archive/persistent compiler ownership and revalidated same-source signed-output reuse are integrated in source. The monorepo collector does not own their final IPA/archive/dSYM/AAB outputs. Fresh producer-native final-output custody, Store/readers and genuine original runner/archive bindings remain required. |
| Buddy | Avatar repo `pipeline-mac.cjs` | Exact-source signed-package reuse retains immutable original app/PKG receipts and resets new-run native/store acceptance. Final-output retirement and verified live registration remain open; its outputs cannot be relabeled as mobile-app. |
| Host dependency projections | `pipeline-host-dependencies.cjs` | Content-keyed projects currently accumulate inside a reusable source when inputs change. Original projection ownership, current alias, pending install and native/queued readers need a bounded lifecycle. A reusable outer source alone does not bound this nested pool. |
| Package pnpm CAS / metadata | `package-build-dependencies.cjs`, `native-pnpm-store.cjs/.py` | Admitted normal Darwin Desktop, Mobile, Public API, Web and model installs now serialize their existing native Library store and metadata cache. The original PackageCD idle phase invokes the pinned official prune on that same namespace under the global maintenance owner, original runner/all configured package lanes and legacy shared-store lock. Current and configured writer sources must have adopted this protocol; unknown/busy/native writers defer. No store migration, module graph change or raw cache deletion. Source only until the original normal writer/cancel/idle path is qualified. Host's explicit tool stores/projections and uninstrumented manual producers remain separate. |
| Web / Public API | Reusable package source plus their existing publication owner | Legacy resource retention covers its authored artifact root. PackageCD/generalized roots require their own closed/idle integration and original publication/readers evidence. Source and installed Worker outcome remain distinct. |
| Model proxy | `model-proxy-service/scripts/deploy-package.mjs` | Preserve its existing serving/current/rollback/drain and prior-runtime retirement. Builder source/CAS growth is separate; do not restart or delete serving packages to recover compiler disk. |
| Compiler / Nx / ccache | Original target/toolchain owner | Durable Nx already has bounded LRU/reader policy; ccache is capped. iOS compiler slots have their own lock. Keep warm current caches; closed regenerable cache recovery needs exact native producer and input custody. Old namespaces require explicit original-owner migration. |
| Controller / QA / proof | Installed controller and original task producer | Keep the installed authority. New temporary payloads need creation/closure/selection receipts and bounded staging; historical copies do not become disposable by name, age or absent PID. Small proof records stay separate from payloads. |

## Original-host cold transport checkpoint

`pipeline-cold-archive.schema.json` defines the closed source/package/operation,
payload digest/length, producer-proof and complete-tree-manifest digests and exact
restore path. These identifiers bind evidence; they grant no deletion authority.

`pipeline-original-host-archive.cjs` and its fixed Python receiver reuse only the
existing `pipeline-original-host-capacity.cjs` binding and private host-key pin.
The guest gateway is transport; authentication remains under the original host
DNS identity. There is no arbitrary remote path, shell, credential, new host
binding or writable VM share. This first transport supports the existing Darwin
Tart backing-disk route; it is not a Windows or Mac Store VZ adapter.

The host owns a fixed private `~/.aglit-ai/pipeline-cold-artifacts` namespace,
with content-addressed objects and immutable operation/verification records. A
host-global OS lock serializes the pool. Inventory is bounded to 4,096 entries,
256 GiB total and 64 GiB per incoming payload; the original backing volume must
match the archive volume. New copy admission retains ten decimal GB plus the
incoming bytes and bounded control allowance, with reserve checks while writing.
A full SHA-256/length readback precedes the verified receipt. Exact intent and
immutable per-attempt copying/interrupted/read-back records survive interruption.
Retry rehashes every staged prefix byte; the sender proves it against the held
original before sending only the suffix. No partial is truncated or replaced.
Interrupted exclusive publication reconciles only a full-digest-proven second
name of the same inode; an unknown alias or partial stays protected. No earlier
interrupted attempt is reported as completed.

Verification and restoration use that same original authenticated host and exact
manifest. Restoration publishes an exclusive local payload path and verifies the
published inode against the held staging file. It restores the container bytes;
the original producer's native restore procedure must then restore and verify the
tree, ACLs, xattrs, flags, ownership, timestamps, app identity and symbol UUIDs.
Container filesystem attributes are recorded separately from serialized original
tree attributes; macOS-added provenance on an outer container is not evidence
that the serialized payload changed. The outer container witness retains full
raw xattrs and ACL text, flags, native volume/birth, inode and timestamps; unknown
or changed attributes fail closed. There is no original-member metadata parser
or extraction authority in this copy layer. The producer must verify a lossless
serialized member manifest before any native retirement is considered.

The transport never deletes a producer output, claims a source lease, modifies a
Store state or reports native descendant closure. A producer may retire only
after fresh complete reader/pin/Store checks, original native witnesses, verified
cold custody and a durable exact native claim. Legacy migration uses a separate
original-owner plan and retains original records; it never fabricates v2 terminal
states. Controlled cancellation must distinguish preclaim copy phases from an
uncertain native claim and close only the original owned preclaim leases.
This copy adapter acquires no producer/source/store lease and never creates a
native claim; the OS archive lock closes with its actual receiver process. Its
deadline and retry path do not close or fabricate another producer's ownership.
No production producer currently invokes this checkpoint. Source review, actual
original-host copy/verify/restore qualification, source closure and normal-owner
integration remain open; this is not an installed retention policy.

## Capacity correction provenance

PR #2655 (`dd2293d79de546ab478f090bb4244f741d512016`) changed generic heavy
admission to zero for allocating and maintenance modes. PR #2657
(`26368d32af6af1c590a368643e6ea6b488d4b219`) changed Pipeline build/running
reserves to zero and stopped honoring configured minima. Inventory and identity
checks survived, but valid low/zero counters no longer stopped allocating work.
These were deliberate source changes in those PR descriptions; their metadata
does not establish direct authorization in this task.

The correction restores normal allocating admission to ten GB plus the existing
two GB prospective allowance, and Pipeline build/running reserves to at least ten
GB, honoring a stronger configured minimum on guest and original physical host.
Nonallocating maintenance remains available below the build floor. Existing
invocation-scoped explicit override policy and native custody are independent.
Already allocated compiler data and clone-backed bytes are not charged again as
new private allocation merely from their logical size.

## Adoption evidence

For every actual registered owner, retain the selected source/helper closure,
original host and artifact/store roots, current/queued reader snapshot and native
command outcome. Verify the normal next maintenance/build/cache-hit path and
measure actual free bytes before/after collection. Do not start another release
to manufacture evidence, infer installation from a merge, certify Windows from
Mac evidence, or call nominal APFS allocation recovered space. Missing transport,
native producer or closed-reader support remains an explicit unfinished boundary.

## Native default pnpm namespace qualification

The normal Darwin writer uses the unchanged pnpm 12.6.0 executable and fixed
original `~/Library/pnpm/store/v11` plus `~/Library/Caches/pnpm` context. Both
namespace leases cover version/store/config discovery and the complete existing
install command. Missing workspace manifests require original skip-worktree
membership plus held original sparse/index controls and exact source-tree member
bindings; untracked or merely missing inputs remain refused. Mobile retains its original native input/graph protocol. Only
the exact existing frozen, scriptless producer arguments are admitted. Manual
and non-Darwin package preparation retain their original route. Configuration
values are never written to receipts; only a recursive full-value digest is kept.

Prune runs inside existing below-floor maintenance, after original runner and
all configured native lanes are held and the command journal is inactive. It
also takes the legacy shared-store reservation and checks its idle lanes. A
complete native store/cache reference census precedes and follows the command;
a bounded all-user process monitor stops only the owned prune if another package
manager appears. Unknown or unadopted writer sources block collection. This
monitor does not grant control over unrelated processes or prove that an
external unmanaged writer participated in the lease protocol.

The native guardian records original process occurrences before launch and
positive owned-group closure after the actual unreaped child joins. A lost
parent/cancellation never becomes success. Unconfirmed closure preserves both
namespace leases and the outer legacy reservation. Successful command diagnostics become eligible only after the original caller
acknowledges their positive native closure. The next original writer retains the
newest 64, plus the current prune receipt's target; it can compact up to eight
older exact private envelopes after a full held member/native/hash check and
all-user no-holder census. Exclusive same-volume diagnostic claims never include
module/store/build payloads. Failed, unacknowledged, changed, externally held or
unknown records remain protected; an interrupted diagnostic claim is not adopted
as completed. Busy preclaim refusal closes only its newly owned namespace leases
and produces no new per-attempt diagnostic tree. A 4,096-entry unknown/failure
inventory bound stays fail-closed rather than retiring those records by age.

Routine successful pruning keeps the existing daily cadence. Fresh free capacity
below canonical allocating admission (ten GB reserve plus two GB allowance) can
retry pressure recovery without waiting a day. Running reserve stays ten GB;
maintenance remains nonallocating. The published receipt is a single private
latest-retention pointer, so obsolete successful prune attempts can compact too.

Original-runner qualification must establish native pnpm/image/ownership and
all-user census availability, normal install and cancellation, unchanged module
metadata/store/config, an actual idle prune, and measured filesystem free bytes.
If the official CLI replaces the cache directory rather than preserving its
original native identity, this version deliberately defers; no replacement or
partial is retrospectively admitted. A merge alone proves none of these native
checks. This change does not retire signed outputs, Host projections, Windows
store roots, companion outputs or legacy unknown dependency graphs.
