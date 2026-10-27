# Pipeline build reuse and timing

Build claimants supervise their exact `execute-build` child over a private Node IPC
channel and renew the existing job lease independently of blocking native probes.
The child requires the actual parent PID, exact job/source/lease digest and a fresh
authenticated renewal before execution; it retains its deadline, disconnect stop
and normal API authorization before side effects. The held ChildProcess and IPC
channel identify the process occurrence without trusting a PID alone. A real
backend terminal receipt stops renewals; the parent retains custody until native
child close. No completion or publication proof is synthesized by this supervisor.

## Parallel build ownership

The native listener claims independent builds concurrently. Every claimed job
retains its own process, heartbeat, native child records and immutable release
outputs. An exclusive target/platform/ABI lane protects the reusable checkout,
installed dependency tree and compiler intermediates. Two jobs using that same
lane still wait for its real owner; another package or native platform can run.

Dependency fingerprints retain the frozen lockfile, package manifests, exact
package-manager/Node versions, platform and selected dependency scope. A matching
completed install returns before acquiring the shared package-store lock. A cold
install holds that lock only for its install/admission transaction. Store
occupancy no longer blocks unrelated warm jobs before claim. Pipeline lane
children opt out of the separate machine finite-work queue, avoiding a
store/lane owner waiting for an unrelated compiler slot. Host-controller and
runtime builds use the same per-job heavy-work custody as other Pipeline builds.
Device activation and maintenance retain their existing locks.

Signed controller-service maintenance retains the immutable Electron owner and
every non-service baseline artifact. A retained draining generation can make
inventory report `active` without an in-flight deployment; maintenance preserves
that observation and delegates mutation/recovery/reaper admission to the native
handoff's existing guards. It rechecks serving ownership, publisher, tunnel and
work pins, and accepts a changed old generation only after the supervisor records
its completed ordinary retirement. The receipt keeps the original owner fingerprint
separate from the adopted service revision/hash. This does not release a quarantined
deployment or prove global idle; ordinary reconciliation still requires fresh evidence.

The Build control follows the backend's separation of artifact preparation from
device activation. A queued, running or uncertain guest deployment does not
disable preparation of another artifact. Existing builds for that target still
hold the Build control unless the admitted native-host independence rule applies.
This does not release the deployment's device ownership: another deployment
continues to require ordinary reconciliation and activation admission.

An expired listener preparation at its original `waiting-idle` revision may be
followed by a fresh listener attempt only when the backend finds neither native
handoff ticket kind and no predecessor/successor PID was recorded. Its original
uncertain record is retained. Running preparations and any prepared, attempted
or unknown handoff continue to block; the UI availability hint grants no native
selector authority and does not replace those backend checks.

The existing one-shot `pipeline-runner.cjs build` entry requires both
`PIPELINE_JOB_ID` and `PIPELINE_SOURCE_SHA` for one already accepted Pipeline
build/resource job. It claims through the ordinary authenticated native build
API and executes the same per-job lifecycle as a listener child. It does not
create another request or acquire the listener's singleton registration lock.
This permits an authorized operator to dispatch an accepted independent build
while an older listener drains; native listener replacement still waits for all
original workers to close. A claimed assignment/source mismatch is preserved
for ordinary inspection, never silently substituted or replayed.

Each lane keeps its Gradle, ccache, Node compile and Nx caches between revisions;
the content-addressed package download store and metadata cache remain shared.
After the initial host rollout is verified, guest desktop, hosted web/mobile and
public Worker changes keep the installed host and its original acceptance
receipts. The two erased public API declaration files also leave the signed host
input identity unchanged. Host source, the three runtime/viewer schemas, native
resources, signing inputs, original device/cohort authority and unknown package
inputs remain conservative. Unrelated source observations preserve each admitted
platform's pending or verified desired source. A platform without an admitted job
may follow the fresh observed head so its native recipe remains admissible;
enabling that platform does not move another platform's desired source. Actual
host/cohort changes can advance both desired sources. Admitted jobs and receipts
remain immutable. This does not prove an installer exists.

Signed host/desktop artifact caches still verify the exact inputs, native
signatures and immutable receipt on reuse. Caches never substitute a release
receipt or qualify a different native platform. Fresh disk-reserve checks apply
to concurrent jobs and cache hits; idle retention cannot prune a live lane.
Report the existing `pipelineDependencies.cacheHit` and native compiler cache
statistics with stage timings when measuring adoption, rather than treating a
persistent directory as evidence of a warm build.

Native installer builds already reuse completed dependency trees with the same
frozen lockfile in isolated committed-source checkouts. Existing action-tool
component and prepared runtime payload caches remain enabled. Native enrollment
still forces compilation when needed to establish the trusted key and feed;
this change does not reuse a shell signed for different enrollment settings.

Code-only Build jobs look up the signed archive before installing dependencies
or compiling. Entries bind the exact source commit, desktop tree, native baseline,
OS/architecture, trusted key and feed. Signature, archive hash and baseline checks
run on every reuse. A changed input requires a fresh compilation. Publication
still verifies the GitHub commit, tree and all bytes; a hit grants no deployment
authority and does not bypass cleanup, health, continuity or rollback gates.

Signed archives have no time-based expiration. Old two-hour and 24-hour receipts
remain readable; their former expiry fields no longer discard otherwise valid
bytes. Reuse never changes the original compilation provenance. The cache remains
limited to three archives and 192 MiB; only capacity pressure evicts the oldest
verified entries. Unknown owners or content are preserved for inspection. Fresh installs prefer the package manager's cached
packages, retain the frozen lockfile and fetch only for the current OS/CPU with
network concurrency four. Mutable build outputs stay in the target/ABI reusable source directory; Pipeline does not create candidate Git worktrees.

The bounded private runner log now records `runtimeJobTiming` with exact job ID,
source, phase, elapsed milliseconds and cache hit where applicable. Phases are
archive lookup, dependencies, compile/sign, publish/verify, build total and
activation total. `pipelineJobTiming` records claimed-job execution total for
native and runtime jobs, including gates/waits during execution. It excludes
queue wait before claim. Runtime build total starts before eligibility checking
and candidate creation; it excludes outer runner cleanup and post-build admission.
Read admission timestamps for the admitted-build interval. A publication wait is
part of publish/verify, not compiler time. Timings never include command arguments,
environment values, tokens, signing material or raw error content.

## Public API preparation

Explicit `--managed-rollout --managed-public-api-only` preparation installs the
Public API, Pipeline and shared-renderer dependency closures. The renderer is
built from the desktop package, so its build dependencies remain present while
`--ignore-scripts` prevents native/Electron install lifecycle execution. This
mode does not calculate Chrome extension history, add a desktop rebuild flag,
read desktop bundle metadata, or resolve/prune desktop release storage.
Desktop preparation still verifies complete extension history before
installing dependencies; desktop packaging and resource receipt checks remain
mandatory.

Committed-source cache provenance and manifests bind the dependency scope.
Public API closures cannot seed desktop caches, and older unscoped entries are
accepted only as desktop entries. A successful Public API publication never
establishes desktop runtime build provenance. Publication authorization, native
repair records, listener tickets, and approval requirements are unchanged.

## Measurements available before these cache changes

These are actual Pipeline receipt intervals on Agle, not equivalent release
benchmarks or claims about the new revision:

| Operation | Source/job | Measured interval |
| --- | --- | --- |
| Native enrollment build to admission | b72709ee5c6f / 5f159e31 | 1061.140 s (17m 41.14s) |
| Signed compiled archive reuse to admission | cc110f0f7108 / 1b994095 | 19.363 s |

The second row demonstrates the pre-existing warm archive path. It does not
measure first compilation, GitHub's initial upload or VM activation. No successful
end-to-end customer update/rollback timing was available at implementation time.
Measure a cold build and same-source warm build through Pipeline on the upgraded
runner, then record GitHub publication, original-VM activation and rollback
separately before reporting an after-change release time. Do not report the local
cache custody check or a different native/runtime path as that measurement.

Public API dependency caches use `public-api-renderer-scriptless-v1` so older
API-only caches that omitted renderer dependencies cannot seed this closure.

### Concurrent Nx caches

Nx HTTP cache servers start only after acquiring the target/platform/ABI lane.
Their owner record must match the current job, source and native PID. Each lane
has its own persistent `durable-nx-v2` store (8 GiB capacity, 25 GiB free-space
reserve) and job-local Nx working directory. Independent targets therefore do
not contend for the old machine-wide cache server lock. Same-lane work waits
before opening its cache. The former `durable-nx-v1` store is preserved; it is
not adopted or deleted while older workers use it. Existing lane compiler and
dependency caches remain reusable. Cache ready/hit/miss/store/completion records
include the lane and Node ABI. A cache I/O failure retains local compiler and
dependency caching and emits an explicit degradation message.

Native Windows source observations run in one supervised child at a time. Git and
native ACL probes cannot block the build listener's socket replies or heartbeats.
Historical recipe records retain their exact private-file, owner, path, hash and
open-handle checks; one bounded native pass compiles the custody helper once for
up to 256 records. Existing records are preserved and no ACL proof is cached.
