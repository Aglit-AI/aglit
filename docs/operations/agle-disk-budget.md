# Agle pipeline disk budget

The pipeline must reuse one source, dependency install and cache per target/ABI,
under the existing lane lock. A commit change must not allocate another persistent
install. Use `reusable-v1/source` for new writes; leave old revision sources under
their original recovery/retention ownership. Never overwrite the preparation of
an unfinished or uncertain publication. Reconcile that original job first.

The native listener checks both artifact and persistent volumes before claiming
work. At least 25 decimal GB must be free; a stronger configured floor is honored. An
unadmitted job remains queued while idle retention is attempted. The worker
rechecks before candidate/source creation, then observes native free space every
second. At the same 25 GB system reserve, or on unavailable accounting, it stops its
owned native process groups and preserves outputs. Cache hits and emergency
build grants cannot bypass this guard. Other arbitrary host writers remain outside
this circuit breaker; it is not an APFS quota.

The merged-worktree maintenance job keeps a persistent fair-scan cursor under an
exclusive lock. Shared preflight time does not consume the per-entry scan window.
It runs every five minutes, with at most eight removals and a 90-second inspection
window per pass. Each deletion still requires fetched merged ancestry, clean
source, recognized ignored outputs, unlocked registration and complete fresh native
process/open-file checks. Recovery branch refs remain. An incomplete inventory
retains everything and emits a structured failure.

## Verification

Use bounded syntax checks and actual native observations, following AGENTS.md.
Inspect both configured storage volumes with pipeline-disk-budget.cjs, verify
the installed listener source and PID, and inspect the bounded build log for
queued admission below 25 GB. Reuse remains blocked while a prior source owner
has unsettled publication custody; retain that owner rather than allocate another
source. Never fill the real system disk to exercise the running reserve.

## October 17 investigation

The VM initially had about 14 GiB free on its 558 GiB Data volume. The configured
build floor was 16 GiB. The listener checked store occupancy before claiming work
but did not check disk capacity there; per-revision lanes also accumulated separate
source/cache directories. The persistent pipeline tree measured about 97 GiB,
including 40 GiB of runner/tooling snapshots. Native directory allocation numbers
are not additive on APFS: five qualification factory archives had matching hashes
and were already sharing extents. Re-cloning them produced no meaningful free-space
gain. Use actual filesystem free-space deltas for recovery claims.

## Explicit historical Git migration

New Pipeline checkouts share the durable repository's objects. Old independent
clones retain private packs until an explicit migration verifies their exact
source-owner record, frozen HEAD, native references and all original packed
objects, including unreachable objects. This is separate from checkout deletion.

Under the same source's canonical nonwaiting heavy wrapper, invoke
`pipeline-share-git-objects.cjs --plan --source <exact-lane-source>
--expected-head <40-character-SHA>`. Review the saved private plan before the
matching `--apply` call. It requires the selected lane to be idle, the canonical
heavy lease and the shared-store lease; other lanes and their locks stay untouched.
Private plans, intents and receipts live outside Git at
`/private/var/tmp/aglit-pipeline-maintenance-<uid>/shared-git-migration`.
A changed plan, unknown ownership, kept pack, active reference, native warning,
missing index, insufficient preservation headroom or interrupted intent defers.
Original owned tooling clones also qualify when they have no native references;
configured listener sources remain protected. An input-only model compiler root
can share Git history while its source, dependencies and frozen HEAD stay intact.

The migration verifies canonical packs natively, pins them against collection,
and seals a separate pack for every unique original object. That pack is verified
and synchronized before publication. Every original object must then resolve
from the durable repository with network fetch disabled. Only afterward does
the original clone acquire that exact alternate and retire its verified pack
files. Source, index, refs, owner records, loose objects and unknown temporary
packs remain. Recovery evidence and preserved object packs stay durable.
Never substitute GC, a shallow-history rewrite or deletion of an entire `.git`.

The October 17 APFS input-sharing trial consolidated fourteen files representing
544 MB of logical content and recovered essentially no free space. Stop a
compaction approach after a verified batch produces no material gain; do not
repeat it across the pool or report logical bytes as reclaimed capacity.

Source preservation hashes use full object IDs and disable external diff and
text-conversion commands. The iOS migration exposed that Git's automatic ID
abbreviation can change after adding an alternate even when source bytes have
not changed; default abbreviated diff text is not stable preservation evidence.
