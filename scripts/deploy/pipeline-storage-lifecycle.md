# Persistent Pipeline storage

Build targets keep one reusable source/index, dependency installation and cache
in `target/<ABI>/reusable-v1/`, under the existing target lane lock. A commit SHA
must not create another permanent source/dependency/cache copy. Frozen source/tree
provenance is still checked for every job, and dependency fingerprints still decide
whether installation is needed. Authored edits and unknown publication custody
block reuse. An unfinished or uncertain publication keeps its original preparation
until the original job is reconciled; it never causes an unbounded second slot.
Pipeline must not create Git worktrees, including for controller updates. Device
controllers use their verified installed Desktop generation; legacy PackageCD
uses its configured installed entry. Build commands use a standalone Git checkout
at `<target-cache>/builds/<platform>-<arch>-node<ABI>/reusable-v1/source`.
Dependencies and compiler caches persist there across commits. Each attempt keeps
small immutable source/config provenance rather than a new dependency tree.

Keep final publication staging separate from reusable build inputs. Remove only
the exact owned staging payload after independently verified upload/publication;
retain durable receipts and unknown/failed upload payloads for reconciliation.
Historical per-revision sources remain under their existing recovery/retention ownership.

Retain historical compiler installations while configuration still references them.

The reusable layout does not automatically retire an earlier installation. Agle's
measured historical public-api lane installation has an explicit dependency-only
migration in `pipeline-failed-candidate-retention.py`. Use the existing
`--plan-manual-dependencies --worktree <exact-source> --expected-head <full-sha>`
entry point under the original machine-heavy lease, then review its plan before
`--recover-manual-dependencies`. The closed path/SHA cohort excludes reusable
sources. Create the exact durable local recovery ref
`refs/heads/codex/pipeline-lane-dependency-recovery-<full-sha>` at that already
merged commit before planning; preserve it permanently. The collector neither
creates nor replaces that ref.

Admission verifies the original independent Git administration, private source
owner, original object alternate, frozen HEAD, merged recovery, configured pins,
idle Pipeline lanes, shared-store custody, native references and original pnpm
project/entry provenance. Existing private plans, per-target deletion journals and
interrupted-operation recovery apply unchanged. Only verified `node_modules`
directories retire; source/status/diffs, Git objects and refs, build outputs,
publication records and caches remain. This manual migration supplies no failed
job authority or publication settlement and is not a general clone purge.

Host dependency projections identify their complete frozen input bytes rather than
the job's commit SHA. An unchanged projection can reuse its installation across
commits in the same locked slot. Every input is still compared with the current
frozen Git revision. Original v2 ownership receipts remain unchanged and are
accepted only when their exact input list matches; changed or unknown projections
remain protected. The pending-capacity guard accepts both the original host v4
revision path and its reusable slot, with the same capacity checks. Existing
dependency fingerprints transition once to the content-based projection identity.
Frozen adapters without `pipeline-source-reuse-policy.json` reuse their existing
legacy source paths. Their pool may not grow past two entries; an already larger
historical pool never gets another allocation. This preserves older provenance
contracts while new reviewed revisions use the fixed slot.
 Deployment commands now use `deployment-tools/<ABI>/source`, locked for the
whole command, instead of creating `release-tooling/<release>/source`. Archives,
signed installers and admission receipts remain release-specific in the artifact root.

A dependency fingerprint covers package manifests, lockfile, package manager, Node,
platform, architecture, filters and lifecycle-script mode. Matching installs skip pnpm.
Before a cold install the old receipt is removed; a successful install receives a new
receipt only after capacity verification. All updated writers share a private package
store lock. Unknown locks are preserved, including after interruption. A store lock
must be reconciled with its original owner and children, never cleared by age/PID alone.

Host pending-install evidence remains inside the isolated `host-source-v4` lane.
Its writable source must match the canonical lane resolved from the job's frozen
reuse policy: reviewed reusable sources use `reusable-v1/source`; older frozen
sources retain their original `sources/<sha>/source` path. Pending evidence is still
invalidated before writes and admitted only after the fresh free-space check passes.

Dependency installation checks fresh native filesystem free space before and after
writes, including pending-install admission. Every lane checkout and dependency hit
also checks the 10 GB (10,000,000,000 bytes) reserve. Leased builds never run recursive
root/store allocation scans. Job telemetry uses `pipelineStorageAdmission` and identifies
allocation accounting as `idle-retention`; it does not claim measured allocation quotas.
Exclusive lane/store custody, dependency fingerprints, signed artifact admission and
the running disk-pressure watch remain enforced.

On macOS, the existing idle retention policy still measures the complete persistent
root against 100 GiB and its package store against 20 GiB, alongside the 10 GB free-space
reserve. These are idle accounting/retention limits, not filesystem quotas or per-job
admission checks. Protected old data can prevent reclamation. Windows retains its
native artifact admission checks; persistent-root allocation accounting requires a
native Windows adapter.

Before claiming a build or resource release, the native listener checks both the
persistent and artifact volumes for at least 10 GB free (or a stronger configured
floor). Low capacity leaves the job queued and invokes existing idle retention.
A claimed worker repeats that admission before creating a source/output candidate.
During writes it checks native free space once per second and stops its owned
process groups if either volume falls below the same 10 GB reserve or accounting fails.
This is a circuit breaker, not a filesystem quota for arbitrary non-Pipeline writers.
An emergency build grant cannot bypass these worker safeguards. Retention remains
available below the admission floor. Keep these guards in every listener update.

The existing idle listener invokes retention under its canonical heavy lease, using
helpers shipped alongside that listener. No extra scheduler is installed. Once per day,
when no lane has an active or uncertain lock, supported `pnpm store prune` retires
unreferenced download data. Before/after allocation and actual net free bytes are saved
in `shared/retention.json`. It never deletes the compiler or durable Nx cache. See
[pnpm store](https://pnpm.io/cli/store); future branch switches can re-download retired
packages. Older writers must be drained before adopting this shared lock protocol.

For an observed capacity failure after that daily pass, the same helper accepts
`--recover-capacity` as a direct child of its canonical machine-heavy wrapper.
It requires the source-pinned package manager, idle lanes and the shared store
lock, then remeasures capacity. Only a current admission failure permits another
supported prune; healthy capacity is a no-op. This mode stops after the store
operation and does not retire snapshots or job candidates. The prior receipt
remains unchanged when no prune is needed. Idle allocation limits and the build
free-space reserve remain unchanged.

Runner snapshots in `release-tooling/runner-<sha>/source` register private lifecycle
receipts and per-process runtime pins. Clean listener shutdown records completion and
removes only its own pin. Each job has a separate pin released only after an
acknowledged successful completion. Failed, uncertain or interrupted jobs retain
protection even when their listener later shuts down cleanly. Crashes retain protection. Snapshot retirement keeps the two
newest registered sources and configured runtime roots. It preserves snapshots with
unknown ownership, unfinished runtime pins, dirty/untracked/unknown ignored content,
service selectors, native process/open-file references or lane Git-object dependencies.
Only clean merged sources with durable recovery are removed, at most four per pass,
under an exclusive lifecycle lock with fresh native and owner checks. Small ownership,
completion and helper records remain outside the removed source as an audit trail.

Historical unregistered snapshots and legacy checkouts are not adopted by filename,
size or age. Their existing owner-aware migration/purge remains separate. A failed
inventory or missing provenance defers retirement; it is never a deletion fallback.
Do not claim live enforcement from a PR or copied files: verify the installed listener
revision, a dependency-hit log and fresh retention evidence after safe adoption.

The existing failed-build collector has an explicit dependency-only mode for
original registered `pipeline-sources/<job>` checkouts. Invoke its owning idle
retention entry point with `--plan-legacy-dependencies` first, then
`--recover-legacy-dependencies` after reviewing the exact plan. Both modes require
the same one or two explicit `--job-id <original-job-UUID>` selections and
the canonical nonwaiting machine-heavy lease, idle lanes and shared store custody.
They use the existing authenticated failed-job authority, including its 48-hour
and active-source/release protections; there is no new authority or age-only adoption.
At most two positively identified failed jobs are inspected per invocation.

Original single-link pnpm metadata must name only the exact source workspace and
its package projects, predate the canonical failed completion, and match frozen
package identities and inputs. Registration, exact recovery branch, metadata/inodes and
complete native process/cwd/open-file inventory are rechecked before mutation.
Only those generated `node_modules` directories retire. Dirty tracked source,
other generated outputs, Git registration/history, account data and runtime state
are preserved; source status and diff hashes are verified afterward. A durable
intent prevents automatic adoption of interrupted cleanup. Receipts report actual
filesystem free bytes separately from allocated dependency sizes.
The private per-job plan binds apply to the same source, dirty-source hashes,
package inputs, metadata and dependency inodes observed during the reviewed dry
run; any changed or missing plan defers mutation.
The original failed revision may be unmerged: this mode preserves the complete
checkout, its exact recovery branch and every authored/output file. It does not
fetch or require merged ancestry for dependency disposal. Whole-worktree removal
retains its separate fetched-master ancestry requirement. Configured compiler
dependency roots are protected alongside runner and operator roots.
Workspace package manifests may retain pnpm-created hard links: these read-only
inputs must still match the frozen Git bytes and original package identity. Their
source paths remain outside all deletion targets and their hashes are preserved.


For an original-profile listener repair, reusing an already prepared immutable
successor does not require build headroom. Creating a fresh successor does:
listener-only admission must not grow another source pool below the configured
machine floor. The source allocator rechecks capacity before checkout.

Agle's historical release-tooling sources can share exact generated input bytes
without retiring their custody. The share-tooling-inputs.py helper accepts a JSON
roots list through --roots-file, an outside-Git private --ledger, and a bounded
--max-files (default one); it previews unless --apply is supplied. Use only
the recorded exact canonical release-tooling/<snapshot>/source paths. It
checks the seven explicit generated Google schema/type inputs against both
HEAD and the index, preserves dirty/ACL-bearing/linked inputs and native
process/open-file references, and uses native APFS copy-on-write cloning.
Content, paths, modes, owners, extended attributes and modification times stay
intact; source indexes, lifecycle receipts, release pins and Git objects remain
untouched. It verifies the clone before atomic replacement and records intent
and actual free-byte deltas. It neither adopts unknown lifecycle ownership nor
authorizes source deletion. Native inventory or cloning failures preserve the
file; there is no full-copy or hard-link fallback. Review the ledger and actual
filesystem free-space change before counting recovery.

On macOS the idle allocation child clears only its own Darwin background role before
executing `du`, retaining the inherited CPU nice priority. Each query remains
bounded to five minutes; incomplete accounting defers idle retention. The
100 GiB root and 20 GiB store remain idle policy limits, and leased job admission
continues to enforce the fresh 10 GB free-space reserve without recursive scans.


The macOS merged-worktree cleaner must outlive the task checkout that installs
it. Use its existing `--install-launch-agent` entry point from committed source.
The installer seals the collector, installer, machine-lease wrapper and CPU
helper in an owner-private bundle keyed by their content hashes. No dependency
installation or per-release source copy is needed. The existing LaunchAgent
uses that bundle through the canonical machine maintenance lease with no wait.
Reinstallation preserves the original cursor, schedule and disabled/unloaded
state. Default installation keeps previously authorized roots; explicit
`--allowed-root` arguments select the requested scope. Managed legacy source
locations are included in the default registered-worktree census. Active cleanup
defers installation. The legacy 2/30
scan limits advance to 8 removals/90 seconds. Original source files must match
their commit, and installed bundle hashes and native service selection are
read back before recording adoption. A changed/unknown selector or bundle is
protected; installation failures restore the original selection. A successful
installation is separate from a completed cleanup pass and measured free bytes.

Worktree Git metadata checks allow 15 seconds: native Agle installation
exceeded the old five-second rev-parse limit under load. The scan deadline,
failed-inventory protection and non-force removal checks remain enforced.

A failed registration, fetch or native-reference inventory is a temporary failure
(exit 75), never a successful empty pass. The existing LaunchAgent retries failed
passes with a five-minute throttle while retaining its successful schedule and
any explicit retry policy or pause. An occupied heavy lease also fails admission
and retries through that same service. Before spawning native guards, the
collector revokes only its own inherited Darwin background role using the native
PRIO_DARWIN_PROCESS API. Background process creation itself can stall before a
subprocess timeout starts. CPU nice priority is verified unchanged; the machine
lease, scan/removal bounds and every deletion guard remain enforced.
Verify a real installed pass; successful installation alone does not prove cleanup.

The Agle bootstrap installer is for a fresh profile only. It must reject any
existing config or listener before creating release copies, credentials or
configuration and before remote changes. Create config.json exclusively so a
concurrent install cannot overwrite it. Existing profiles use the supported
listener update path; preserve their explicit artifact root and retained pool.
Fresh profiles use the 10 GB admission baseline. The 300 GB recovery target
must never become the bootstrap build-admission default.

The existing worktree collector and its installer keep maintenance nice=15
(already lower-priority callers stay lower), rather than the build wrapper's
nice=19. Their canonical lease wrapper bounds the complete operation to twenty
minutes, including native process startup, and shuts down only its owned child
group before releasing the lease. Other build labels keep their original policy.
The collector reserves its full ten-minute removal timeout plus thirty seconds
before beginning any deletion; insufficient remaining time defers and retries.
This outer bound complements command timeouts, which start after process creation.

The required fresh-master network fetch has its own bounded 120-second window;
it is not a 15-second local metadata query. Agle's installed pass completed all
293 registrations but deferred every deletion when that network fetch hit the
old 15-second limit. A failed fetch still preserves every checkout, exits 75
and uses the same throttled retry. The twenty-minute outer limit and complete
native-removal time reservation continue to apply.

On macOS a Watchman directory handle can remain after its clients have gone.
The collector may release an exact cached watch only when it is the sole native
reference to an otherwise clean, unlocked, allowed, merged checkout. It verifies
the existing daemon's PID, same-user private Unix socket and peer credentials;
requires explicit support for the inspected commands; and requires empty
subscriptions/subscribers/items, triggers and asserted states. It rechecks native
references, registration, HEAD and source protections before releasing that one
watch, with outside-Git intent and completion receipts. Read-only mode only
reports the proposed release. Full native/registration/content checks still run
before ordinary non-force Git removal. Active, locked, dirty, unmerged, unknown
and unsupported roots remain protected. No daemon spawn/restart, broad unwatch
or CLI repair is performed. This also works when Homebrew's Watchman CLI cannot
load its fbthrift library. Git guard queries disable fsmonitor per invocation so
inspection cannot recreate a watch; repository configuration stays intact.

Watchman can retain dangling DIR descriptors even after watch-del succeeds.
A descriptor may be treated as stale only after fresh native inventory proves
that the same authenticated daemon is its sole owner, with no process argument,
regular/mapped file or other process reference, and the daemon confirms the
checkout and every overlapping ancestor/descendant are unwatched. This proof
is repeated immediately before non-force removal; any new watch or other native
reference protects the checkout. Keep the outside-Git proof receipts. Never
exempt Watchman globally or stop its active daemon to close these descriptors.

Agle also checks its original physical host's backing volume before admission and
throughout owned build writes. Guest free blocks do not establish physical host
capacity. The existing registered SSH account reads native statistics from the
original dev-base disk image; an owned streaming connection expires stale evidence
after five seconds and closes with the build. Low, unknown or changed host capacity
keeps work queued or stops its owned writers at the existing 10 GB reserve.
No additional service or schedule is installed.

The private `physical-host-capacity-known-hosts` file in the existing Pipeline state
directory must contain only the original host's verified Ed25519 public host key.
Verify it directly on that physical host and bind it to the original device/Tart
assignment before installation. Preserve existing SSH credentials and access grants.
Do not accept an unknown key, use unverified ssh-keyscan output, change the host, or
bypass strict checking to make this guard pass.


## Superseded global Nx cache

The original artifact-root `cache/durable-nx-v1/<platform>-<arch>` namespace
predates the persistent target/ABI v2 lanes. V2 retention cannot see that pool.
The existing idle listener now invokes `pipeline-legacy-nx-cache-retention.cjs`
under its original machine-heavy lease and a fresh idle-lane check. It inspects
at most 64 entries per pass, without changing current v2 or compiler caches.

For explicit recovery, use the same reviewed source's
`with-heavy-deploy-lease.js --disk-mode maintenance --label pipeline-legacy-nx-cache-retention --wait-ms 0 --`
followed by the native Node executable, `pipeline-automatic-retention.cjs` and
`--plan-legacy-nx-cache`, then `--recover-legacy-nx-cache`. Preserve the installed
private `AGLIT_PIPELINE_RUNNER_CONFIG`; never print/copy credentials or replace
serving listener sources to run maintenance. Busy/unknown lanes defer recovery.

Only private regular archive/receipt pairs with the closed original v1 receipt,
matching full SHA-256 and unchanged native file custody are eligible. Native
open-file/cwd inventory must finish without references or errors. Apply takes
the old protocol's exclusive `.owner.json` marker, explicitly typed as maintenance
rather than a Pipeline job. Another marker is always protected. Remove only the
two validated files and empty entry directory, preserving unknown contents.
Private per-entry intent and completion receipts plus each pass's actual free-byte
interval remain in `<stateDirectory>/legacy-nx-cache-retention`. An interrupted
intent is protection, not permission to recursively remove the remaining entry.
This migration does not establish the operator's capacity target or repeated
build/deployment acceptance; measure those separately on the original device.

## Immutable host admission catalog

The original flat `host-producer-admissions` catalog admitted only 256 source
records. Agle reached that count with two recipes across successive master
revisions; the next source observation failed before its CD change report.
Keep the original records and references. New immutable admissions live at
`records-v2/<first-two-digest-characters>/<admissionSha256>.json`; exact lookup
supports both layouts without enumerating the growing historical shard.

A protected `recipe-policy-v2.json` index retains one highest policy per recipe,
including its digest and the original flat catalog's filename fingerprint.
Bootstrap validates every legacy record and same-version conflict. Subsequent
observations preserve the highest policy revision, reject a changed recipe at the
same revision, and persist a policy increase before publishing a new admission.
The native admission lock, private ACL/file custody, original device/source/tree
bindings, configured revocations and immutable publication remain required.
Unknown catalog entries, changed legacy filenames, duplicate admission locations
or an incomplete unindexed migration defer; no admission history is deleted.
Use `inspectPolicyCatalog(config)` for bounded read-only original-device diagnosis.
A source observation and a merged migration do not prove listener update or release
adoption; verify the fresh change report and installed listener separately.

For the original Agle listener bootstrap after the legacy admission limit,
`pipeline-source-observer.cjs --source-metadata-only` performs the existing
native authenticated GitHub source and exact complete CD comparison observations.
It requires the current canonical cursor and advertises no new host admission,
model route or native qualification. Existing host gates therefore remain
unqualified until the updated listener observes its own supported catalog.
Normal resource release policies and disabled switches still govern scheduling.
Use this recovery once to restore the genuine change report, then update the
listeners through Pipeline and verify their ordinary full observer. Never insert
a fabricated source report or bypass a disabled deployment switch.

Closed failed host intermediates in `reusable-v1/source` retain the immutable
job-specific output plan and captured tree identities after the checkout advances.
Retirement verifies the current repository/lane owner, original private manifest,
early absent-path plan, canonical failed-job authority, idle leases, native process
and open-file inventories, unchanged output inode/content digests and release pins.
The mutable reusable checkout's current HEAD does not identify those historical
outputs. Commit-keyed and other source layouts retain their exact HEAD guard.
Failed verification still preserves the outputs and emits only a fixed public
cause category. New macOS failure captures use version 3 with the native volume
UUID and a device-neutral digest serialization; every traversal still requires
the current native device number on every entry. The volume UUID, root inode,
all file inodes, modes, owners, links and content hashes must match.

Legacy version 2 captures remain immutable. On Darwin only, the collector may
serialize the recorded device number while verifying the complete original
digest. This changes no inode, content, owner, mode or link check. The exact
original lane owner, early absent-path plan, current source/output same-volume
binding, stable native volume UUID during the operation, native closure,
canonical failed-job authority and release pins remain required. Other-platform
device changes, replaced roots, altered bytes and incomplete removal intents
stay protected. The retirement receipt records both original and current native
identities, current UUID and actual free-byte interval; original manifests are
never rewritten to manufacture custody.

The failed-output helper's explicit `{dryRun:true}` option performs the native
custody checks without creating an audit directory/intent or deleting outputs.
A passed native preview still requires fresh canonical failed-job retention
authority and full repeated guards during an actual operation.

## Controller assembly allocation

Controller assembly clones the admitted baseline with the adjacent
`clone-controller-app.py` through native Darwin `copyfile(CLONE_FORCE | ACL)`.
Agle's Node 26 `fs.cpSync(... COPYFILE_FICLONE)` returned success but made
full private copies. Native FORCE fails if sharing is unavailable; there is no
silent data-copy fallback. The helper bounds entries, bytes, depth and runtime,
refuses existing/overlapping output and cross-volume sources, preserves symlinks,
ACLs, attributes, modes, ownership and timestamps, and checks source custody.
APFS inherits a destination parent's group, so the helper explicitly retains
the source group before checking metadata. The original assembly owner handles
an unsealed partial output through its native failure-cleanup ledger.

Native qualification on Agle cloned a complete 1.87 GB signed baseline (3,217
files) and passed deep strict signature verification. Actual private-byte and
free-space measurements remain separate from logical size. A source merge does
not establish adoption by an installed listener or an independently retained
assembly operator; verify the exact helper used by the next real assembly.

For a bounded original-device recovery, use the existing heavy-lease wrapper
with `pipeline-automatic-retention.cjs --plan-failed-host --job-id <id>`
(one to four exact jobs). The same invocation with `--recover-failed-host`
performs retirement after a successful preview. Both resolve the original
authenticated host-intermediates candidate list and hold the existing store
lease with idle lane checks; apply repeats fresh canonical authorization before
each output. A preview creates no retirement intent or deletion authority.

The canonical host-retention cursor pages four historical failures before
filtering protected owners; an empty result can therefore be an interior page.
Exact manual selections search at most 32 canonical pages, retaining candidate
bindings and reauthorizing them at apply. Missing or changed selections defer;
never treat an empty filtered page as completed cleanup or invent authority.

The exact host-only recovery holds the global package-store lease and requires
all canonical host lanes idle. An independent warm public-API resource lane is
outside this operation's mutation scope and does not block it. Original per-output
process/open-file and release-pin checks still run before every removal. Global
store/cache retirement retains its all-lane idle policy.

## Buffered physical-host capacity samples

The original-host reader drains already queued authenticated pipe frames before
checking the latest sample's five-second deadline. A synchronous native probe
can otherwise leave an old frame ahead of a fresh one, causing a false
`stale-frame` stop and uncertain build output. Schema, nonce, original disk
identity, ordering, future-time and host-key checks remain required on every
frame. Any low-space frame still stops writes immediately; stale or missing
latest evidence still stops them with the original 25 GB floor. One-shot
admission continues to require a fresh frame.

Agle native qualification reproduced the old failure with a bounded 6.5-second
reader stall. With queued-frame draining, the same original-host stream stayed
healthy; pausing only its exact owned SSH transport still tripped stale evidence,
and a process-local high-floor probe still tripped low space. Every owned stream
closed. No host reassignment, credentials, trust policy or freshness budget changed.


### Native candidate copy qualification on Agle

The standard ZIP candidate writer also used Node's ineffective FICLONE path,
and the legacy signed-app candidate writer requested a full copy. On macOS,
archive sealing now invokes `clone-pipeline-archive.py` with native CLONE_FORCE;
app sealing reuses the qualified `clone-controller-app.py`. Both require a
private same-volume destination and refuse a full-copy fallback. Existing
candidate hashes, app digests, signing checks, receipt formats and retention
remain in force. Other native platforms retain their existing copy path.
The fresh bootstrap copy list includes both required Python helpers; existing
profiles still update through their original listener handoff.

Native qualification exercised both actual candidate writers: a 33,554,572-byte
standard ZIP retained its hash and shared clone ID with zero private bytes; a
1.87 GB complete app candidate passed readback and deep strict codesign. Complete
native accounting found only the 4 KiB receipt private, with no unknown files.
These are new-output checks, not authority to alter retained candidate custody.
The helpers must be present in the selected build source; a merge alone does
not establish writer adoption in a subsequent build.

### Mac dependency payload sharing

Sparse Git inputs do not limit node_modules or compiler outputs. An actual native
pnpm 12.6 install on Agle reused the existing cache with zero downloads while an
explicit copy import allocated 3,167,526,912 private bytes. Cache reuse and APFS
extent reuse are separate. Native pnpm's explicit clone mode qualified with a
distinct single-link writable inode, zero private payload and isolated writes.
Generic Node 24/26 fs.copyFile FICLONE fell back to private copies on the same
machine; that result does not describe native pnpm's importer.

The canonical non-mobile Darwin installer selects explicit clone through
pipeline-pnpm-import.cjs. Windows host copy and the existing mobile import policy
remain separate. The import protocol participates in the dependency fingerprint;
the host projection identity stays unchanged so this correction creates no new
source or dependency pool. A plain fingerprint change is insufficient: pnpm can
report an old copy graph up-to-date without reimporting it.

Before publishing a new dependency receipt, the same store-lock owner calls
shareNativeDependencies({source, modules, store, revision, jobId, run, authorize,
stopped}). Here modules is the absolute node_modules directory, not .modules.yaml;
run must be the owning job's joined asynchronous native-child runner. Keep the
original source/lane/heavy authorization held for the entire operation. External
native archive preparation must use the same import policy and call this API
before its own ready receipt; never relabel an untouched copy graph as shared.
This does not authorize changing a different owner's active graph/control script.

The native helper walks only that canonical root or host projection. It binds the
original live store lock, frozen source, unchanged pnpm v11 CAS metadata and native
volume UUID; rejects other native process/cwd/open/mapped references; and uses full
SHA512 to find and verify byte-identical held CAS donors. Native fclonefileat has
no data-copy fallback. Publication preserves bytes, mode, owner/group, mtime and
creation time, checks native zero-private allocation and uses an exclusive stage
plus atomic replacement. Matching CAS hardlinks become distinct writable inodes.
Symlinks, modified/no-CAS files and metadata-bearing single-link files stay intact;
shared writable files requiring unsupported metadata preservation defer admission.

A fixed .aglit-native-sharing directory inside the existing node_modules retains pending
custody across interruption/reboot; it never relies on boot-local device numbers.
A fresh original owner resumes the exact pending file, or preserves changed/unknown
evidence. There is no global per-source catalog to fill as revisions advance. Native commands, outputs, graph size/depth, fixed state entries and duration are
bounded; native children always close. Counts of private bytes before sharing are
allocation evidence, not a claim of net filesystem recovery. Qualify the installed
producer and real free bytes separately from this source integration.

### Routine retention admission across listener restarts

The build listener previously kept its hourly success timestamp only in memory.
A failed pass could retry after thirty seconds measured from its start, making
a long failed pass immediately eligible again; every listener restart also reset
that history. Agle observed repeated postboot retention slots while a native
build waited. That build later acquired the ordinary lease normally; the observed
delay is not proof of indefinite queue starvation or of every pass failing.

Routine no-argument retention now reserves one shared hourly attempt in the fixed
private routine-retention-cadence.json in the existing Pipeline state directory.
The child writes it only after original canonical machine-heavy admission and
before collector work. Successful, failed and interrupted acquired attempts keep
that same cooldown. The parent checks it before competing for a lease; busy lease
acquisition records no attempt, and its short retry delay starts after completion.
The marker retains the latest source, parent/child PIDs, start, next eligible time
and outcome across restarts. It is scheduling evidence, never a lock, cleanup
authority or grounds for clearing a PID or protected artifact.

Private held-file reads are bounded, updates are atomic/durable, and malformed,
redirected, nonprivate or changed evidence defers routine work without overwriting
it. Existing explicit capacity-recovery and selected manual modes keep their
original machine/store/source/native authorization and do not consume this routine
cadence. No capacity floor, retirement guard, live owner or queue is bypassed.
There is no new scheduler or per-job state pool. Source integration still needs
normal listener adoption and actual next-pass verification.

### Native package-sharing custody correction (v2)

The v2 admission fingerprint requires a fresh audit instead of trusting a v1
dependency receipt. Unsupported target flags may be preserved only for a
single-link inode: a flagged hardlink defers the whole admission without changing
its inode, bytes, flags, attributes or ownership. Metadata-bearing hardlinks
remain protected too.

A pending v2 operation has reserved, cloned and prepared phases. The cloned
checkpoint durably binds the actual stage inode, full native stamp and creation
time after controlled metadata restoration, before the bounded full read. The
prepared checkpoint follows full hash/private-allocation qualification. Recovery
reuses only that exact stage after checking its stamp, flags, ACL/xattr absence,
ownership, timestamps, full bytes and native allocation. It never deletes or
reclones an existing stage by filename/UID/hash alone. A reserved intent with an
existing unrecorded stage, a legacy v1 intent, or changed/unsupported metadata
remains intact and defers admission.

The named stage must still be that recorded inode immediately before publication.
Recovery after an already completed rename accepts only the recorded new inode,
with the original metadata/content and no leftover stage. Pending custody is
resolved under the existing store/source authorization before pnpm can rewrite a
graph or its metadata; a pending operation also blocks dependency cache hits.
Normal capacity checks remain before and after recovery. External native-archive
preparers must follow the same ordering and bind the current PROTOCOL before their
own ready receipt. No flags or foreign attributes are stripped.

Source checks are separate from native verification. During the original Agle
recovery hold, do not run new cloning, package installs or native fault probes;
qualify flagged-hardlink and changed-stage preservation after that hold clears
before activating this correction.


The October 20 operator request sets full-CD admission and continuous guest/host
reserves to 10 decimal GB. Heavy-work allocation keeps its additional native
writer allowance and mobile output keeps its additional 1 GB allowance. An
explicit stronger configured minimum remains authoritative until its existing
owner updates it. Recovery targets, retained output quotas, original-host identity
and cleanup ownership guards remain independent requirements.


Fresh listener preparation selects a materialized donor before allocating the successor.
The installed module source remains the normal donor; a sparse operator instead binds
the original build and command LaunchAgent sources to the same canonical configuration,
source owner, HEAD and native occurrences. Different, missing or unavailable selectors
defer preparation. Held source/selector/configuration controls are rechecked around
the existing six-second fixed seven-input native sharing child. Donor bytes and running
source paths remain unchanged; no historical source catalog is searched or adopted.

Fresh sharing receipts report shared, skipped, failed and uninspected counts. A successful
child that shared no inputs is recorded as skipped/deferred, and partial sharing remains
partial; process exit zero no longer implies all seven inputs shared. Existing historical
receipts remain evidence of their original attempt and are never replayed or rewritten.

Tooling-only successors whose requested Git revision includes `pipeline-tooling-source-profile.json` use its versioned positive package closure at original checkout creation. This is limited to `prepareListenerSource`; package target lanes retain their existing profiles, dependency stores and delta inputs. The new source materializes no root-workspace generated Google inputs and records `not-required` with zero required sharing files. Older source revisions still require the existing materialized donor and seven-file accounting. Source inspection and a tiny Git sparse fixture qualify the current runner/engine closure; they do not represent a new native build or production adoption.
