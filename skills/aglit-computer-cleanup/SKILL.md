---
name: aglit-computer-cleanup
description: Perform guarded daily desktop maintenance, reclaim verified obsolete worktrees and generations, close unused owned resources, and check routine OS updates.
---

# Computer cleanup

Use the existing device-bound maintenance task and original run. Pipeline workflows
continue their original Pipeline Device Cleanup task and chat; they do not create or
resume a deleted daily task. For daily maintenance, retain the existing daily system
task. Do not create an OS cron or another task. The task scheduler owns cadence, missed wakes and durable admission.
Keep each operation on the owning device, in the background, with native approvals.

A running canonical cleanup may be absent from the private Pipeline receipt journal.
Iris retained its original October 18 run while only three older failed runs had
receipts; treating that task as merely busy stranded cleanup. Resolve a single
open run through the authenticated original task's list/get APIs, require its
existing canonical chat and fresh running durable state, no wait/blocker or live
provider, and recheck the unchanged active task immediately before continuation.
Persist a private continuation intent before dispatch. Preserve ambiguous owners,
pauses and interrupted intents; never create a substitute task or grant access.

A failed Pipeline response can follow an accepted continuation. Inspect the exact
original tool audit before retrying; Iris recorded the matching task, durable run,
canonical chat and `followUpQueued:true` while its local journal still said
`continuing`. Keep the task continuation output schema aligned with its backend
receipt, including the durable run and execution binding. A queued follow-up or
healthy model signer is not proof that cleanup tools ran or disk space returned.

Tooling-use settlement must distinguish preserved audit-only parents from
materialized source checkouts, just like tooling retirement. Agle retained 153
catalog records but only 109 sources; applying the 128-source cap to all records
blocked every settlement before owner inspection. Keep the separate 4096-record
and 128-materialized-source bounds, preserve audit bytes and unknown entries,
and retain all canonical failed-owner, native, current/rollback and pin checks.
Recheck the actual installed helper and an authorized next settlement; a merged
count correction alone does not prove a pin was settled or space recovered.

Closed failed BUILD tooling uses include native, managed-shell and managed-runtime
as well as host-controller. The authenticated action and exact original failed
manifest establish custody; an implementation mode is not evidence of a live
use. Agle had twelve finished, child-free failed receipts and nine fresh canonical
authorizations, but a host-only mode check stranded all of them. Keep the
existing failed-owner freshness, PID, manifest/source/outputs, native references,
resource-publication, current/previous and configured-source guards. Preserve
unknown modes and missing receipts. Qualify original pin-byte archival through
the existing plan/apply path; clearing a use is not source retirement or recovered
space. Retire only through the separate original source/Git/native collector.


For repeated native-provider failures, inspect the exact cleanup chat's bounded
`provider-routing-debug.jsonl` and `codex-cli.log` before retrying. Iris's cleanup
failed on a persisted Windows file ID outside JavaScript's safe integer range.
Native submission boundaries must preserve IDs as decimal strings from bigint
stats. Keep old ambiguous receipts and pending messages; never round an ID,
delete a receipt or waive the integrity check to make cleanup proceed.

Measure free filesystem bytes, CPU, swap and the relevant failing operation before and
after. Inspect fresh canonical task/run/provider state and user/pending interaction.
Exclude only this maintenance run from the idle decision. Unknown or stale state is
busy. Keep a bounded item ledger; recheck its exact owner immediately before mutation.

- Worktrees: require a completed canonical owner, merged commit, clean Git state and
  no staged/untracked/protected ignored content or live process/deploy references.
  An installed scheduled service retains its source between runs. Before retiring
  a candidate, inspect its owning LaunchAgent or Scheduled Task's actual executable,
  working directory and canonical configuration references, even when no process is
  running. Preserve Package CD's installed entry, configured package checkouts and
  selected controller generations; respect their Git worktree locks. A merged, clean
  checkout is not disposable while a registered service still depends on it.
  If the authenticated user explicitly authorizes disposal of committed old checkouts,
  an unmerged commit may be preserved through verified durable local and remote recovery
  refs matching the exact HEAD. Require the same completed/inactive owner and clean,
  protected-content, live-process and release-pin checks; preserve all recovery refs.
  An unmerged branch alone is not a deletion blocker under that specific authority.
  Never merge unrelated source changes merely to make the checkout disposable.
  Remove one exact checkout with non-force Git. Prune only unused merged local branches
  with verified recovery refs; preserve remote branches and every active/paused owner.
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
- Tabs and PTYs: use native browser/terminal close with the exact owning task target.
  A quiet shell or old tab is not ownership proof. Preserve user and unknown tabs,
  profiles, credentials, unsaved work, active commands and pending input. Stop exact
  owned idle captures/dev tools through their supported lifecycle; never broad pkill.
- Dialogs: inspect the scoped desktop window. Dismiss only obsolete task-owned
  informational dialogs through an observed safe dismissal control. Preserve security,
  credential, permission, unsaved-work, reboot and pending approval dialogs. Do not
  foreground an app to perform cleanup or blindly approve a system dialog.
- Updates: check OS availability through the supported managed update path. Install
  only explicitly authorized routine/security updates with a fresh complete idle check,
  sufficient free space and native approvals. Recheck idle immediately before install.
  Defer major OS upgrades, restart-required updates while work is active and unsafe
  forced reboot. An Aglit app updater is not an OS updater. Report missing supported
  capability without claiming installation; never use an install-all shortcut.

For an explicitly user-requested merged-worktree purge, including a scoped manual
folder purge, use `scripts/deploy/prune-merged-worktrees.py --apply --fetch` under the owning
deploy lock without inferring canonical task completion. This is the user's specific
merge-based disposal policy, separate from daily maintenance ownership admission.
Require ancestry in freshly fetched `origin/master`, clean Git state, native
process/cwd/open-file checks and fresh registration/HEAD revalidation. The user
has removed the age cutoff: verified merged and inactive checkouts are eligible
immediately. Legacy `--min-age-hours` arguments do not restore a waiting period.
Preserve primary/launching/locked checkouts, protected ignored content and desktop
compiler generations. Keep branch recovery refs and every skipped ledger row; use
non-force removal with bounded batches. Failed fetch/native inventory defers deletion.
Lock paused reusable checkouts explicitly. A Watchman cached-directory handle is not
permission to ignore native references. Use the collector's same-user daemon
socket adapter only for an otherwise eligible checkout with zero subscriptions,
triggers and asserted states; preserve any other process, unknown metadata or
shared parent watch. Release only the exact idle watch and then repeat the full
native and non-force Git guards. Never kill/restart Watchman or unwatch all roots. A dangling DIR handle may be
classified as stale only with fresh same-daemon peer proof that the exact root
and all overlapping watches are absent. Preserve every process argument, other
process, regular/mapped file and renewed watch; repeat the proof before Git removal. Large native removals need their full
bounded removal window: the former 30-second timeout left partial checkouts that
then failed clean-state checks forever. Keep the outside-Git removal intent and
completion receipt; never force-remove a partial checkout or infer its original
state from age. Recover only proven changes made by the interrupted removal. See
[deploy startup cleanup](../../scripts/deploy/deploy-startup-cleanup.md).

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

Measure the complete serialized Windows maintenance bundle when changing its tools.
The installed six-file bundle produced a 109,720-character compressed/base64 control
payload and was rejected by the old 64,000-character ingress limit before device
cleanup. The private-file transport supports a bounded 512,000-character ingress;
the sender and decompressor also cap expanded control at 1 MiB. Preserve private
temporary-file closure and every native cleanup guard. A successful metrics call
does not prove the larger maintenance request fits or reaches its original task.

Managed Windows bundles use `scripts/deploy/remove-managed-windows-deployments.ps1`.
It includes the installer's exact `idle-probe-recovery-<32 hex>` generations, which
previously fell outside the `deploy-...` candidate pattern. Preserve active/rollback,
provider data and native owners even for those recovery copies. Read-only `-DryRun`
now runs exclusive file/directory and Restart Manager mapping checks too. Use
`-CandidatePaths` only for exact entries from its current census, with a small
`-MaxRemovals` batch; other entries remain explicit deferred rows. The existing
installer mutex and a final authenticated selection check after native inspection
remain required. Embedded provider data requires owner-aware migration, never a
forced recursive purge.
The adjacent `inspect-managed-windows-deployment.ps1` runs in an exact owned native
subprocess with a watchdog; a timed-out or incomplete probe preserves the bundle.
Normal Windows deployment must preflight and upload every helper read from the
installer's `PSScriptRoot`; a standalone maintenance bundle does not prove that
transport closure. Parse only valid absolute path literals from the managed startup
script, since Eglit's log strings contain characters illegal in a Windows path.
Full-bundle inspection has a bounded three-minute default after a real cold native
probe exceeded one minute; validate actual admission on the owning device.
Retain its process handle and query the kernel exit status: Iris returned an empty
PowerShell `Process.ExitCode` after a successful probe. Removal persists a private
outside-Git intent before mutation and a completion receipt only after native absence,
with before/after actual free bytes. Preserve incomplete intents for recovery.

Windows installer archives use `scripts/deploy/remove-managed-windows-staging.ps1`.
Generation promotion must invoke it before returning, as well as after legacy readiness;
the old early return left multi-GB tar inputs behind. It takes the existing installer
mutex, requires healthy authenticated runtime state, accepts only exact producer-named
archives with terminal install results, and rechecks native process references while
holding the archive's exclusive delete handle. Keep unknown/unfinished archives and
their diagnostic payloads/results/logs. Use its read-only `-DryRun` before a bounded
manual recovery pass and retain actual free-byte changes outside Git.

For explicitly requested Windows capacity recovery, the bundle collector's manual
`-ProgramCompressionOnly -CandidatePaths <exact-bundle>` mode preserves the bundle
and its embedded provider homes while compressing only `resources/app.asar`.
Preview with `-DryRun` first. It retains the existing installer mutex and fresh
serving/rollback/session/process guards, inspects native references to the program
resources, and requires an unchanged single-link native file ID, hash, length and
modification time. Keep its intent/completion and actual free-byte delta. It uses
classic NTFS compression; do not substitute `/EXE` WOF compression, which can add
reparse points and alter later retention admission. An incomplete compression
intent is protected and must be reconciled before retrying. This mode does not
delete a bundle, move provider history, or change normal deployment retention.
The manual compression mode also accepts up to eight exact selected legacy names
directly below `generations`; normal removal keeps its producer-name admission.
Iris's three `iris-load-profile`, `iris-maintenance` and `iris-startup-fix` copies
predate that naming policy and contain provider homes. Preserve those homes and
qualify each exact program through the same native and live-owner guards.

Keep LaunchAgent backups outside `~/Library/LaunchAgents`: a backup ending in
`.plist` remains eligible for login discovery, even when its label duplicates a
serving listener. Retain original bytes, selector identity and private receipts.
Completed emergency bootstrap jobs with `RunAtLoad` can replay on a later login;
retire only an exact proven stopped occurrence, preserving its source, outputs and
canonical outcome. Never boot out a duplicate backup by its shared serving label.
For Agle's four identified legacy selectors, use
`scripts/deploy/retire-legacy-pipeline-launchagents.py --evidence-dir <private-state-directory>`
for a frozen native preview, then the same command with `--apply`. It preserves
all five serving listener occurrences and configuration, unloads only the three
stopped original bootstrap labels, and archives the selectors outside auto-load.
Any changed source, selector, process or configuration defers the migration.

## Build accumulation prevention

Keep the current reusable source/build trees, compiler/CAS/Nx caches and every
referenced delta base. Trace actual build, archive and controller input selectors
before classifying old output as disposable; runtime inactivity alone is not
sufficient. Permit a replacement candidate alongside its selected base, and retire
only a superseded owned output after verified replacement and native closure.
Do not force a base purge to satisfy an output quota or claim nominal cloned sizes
as recovered space. Preserve paths and input identity needed by pending builds.

Mobile package builds must preserve their previous selected receipt until the new IPA/AAB is verified and atomically published. Keep exact previous/built receipts and build/upload outcomes in the bounded private `.package-operations` journal beside release-artifacts. A failed replacement, interrupted upload or changed source/selector must retain original custody; do not infer successful upload from a reserved output marker or return code without its binding. These records do not retire output or prove native child closure. Qualify actual package-command failure/success transitions, then implement separate guarded retention and migrate legacy outputs from original authority.

New mobile v2 output retention runs under the original whole-build heavy lease,
then accounts for the complete platform pool and actual free reserve before
allocation. Its explicit internal-IPA policy preserves two newer verified
TestFlight uploads, current/rollback, unknown or unfinished custody, all signed
archives/dSYM and legacy/Android output. Use the adjacent
packages/mobile-app/scripts/package-output-retention.md; a quota stop is not
migration or recovered capacity. An interrupted durable intent must reconcile
its exact original bytes and stable volume identity before new output admission.

Altool can leave a complete extracted IPA in the native user temp directory
after upload. New uploads scope only the child's TMPDIR/TMP/TEMP through
scripts/deploy/ios-upload-scratch.cjs, with bounded private custody before
allocation and exact successful-output unlink after fresh native reference
closure. Cleanup deferral must preserve the actual upload outcome. This helper
does not adopt old uninstrumented temp names; any legacy retirement needs exact
retained-IPA byte proof and atomic original-inode custody so a new upload can
reuse the old name safely. Keep descendant genealogy unknown when only current
scratch/reference or recorded command-group closure has been proven.

Ad-hoc dependency installation can bypass normal Pipeline admission even when
the reviewed native importer is present. Agle's customer-archive caller created
a separate pnpm12 store and a 1.03 GB private registry-metadata cache through only
CPU/heavy wrappers. Its installed graph shared correctly; sparse Git checkouts
and native cloning do not bound new downloads or per-operation caches. Use the
canonical source/store custody protocol, preserve the repository-pinned package
manager, and settle the exact original generated pool after its owning workflow
is terminal. Do not point an unmanaged install at another owner's mutable store.

The common heavy wrapper checks allocating work at the final spawn boundary,
including inherited leases: the canonical operator-selected reserve in
pipeline-disk-budget.cjs plus a default 2 GB start margin, with larger reviewed
allowances and external output/store/cache roots
declared explicitly. This margin is not an operation-size bound or reservation.
Only actual nonallocating collectors declare --disk-mode maintenance; never
infer that mode from labels, commands or inherited environment. Preserve unknown
admission owners, stdout result contracts and terminal capacity error causality.
Keep already-started deployment outcomes and native closure separate from an
inner command's pre-start refusal. Verify installed next-writer adoption rather
than treating a reviewed wrapper in another checkout as active enforcement.

The seven original failed Agle TestFlight jobs retain compiler modules even
after their generated dependencies retire. Use the explicit
`scripts/deploy/retire-legacy-ios-modules.cjs` recovery and its adjacent runbook
for a fresh canonical observation, native preview and reviewed apply. It selects
only individual original `.pcm` and `.swiftmodule` cache files. Never treat a
failed resource as failed-build authority, settle publication, or purge its
products/archives. Keep the source and every unselected file; record actual free
bytes separately from the module size total and preserve interrupted intents.

The direct model-proxy package deployer is also a physical-host writer. Five
October 19 automatic promotions created separate roughly 320 MB Mike directories
and five live LaunchAgents; promotion explicitly preserved every predecessor.
Those are outside the original guest disk and sparse-worktree retention. Before
allocating another package instance, its source-owned admission checks native
physical-host free bytes (25 GB reserve plus 2 GB install allowance) and refuses
an existing two-instance package pool. Verifying an already-serving identical
build remains read-only. This guard does not retire or drain old direct clients:
keep current, rollback, original service homes and unknown/native owners, record
the actual disposition, and complete guarded retirement before allocating a
replacement. A rejected admission is prevention, not recovered capacity or a
successful deployment. Do not stop all model services or purge their roots.

The standalone package CD path must enforce the same native disk budget as the
older Pipeline listener. Its stage gates and CPU-heavy lease do not measure disk
capacity. Guard source updates and every package install/build/deploy, reusing
`pipeline-disk-budget.cjs` and an existing original-host binding when available.
The RAM-limit bypass does not waive this reserve. Preserve pre-fetch capacity
waits separately from a pinned build, keep already-built deployments at their
original stage, and require inspection after an interrupted deployment or
forced group shutdown or unconfirmed native child closure. Verify a fresh actual command's
`package-cd-disk-reserve-v1` admission event and original-host counter; a source
merge or an older process with updated files on disk does not prove adoption.

Native mobile archive assembly is another copy producer. A reusable compiler
cache does not share the exported app and debug-symbol bundles when the assembler
uses plain Node copies. Use the admitted iOS-product profile of the native
`COPYFILE_CLONE_FORCE` engine; keep controller admission and the caller's device,
bundle/version and existing-output checks intact. Qualify the actual assembler's
private allocation, metadata and copied bytes. Historical debug symbols need
separate byte/UUID-preserving sharing; a reserved output marker grants no
publication cleanup authority.

Desktop and Host package builds must retain the old selected receipt until the
replacement is verified and atomically published. Deleting the selector before
building strands its original output when replacement fails. Use the bounded
private package-build operation capsule, archive exact previous/built bytes,
reserve all UUID workspace/controller/customer paths before allocation, and hold
artifact identities through source and selector revalidation. Preserve interrupted
capsules; terminal outcome records do not prove native descendant closure or
authorize output retirement. Verify the next actual producer independently.

A new iOS archive can share symbols with the reusable compiler while an older
archive becomes private when that compiler overwrites its donor. This is not
proof that native cloning failed, and it does not make historical symbols free.
Measure the whole retained output pool and actual free bytes. Keep signed
archives, dSYM, IPA, current/rollback and pending Store/review protection separate;
a qualified IPA-only collector does not retire archives or migrate legacy custody.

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

Keep source-fingerprint probes read-only: disable Git diff index auto-refresh,
external diff and text conversion as well as filesystem monitors. A timed-out
metadata probe must not strand an index lock that prevents later cleanup.

For interrupted explicit dependency-only cleanup, preserve the original private
plan and `retiring` intent. The same supported plan/recover entry point can
revalidate and resume completed target boundaries. Never clear the intent to retry;
changed or partially removed targets remain protected for separate review.

For the exact legacy `iphone-dev-launch-20261004` compiler caches, use
[the cache-only recovery runbook](../../scripts/deploy/pipeline-legacy-compiler-cache-retention.md)
and its coherent native helpers. The original checkout predates cache ignore rules:
absence of an ignore match neither admits arbitrary untracked deletion nor makes
producer-bound generated caches permanent. Require the fixed Xcode/Gradle producer,
measured layout, unchanged source/index/ref and original heavy/store custody.
Native qualification retained the unmerged checkout, Products, WDA and download
modules while removing only three Xcode cache directories and the local Gradle
version cache. Their measured free-byte intervals were +4,206,641,152 and
+2,124,406,784 bytes. A same-user Watchman read-only handle at the source root
can remain only with its authenticated idle-peer proof and no cache/file/cwd/map
references; preserve the existing watch and daemon. This exact incident operation
is not a policy to adopt other unknown caches or retire their source.

Verify fresh tooling reuse at the writer, not only in a manual recovery preview.
Two real Agle successor creations (`571be069` and `8e893f62`) each completed all
seven generated-input shares; native accounting showed zero private bytes for
those 244,875,444 payload bytes and about 144 MB private per source, compared
with the earlier 388 MB. Their installed helper hashes match the merged reuse
and catalog fixes. This proves that creation path's adoption; all-listener
migration, an actual catalog-retention outcome and the requested capacity target
still need their own evidence.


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

Keep one reusable completed dependency install in the configured committed-source
cache. Remove older exact root/package `node_modules` and disposable install stores
under the same cache-stage lock even when retained release artifacts protect the source
stage. Preserve locked or unknown installs. The committed-source installer uses a
job-local pnpm download store and removes it in `finally`; do not copy writable
`node_modules` between task worktrees or create permanent per-job download stores.
A guest filesystem reserve does not prove physical backing capacity. Agle also
requires fresh capacity from its original host's exact dev-base backing disk through
the existing registered SSH account and verified private public-host-key pin.
Preserve host identity and credentials; unknown/stale host evidence queues admission
or stops owned writes. Close the owned counter stream with the build, and never
expand a VM beyond available physical backing capacity.
A count bound does not guarantee a byte bound: compare actual allocation and filesystem
free bytes and block build admission when retention cannot meet its configured floor
(`minimumBuildFreeBytes`, with the native 25 decimal GB admission baseline and
any stronger configured floor). Agle's current operator-requested guard is 25 GB;
its 300 GB cleanup target is separate. An operator's requested free-space
target, such as Agle's 300 GB cleanup target, remains a separate completion condition.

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

Existing artifact roots need an explicit provenance ledger and migration/cleanup pass.
The collector deliberately does not adopt legacy unknown directories or remove arbitrary
home caches. Verify the installed runner revision, artifact configuration and fresh
`retention.json` before claiming prevention is active. For an authorized update, ship
workspace, collector and bounded-log helpers with the runner. Use the existing cleanup
workflow, not another cron/task. Retain before/after free bytes separately from APFS
reported allocation; growth during compression or a purge can indicate concurrent writers.

Keep new worktrees sparse and dependency-free until a focused install is required.
Store generated output and proof in the owning session or external artifact storage.
Never traverse all user data or caches to make a cleanup total.

Manual dependency recovery must understand the installed native pnpm producer,
not assume the pnpm 11 metadata shape forever. Native pnpm 12.6 omits empty
optional fields and uses `hoistedDependencies`; recursive commands also write
`.pnpm-task-run-state-v1`. Admit only the qualified producer schema and bounded
owned completion records. Bind record identities, hashes and directory membership
into the original plan, including interrupted recovery. Missing completion,
unknown fields, nonempty marker payloads and symlinks remain protected. Keep
frozen install-input, declared-package, native-use, configured-pin, heavy/store
and original plan/intent checks. Producer support is not cleanup adoption or
measured recovery; run the real guarded plan/apply and retain actual free bytes.

For the explicitly selected manual-worktree dependency operation, retain its
canonical heavy/store custody and every selected-source pin, provenance, registration
and scoped native guard. Unrelated warm target lanes do not consume or mutate that
installation and must not indefinitely starve its retirement. This exception does
not change automatic cleanup, legacy failed-job, store-prune, Gradle or tooling
retirement admission; their existing idle requirements remain in force.

The manual collector's exact October 18 legacy TestFlight UUID/HEAD cohort has
separate generated-dependency custody. Refresh canonical failed resource-job and
active-reference observations, then use its original resource recovery branch and
all existing manual guards. The failed-build candidate API intentionally excludes
resource jobs; never relabel one as a build or infer publication settlement from
failure. Preserve source, refs, compiler/archive outputs and signed release records.
See [the exact cohort runbook](../../scripts/deploy/pipeline-failed-candidate-retention.md#exact-legacy-testflight-dependency-cohort).

Existing dependency installs need their own owner-aware disposition: sparse new trees
do not reclaim retained `node_modules` in old checkouts. Census exact registered roots
first, distinguish symlinks/junctions from real directories, and measure only selected
provenance-known dependency roots with a time limit. Resolve links without double
counting their targets. Distinct file inodes and link count one do not prove exclusive
APFS extents; never multiply a representative installation by the directory count.
Record measured versus unknown allocation and actual netfree separately. Preserve
paused, active, dirty, unknown and release-owned installs even when large; verify the
canonical owner and all live/protected references before removing an eligible obsolete
install or checkout. On Windows account for junctions and mapped/open native modules;
on macOS account for symlink targets, open files and APFS sharing. A dependency-free
creation default is prevention, not evidence that legacy installs have been cleaned.

Before worktree cleanup, enumerate the entire owning repository's registered worktree
list, not just recent names or media hotspots. Use
`python3 scripts/dev/registered-worktree-census.py --repo <owning-repository>` and retain
its JSON outside Git. Every registered path must have a disposition, including missing,
locked, inaccessible and budget-exhausted entries. The helper is read-only and marks
ownership and allocation unknown; it never grants cleanup authority. It reads actual
checkout-local rule files and checks materialized proof roots. An inherited
`core.sparseCheckout=true` flag alone is not sparse-rule verification. Do not sum
mirrored/shared allocations or reuse a stale census as a final mutation check.

In bounded known checkout parents, an independent repository needs its own worktree
registry and ledger. Resolve its Git common directory read-only and census that exact
repository; deduplicate linked checkouts sharing a registry. Absence from the primary
repository's registrations does not prove an orphan. Preserve unknown-owner code,
including independent clones, until canonical ownership and all protection checks are
verified. Do not recursively search the home directory to discover repositories.
For the original Agle `Documents/Codex/date/task-N/source-name` review copies,
the generated-input sharing helper's explicit `--independent-review-sources`
mode binds two to eight exact paths and HEADs to their own sole registrations.
Use its bounded preview/native file qualification and unchanged source/index checks;
this preserves every repository and shares only the seven fixed Google inputs.
An old task folder name, candidate byte estimate or independent primary registration
never grants source, history or release-output deletion.

If this helper is unavailable, the mandatory fallback is `git worktree list --porcelain`
from that exact repository, followed by a ledger row for EVERY registration: exact path,
HEAD/branch, existence/lock, actual sparse-rule path/readback, physical media-root presence,
canonical owner/task/run/status, merge/dirty/protected/live/release-pin checks, measured
allocation or unknown, and keep/remove reason. Do not prune registrations or infer an
owner from branch names. Reuse existing timestamped allocation evidence before another
expensive measurement. A bounded inspection may defer fields, never omit registrations.
Keep every unknown or paused row. Remove only verified inactive clean merged candidates,
or explicitly authorized committed checkouts with exact durable recovery refs as above,
after fresh owning-device canonical and native checks, then retain before/after netfree
and disposition counts for that device. Employee cleanup must use each authenticated
owning-device task; unavailable devices remain explicit blockers, not successful cleanup.

Persist a nonsecret timestamped allocation/free-byte ledger outside Git and compare
with the previous pass. Measure only provenance-known roots with time limits: registered
worktrees and their scoped dependencies/build payloads, managed generations with current
rollback/pin evidence, shared Git object statistics, and known runtime diagnostic logs or
recording artifacts. Check OS update staging, swap and APFS snapshot metadata through
supported read-only paths. Report unavailable categories as unknown. An update listed as
available does not prove its payload has been downloaded.

Include the configured external build workspace separately from runtime deployment
metadata, compiler generations and managed bundles. Read the owning version of
`packages/desktop-app/scripts/deploy.js` and its actual launch configuration:
`AGLIT_DEPLOY_WORK_DIR` is absolute or relative to that owning `REPO_ROOT`; the default
is `path.join(os.homedir(), '.aglit-ai', 'deploy', 'aglit-ai')`. On macOS this commonly
resolves to `~/.aglit-ai/deploy/aglit-ai`. On Windows resolve the owning process's
actual home/configuration with native path semantics; do not substitute `%APPDATA%`
or invent a fallback. The resolver can fall back to the repository or desktop package
directory when its default is unwritable. Establish the selected path from existing
configuration/log evidence; an unset override alone does not prove default selection.
Never execute/import the deploy resolver as an inventory probe: it creates write-probe
directories and may initiate deployment side effects. If selection is unknown, retain
that uncertainty. Measure only exact provenance-known artifact children such as
`release`, `ios`, `.deploy-state` and `.deploy-locks`, with bounded read-only probes and
overlap annotations. Inventory does not authorize purging build state or locks. Preserve
all release pins/leases and the current canonical release owner's exclusive cleanup
scope. Re-read that owner's actual status and preserve genuine user pauses; maintenance
must not resume release tasks, manually purge artifacts or deploy.

Source-indexed runtime capture/diagnostic roots and the actual configured pnpm store
may be measured as explicit bounded scopes; never expand to all user data or caches.
Record canonical path aliases and parent/child overlap before comparing totals:
on macOS `/var` and `/private/var` are the same scope and count once; on Windows resolve
junctions and drive/path aliases through native checks. Do not add partial samples to
later complete measurements or sum overlapping categories. Even disjoint APFS scopes
can share extents, so allocated-byte totals are nonexclusive. Directory birth-time
cohorts identify recently created candidates, not an exact daily physical growth rate.
Retain actual free-byte interval measurements and writer evidence as separate proof.

When the repo helper is available, use `scripts/dev/device-allocation-ledger.py` with
an absolute `--ledger` in the owning runtime/session maintenance directory, an existing
filesystem `--probe`, owning `--device-scope` when available, and up to eight explicit
`--scope label=absolute-path` values. Resolved root/home aliases are rejected before
measurement. A changed host/volume/device scope makes comparison unknown. If the
runtime/session path has a Git ancestor, select an explicitly owned outside-Git
maintenance location and publish its exact path; do not disable the storage guard.
It bounds each allocation probe to three seconds, retains 32 samples, and marks missing
or timed-out scopes unknown. It never deletes measured content. Keep the same ledger
and labels between daily passes; do not move the baseline into Git or a new task.

If space continues to fall after worktree cleanup, identify the largest newly growing
category and trace its exact writer using bounded process/file-open or recent-log
evidence. Repair a demonstrated writer/retention lifecycle rather than repeating the
same cleanup. Inspect the installed retention collector's latest marker, run time and
output; an old failure is not evidence a repaired collector still fails. Coordinate the
active release owner. Git deletions do not remove media from historical objects: preserve
history and avoid force rewriting or speculative garbage collection.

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
command-line references. Use bounded native read-only diagnosis before actual collection; do not run removed test tooling. Use small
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
to Windows or use process command lines as its only safety proof. Do not recreate or run removed automated tests, runners or formatters. Use bounded
native summaries, syntax checks and actual device outcome checks. On macOS verify the real
read-only summary and fresh process/open-file/controller/durable selections; on Windows
retain native fixture errors and correct the collector before any accepted batch.

When the user requests a fleet free-space target, retain a fresh owning-device sample
for every authorized employee in the canonical roster. The current requested target is
strictly greater than 75,000,000,000 bytes (75 decimal GB) per employee desktop. Release
staging floors are separate gates. An unavailable device, an old sample or a queued
cleanup is not a pass. Notify completion only when every required device is verified;
otherwise report each below-target/unknown device, netfree and protected cause.

Report a growth rate only across an actual sampled interval. Distinguish apparent size,
allocated bytes and shared/cloned APFS extents from the real free-byte delta. Keep
protected/skipped allocations and residual unexplained loss explicit. Repeated reported
100GB loss remains unresolved until fresh measurements identify and verify its cause.

For an explicitly authorized read-only size inventory that exceeds native `du` budgets,
`scripts/dev/macos-allocation-census.cpp` uses the owning Mac's bulk metadata API.
Compile its binary outside Git; pass an exact absolute scope, bounded seconds and report
depth. It never opens file contents or admits cleanup. Preserve partial/error rows and
`completeForScope`; overlapping parent/child rows must not be added together. APFS
`privateBytesForSingleLinkFiles` uses native `ATTR_CMNEXT_PRIVATESIZE`; missing attributes
and multiply linked files remain separately unknown. Clone IDs identify pure clones.
An observed 78 MB generated input had zero private bytes and recloning produced no net
recovery. A private-byte count still requires original ownership, native pins and cleanup
authority; deleting a complete clone group can free more than its individual private bytes.
Keep the diagnostic's stderr scope checkpoints as well as its final JSON. An observed
full-home call outlasted its native budget and the outer watchdog terminated it before
the final report. SIGTERM/SIGINT now request a partial report; a blocked native call may
still require the owning watchdog to stop it. Completed scope checkpoints remain usable;
unfinished scopes remain unknown. Clear only the caller's own Darwin background role
before spawning native accounting, preserving CPU nice, to avoid unbounded spawn delay.

The code-owned daily default is one retained maintenance task and chat per registered
device, titled `<Canonical Agent Name> Device Cleanup`, scheduled at 03:00 in that
device's timezone with next-availability recovery. Resolve its actual owner from the
unique enrolled laptop assignment and scoped canonical agent profile, never the requester.
Use its stable `daily-device-maintenance:<deviceId>` key. The scheduler requires the
original task-bound canonical chat for every occurrence, including an interrupted first
turn. A missing/shared/foreign chat or changed owner defers admission instead of creating
a replacement. Keep distinct daily run IDs and timestamped evidence in that conversation.
Do not create a task or chat per day, add cron, or assign the hourly standup-only report
policy to a daily task. Preserve customized schedules, existing chats and user pauses.
Verify the actual installed task, persisted chat and occurrence before claiming adoption;
a merged default definition does not establish that a deployed device has seeded it.

For a legacy Windows launcher lease without `controllerPath`, use the supported
read-only exact-PID probe and collector compatibility path. The observed launcher uses
three positional argv tokens, not `--controller`. Bind the lease to live Node executable,
creation time (lease written within one second after creation), exact existing launcher
script and absolute existing generation controller. Unknown fields, PID reuse, missing
paths and malformed/ambiguous arguments remain protected. Never rewrite the lease,
restart its owner, bypass native mapping/cwd guards or delete generations manually.

For explicitly authorized obsolete tracked-media cleanup, protect source checkout
ownership separately from unchanged generated payload. A protected source tree can
retain its source and still exclude exact clean obsolete captures whose paths are absent
from the reviewed merged tree. Require original file provenance, unchanged tracked
content, native open-reference checks and exact Git recovery refs; preserve modified,
staged, untracked, authored or unknown files. Retain original checkout-local sparse
patterns/config for rollback, persist exact exclusions, and verify HEAD/staged diffs,
removed paths and actual free-byte delta. Never use blanket source-tree protection as
evidence that disposable generated files require retention, or blanket media deletion
as a substitute for these file-level checks.

Merged-checkout maintenance must preserve configured source paths even when every
process is stopped. Read the declared/default private Pipeline configuration and
protect its repository, dependency, compiler, operator, state and artifact paths
before classification and again immediately before removal. Missing, malformed,
changed or unsafe declared configuration is unknown protection. Agle's original
native-pin checkout was incorrectly removed by a live-reference-only pass; its
exact retained branch/HEAD and clean source were restored at the original path,
without changing configuration or services. Keep the original checkout locked
until the repaired collector is installed and its configuration guard is verified.

When an old independent review HEAD is absent from the main repository, inspect
its original local recovery objects before treating the media allocation as
unrecoverable. For exact identical committed screenshots, the explicit native
`scripts/deploy/share-tracked-review-media.py` operation can preserve both
repositories and every file while sharing APFS bytes. Use its adjacent runbook,
review a bounded preview, qualify one actual file, and retain net free bytes.
This grants no source deletion or lifecycle adoption; unavailable recovery objects,
active native references, changed media/indexes and unknown metadata stay protected.

Report every category with completed counts or observed skipped reasons. Record before
and after free bytes and signed net delta separately from logical/allocated object sizes;
concurrent writes and APFS sharing prevent equating those values. Attach original
evidence, verify closed PTYs/processes exited, and repeat a bounded command and disposable
write/read. Keep unresolved CPU growth and unverified updates open in the original task.
Persistent Pipeline lanes use the lifecycle described in
[Pipeline storage lifecycle](../../scripts/deploy/pipeline-storage-lifecycle.md).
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

Fresh immutable listener successors must reuse unchanged tracked generated inputs
without rewriting serving or retained snapshots. The original fresh tooling
registration calls `pipeline-fresh-tooling-inputs.py` while holding its lifecycle
transaction, before publishing the successor or creating its runtime pin. It
shares only seven frozen Google schema/type inputs through native APFS clones;
source bytes, attributes, mode, ownership, timestamps, index and donor remain
preserved. A changed index, another native owner, unavailable clone or exhausted
budget preserves the source and records deferral. The six-second sharing budget
and twenty-second watchdog keep this synchronous registration below the runner
lease window; a final full source check precedes any use pin or publication.
Existing snapshots continue
through the separate guarded recovery helper. A source merge alone does not prove
the installed next fresh registration adopted sharing.

Count live materialized tooling sources separately from preserved audit-only
parents. Agle's native catalog qualification found 99 parent entries, 69 source
entries and 30 without a source; including those absent-source parents in a
128-source limit eventually disables retention. Keep the
source bound and every audit byte, with a separate bounded metadata catalog.
An absent source is not evidence of completed ownership.

The original registered-source Google generated inputs also used the older
`packages/default-workspace` prefix: Agle measured 406 positive private files,
14.2 GB, across 58 checkouts. A root-workspace-only inventory misses this pool.
Use the bounded `share-registered-generated-inputs.py` migration for exact
registered, inactive sources; preserve every byte, index, authored edit and path.
Measure private allocation and actual free bytes, and verify fresh task-worktree
creator sharing separately before claiming this source of duplication is fixed.


When Pipeline moves a cache namespace, include the abandoned predecessor in
retention. Agle retained 144 validated global Nx v1 entries (1.67 GB) after v2
lanes took over. Use the bounded legacy Nx collector through the original idle
heavy-lease entry point described in the storage lifecycle guide. Preserve
current v2 caches, signed artifacts and unknown/owned entries; namespace age
alone never grants deletion. Native eligibility and merged code are separate
from actual cleanup and installed next-pass adoption.

When Pipeline updates stop after many merges, inspect the actual source observer
failure rather than treating a current GitHub head as a fresh package-change
report. Agle reached the 256-record immutable host-admission limit; this small
metadata pool blocked CD before reporting changes. Preserve admission history
and policy high-water checks through the sharded catalog migration in the
storage lifecycle guide. Do not delete old admissions or bypass disabled release
gates to make the source report appear current.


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

Controller copy reuse must be qualified through native private allocation. On Agle,
Node 26 reported successful FICLONE while allocating full private app copies.
Use the controller assembly's native `clone-controller-app.py`; CLONE_FORCE
refuses data-copy fallback. Qualification cloned a 1.87 GB signed app with zero
private payload bytes and valid deep strict signing. Preserve destination group
metadata explicitly: a root-group maintenance parent otherwise changes staff
ownership even when native cloning succeeds. Keep assembly activation and
retained historical-copy recovery separate from source integration.
The standard ZIP and legacy signed-app candidate writers had the same private-copy
cost. Qualify their actual sealing/readback paths too: the native ZIP helper
and existing app clone helper preserve candidate hashes and deep signing while
sharing payload allocation. Include helpers in bootstrap packaging, preserve
non-Mac behavior, and verify the selected build source before claiming adoption.

Shared release admission and validation are separate ZIP writers. Both use
`pipeline-release-archive-copy.cjs`: on macOS, an owned same-volume ZIP uses
the existing native forced archive clone, with no private-copy fallback on
clone failure. Other supported inputs use an explicitly budgeted copy, preserving
reviewed SHA-256 and source identity checks. Keep the canonical 25 GB reserve
before/after staging and include the ZIP's expanded byte count before extraction;
the old 2 GiB reserve let artifact-only callers consume pipeline headroom.
Native source-bound qualification must measure private allocation and exercise
admission/validation failure disposal, not merely successful clone return codes.
The completed Mike full-CLI scratch held 3.15 GB while live, then its normal
disposal returned scratch private allocation to zero. Preserve active operations
and verify their terminal cleanup before treating temporary payloads as leaks.
A merged helper is not actual writer adoption; require the next original producer's
source/hash and allocation evidence without starting a duplicate release.

Dependency import sharing is not the last writer. Agle's actual native-v3
install completed its root and workspace passes, then beforePack recreated
937 MB of private package-local dependencies. Use the adjacent native build-input
copy helper for package materialization, recursive workspace copies and Python
runtime copies. Keep their separate dereference, merge and bytecode exclusion
profiles; publish the private cloned stage by rename without copying its files
again. Keep temporary stages outside dependency graphs so a stopped copy cannot
strand the existing dependency collector with an unknown entry. Node26 also preserved links in a standalone cpSync dereference=true probe;
package materialization must produce the already-requested independent files.
Native failure must close its private stage and stop, never fall back to a data
copy. Read-only stage directories need owner-write permission only for private
stage removal; never follow preserved runtime links while closing them.
Qualify the actual beforePack functions with native allocation and caller behavior,
then require the next original build source to include the hook and both helpers.
Updated import helpers overlaid into an older frozen source do not update its
packaging hook. Preserve that source and its failed output until its original
owner completes the supported transition.




Failed host-output receipts must not bind persistent custody to macOS's boot-local
device number. Agle kept exact old inodes and complete tree digests across a
reboot but retention deferred forever. New failure captures retain the native
volume UUID; the legacy compatibility path changes only the digest's serialized
device label while checking every original inode/content record, original lane
and private manifest, native closure and current volume binding. Use the bounded
failed-host plan/recover entry points in the storage lifecycle guide. Never edit
old manifests, clear interrupted intents or waive changed-file/native pin guards.

A capacity stop can strand output without actual low disk space. Agle's reader
rejected an old buffered host sample before draining a fresh sample behind it.
Retain the exact five-second freshness and 25 GB floor; drain already queued
authenticated pipe events before evaluating the latest frame. Keep immediate
low-space and identity failures. Qualify with the real original-host stream,
including exact owned-transport closure and stale/low-space negative probes;
never raise the guard threshold or waive unavailable host evidence.


## Windows Pipeline stdin framing

Joe's original physical host retained 448 identical Pipeline PowerShell control
wrappers using 24.6 GB private memory. Their decoded program exactly matched the
Hyper-V bootstrap; the original wrapper waited for stdin EOF before parsing its
single JSON input line. Native qualification showed that the newline-framed
wrapper completed while stdin remained open, while the original required EOF;
both owned qualification children then closed normally. Preserve the 128,000
character ingress bound and fixed public error classification. A merged source
fix does not update existing listeners or close old shells. Recover only a frozen
original host/SID/birth/command/logon/child cohort through held native process
handles; a live or unknown SSH ancestor protects the entire group.

Measure both the original physical host and its guest. Mike had about 0.13 GB
physical free space while its guest had 50.8 GB; Iris and Joe instead had low
physical-host Windows commit headroom despite substantial disk space. Mac
os.freemem() alone is not native memory pressure. Preserve VM identities, active
backups, factory qualification profiles and release owners during resource recovery.

An archived plain source export can fall through to an unrelated home Git index.
Do not adopt that index as provenance. The exact original-handoff mode in
share-tracked-review-media.py shared 5,120 original tracked images on Agle; a
complete native census reduced that pool's private allocation from 2.81 GB to
29.7 MB with all original media receipts paired. Remaining non-media records were
preserved. Record actual filesystem free bytes separately from shared allocation.

Mac restart recovery is another app-copy writer. The controller preparation and
three rollback/marker repairs previously used `cp -cR` or `shutil.copytree`;
`cp -c` can fall back to full copying. Route all four through the same native
`COPYFILE_CLONE_FORCE` implementation. Ship its exact reviewed helper with the
committed deploy support and embedded retention source, including the scheduled
collector after its source checkout retires. Native qualification of the direct
and bundled collector cloned the original signed 1.87 GB app with zero private
payload bytes, complete native accounting and valid deep strict signing.
Preserve no-replace publication and all source, signature, marker and health
checks. This proof does not establish adoption by installed fleet collectors.


The local factory-qualification consumer is another archive writer. Miki retained an
interrupted profile with a 19.386 GB private copy although its top-level factory
archive was already shared. Its exact original record, complete native accounting,
full source/target hashes and absent native holders admitted data-preserving APFS
sharing; actual host free space rose by 19.384 GB after settlement. Preserve the
record, VM disks, configuration and original source archive. This exact recovery
does not authorize deleting qualification profiles or other inactive-looking VMs.
The qualification download hook must use the signed channel's fixed held-FD native
archive clone, with no fallback; retain full digest/length and original archive +
image + 32GiB free-space admission. Require its capability in build plan mode before
large outputs. A source merge or primitive clone proof is separate from a freshly
signed consumer actually using that writer.

When a merged worktree stays protected by generated Console source output, inspect
allowlist ordering. The specific `packages/desktop-app/public/remote-access/`
exception was below an earlier desktop-wide return and could never be reached.
Keep this exact generated-output exception before the compiler-generation guard;
other desktop outputs and unknown ignored content remain protected. Verify the
actual original registration and installed collector pass; source eligibility
is separate from non-force removal and measured free-space recovery.


Sparse worktrees do not bound installed packages. Agle's native pnpm12 reused its
cache with zero downloads but an explicit copy import created 3.17GB private
node_modules. Native pnpm clone shares correctly with separate writable inodes;
generic Node FICLONE qualification is not a pnpm importer qualification. Use the
canonical pipeline-pnpm-import.cjs policy and existing store/lane custody. A changed
fingerprint alone can leave an up-to-date full-copy graph untouched; the canonical
native CAS-sharing admission step preserves original bytes/metadata and resumes
its own exact interrupted intent. Keep external active archive owners in control
of adoption. Never report a merged policy as live fleet enforcement or sum nominal
dependency sizes as reclaimed bytes. See Pipeline storage lifecycle for the API.

A root-only CAS pass misses pnpm's package-local `packages/*/node_modules` graphs.
The v3 importer admits those exact owned package directories against their frozen
Git manifests and the original root install metadata, under the same source/store
custody. Root admission must also detect a pending package-local sharing intent;
never start package-manager writes over one. Preserve the original host projection
profile and native metadata/held-hash recovery guards. Inventory within the same
bounds before sharing large payloads first, so tiny files cannot consume the entire
pass before the private runtime binaries are reached. Verify the actual source,
per-graph completion and filesystem free bytes; a protocol bump alone is not adoption.

Native-sharing bookkeeping is not an unknown package dependency and is not deletion
authority. Under the original manual dependency guards, admit only an empty private
state directory or the exact closed native-v2 completion schema. Bind its native
volume, module inode and root install metadata; preserve every original record byte
in the original plan/intent and recheck it immediately before each target retires,
including resume after the root graph is gone. A normal cache hit can advance HEAD
without rewriting the record: retain its original source attribution and require
that historical commit to remain available. Do not relabel an old record to the new
HEAD. Pending, invocation, temporary, unknown, changed or unavailable-history records
stay protected. Manual audit envelopes are bounded at 512 KiB; a directory name or
completed flag alone never admits a source or package graph.



A successful-hourly timestamp kept only in listener memory does not bound failed
maintenance. Agle's long failed routine pass could become eligible again
immediately under a thirty-second start-based retry, and a restart reset cadence.
Keep the canonical shared attempt record across listeners/reboots; reserve it only
inside actual machine-heavy admission before collector work, and have the parent
read it before competing for the slot. Acquired failed/interrupted attempts retain
cooldown; a busy lease creates no attempt. Preserve explicit manual capacity
recovery and all native guards. This prevents retry storms, not arbitrary FIFO
queue ordering; source integration and live adoption remain separate evidence.


A same-byte stage is not proof of ownership. Native package-sharing recovery must
bind the created inode and full metadata in a durable phase before reuse, preserve
changed ACL/xattrs/flags or a replacement inode, and never delete/reclone an
existing stage from its name and hash alone. Unsupported flags do not make a
hardlink private: defer flagged shared inodes without stripping flags. The v2
admission protocol invalidates earlier receipts and resolves pending custody
before package-manager writes. Keep legacy/unrecorded stages protected and
separate source review from post-hold native qualification and live adoption.


Closed factory qualification can leave a preparing lifecycle record plus a private
archive. A preparing record remains protected against deletion or synthetic
settlement. An original terminal execution receipt, current native owner absence,
complete no-holder proof and full held source/target hashes can instead qualify
lossless native archive sharing while keeping that record and every profile path.
Two exact original Agle-host copies held 38.758 GB private; guarded sharing left
both payloads at zero private allocation and recovered 38.836 GB actual host free
space without changing the original Tart/VZ occurrences or configuration.
A byte-identical donor with different com.apple.provenance was refused; use an
already retained donor with matching native attributes, preserving ACLs, flags,
creation time, ownership and modification time. Never strip attributes to admit
sharing. Bind and fully qualify the staged inode before atomic publication, keep
intent/completion evidence, close the old original FD, and measure settled free
bytes: APFS initially reported almost no recovery until reclamation settled.
This is storage migration, not VM/profile retirement, qualification success or
permission to replay a failed run. Keep normal package build/deploy ownership;
no additional controller recovery machinery is required by this storage repair.


The normal desktop deploy command has a separate committed-source installer from
Pipeline's lane helper. Its authorized shared-store Mac path also explicitly used
full copies. Qualify the actual hoisted native pnpm import, use explicit clone,
and version the existing dependency scope so old copied donor trees are not moved
forward and labelled fixed. Keep the original store authorization, workspace
filters, scriptless public-API mode and integrity checks. Existing completed caches
still transfer by same-volume rename; retain the original bounded cleanup and
pending release protections. A lane-helper merge alone does not fix this caller.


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


Native memory recovery must measure the physical host separately from its guest.
Mike's original 16 GiB host had warning pressure and about 2.9 GiB swap while
its 12 GiB guest reported normal pressure; the VZ process accounted for 12.91 GB
physical footprint. RSS omitted most compressed ownership. Use native
proc_pid_rusage physical footprint with PID occurrence binding, and preserve
active VM/task ownership. Purging disk does not release running guest RAM.
The model-package allocation admission must require normal native physical-host
memory pressure before upload/install; unavailable or warning/critical evidence
defers new allocation. Re-verifying an already-serving identical build remains
read-only. Retire only exact superseded instances after current/rollback route,
original plist/source/PID, repeated no-connection/no-child and saved direct-client
reference checks; preserve unknown older clients, sidecar references and recovery
configuration. Source admission qualification is separate from live CD adoption.


Committed-source disk-pressure pruning must exclude stage-lock directories and
re-read each stage manifest after claiming its original installer lock. Only
terminal completed/failed stages admit payload removal; completed dependencies
inside a preparing or unknown build do not prove that build's owner has settled.
Keep unknown/interrupted sources, live stage owners and original release-output
pins even with keep-completed=0, and report skipped unsettled stages separately.
Qualification must exercise the actual native collector on those states; source
merge does not establish adoption by retained deploy-tooling copies.


A failed committed-source export can retain a full private native-pnpm graph even
after the copy policy is fixed. Preserve its source files and immutable producer
manifest. Use the existing maintenance entrypoint with
`--prune-committed-source-cache --committed-source-dependencies-only` and an
explicit keep count, under the original `with-heavy-deploy-lease.js` machine
lease. The dependency-only mode admits terminal stages whose exact cache name,
source root, original lockfile hash and bounded native pnpm11/12 JSON metadata
still match; require the original owned v11 package store, no stage installer
owner, complete native process/open-file closure and a fresh check before unlink.
It removes only node_modules. Source exports, archives, docs, local store payloads
and producer manifests remain; preparing/unknown stages, release pins and
unrecognized graphs stay protected. A repaired import policy does not migrate
old private copies, and deleting a source export is not necessary to retire its
generated dependencies. Measure actual free bytes independently of graph size.
Unlinking pnpm hardlinks can change retained source files' link counts and ctimes
without changing their bytes. Preserve the original producer manifest; verify
retained authored files and symlinks against the original Git objects, with their
source/root binding and other metadata. Report those expected inode-metadata
changes explicitly. Never replace an immutable receipt or claim complete stamp
equality from unchanged file counts or successful dependency retirement.


Model package retirement must admit the exact directories its installer and
server create. The initial graceful-retirement implementation rejected every
modern release because scripts, empty runtimes and runtime/responses-transport-cache
were missing from its root allowlist. Mike accumulated five promoted graceful
processes despite successful deployments. Validate the cleanup helper against
its producer-bound hash (or the exact qualified legacy helper), require private
runtimes and response state to be empty, and repeat admission after drain before
removal. Unknown files, nonempty response state, current/rollback and live streams
remain protected. A loaded job that has closed its listener while draining cannot
supply current-origin policy; only a positively bound native listener can.
Verify actual old-process closure, removed roots and settled physical free space
after source integration; a successful new deployment is not retirement proof.


A loaded launchd job with KeepAlive=true can restart after a clean SIGTERM exit
even after launchctl disable. Mike native verification exposed five replacement
PIDs while the initial graceful-retention loop misreported active drains. New
model jobs use KeepAlive={SuccessfulExit:false} plus RunAtLoad=true: clean drains
stay stopped and crashes still restart. Qualify the actual producer XML on native
launchd, including both clean and abnormal exits, and unload every owned fixture.
Do not repeatedly signal legacy always-restart jobs or call their restarted PIDs
a completed drain. Preserve them for separate current/rollback, direct-reference,
repeated no-connection/no-child and exact occurrence checks before idle retirement.


Old terminal pnpm11 committed exports can name their original stage-local
.pnpm-install-store/v11 even after that disposable store was removed. Mike kept
an October 5 failed export with a 4.36 GB dependency graph because maintenance
admitted only the newer shared package-store layout. Admit the exact stage-local
path only with completed dependency provenance, native pnpm11 JSON metadata,
hoisted/.pnpm shape and the original source-lock hash. Missing private stores
need no recreation; present stores and parents must retain canonical owned
directory custody. Preserve symlinks, unrelated stores, preparing stages, native
owners and release pins. Retire only node_modules through the existing locked
dependency-only maintenance entrypoint; preserve source and producer records.


The October 20 full-CD operator request sets the canonical Pipeline admission and
running disk reserve to 10,000,000,000 bytes (10 decimal GB). Heavy-work allocation
keeps its additional writer allowance; mobile output admission keeps its additional
1 GB allowance and quota. Original physical-host counters and continuous reserve
monitoring remain required. Update an existing stronger `minimumBuildFreeBytes`
only under that operator request, preserving its exact config bytes in private
recovery evidence. A 10 GB gate does not recover capacity: retain the allocation
investigation, supported cleanup and 15-minute monitoring, and prove actual
existing package-stage progress separately from admission.
