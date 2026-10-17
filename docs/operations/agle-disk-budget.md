# Agle pipeline disk budget

The pipeline must reuse one source, dependency install and cache per target/ABI,
under the existing lane lock. A commit change must not allocate another persistent
install. Use `reusable-v1/source` for new writes; leave old revision sources under
their original recovery/retention ownership. Never overwrite the preparation of
an unfinished or uncertain publication. Reconcile that original job first.

The native listener checks both artifact and persistent volumes before claiming
work. At least 64 GiB must be free; a stronger configured floor is honored. An
unadmitted job remains queued while idle retention is attempted. The worker
rechecks before candidate/source creation, then observes native free space every
second. At the 32 GiB system reserve, or on unavailable accounting, it stops its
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

Run only the focused checks, serially on the managed VM:

```sh
node --test --test-concurrency=1 scripts/deploy/pipeline-source-reuse.test.cjs scripts/deploy/pipeline-disk-budget.test.cjs
python3 scripts/deploy/prune-merged-worktrees.test.py
```

The source-reuse test switches a real fixture repository between two commits and
verifies that source, dependency material and cache paths stay fixed, authored
edits survive, resource path provenance stays bound, and unknown publication
custody prevents reuse. Disk tests exercise low-space admission, both storage
volumes, stronger operator floors, running pressure and unavailable accounting.

## October 17 investigation

The VM initially had about 14 GiB free on its 558 GiB Data volume. The configured
build floor was 16 GiB. The listener checked store occupancy before claiming work
but did not check disk capacity there; per-revision lanes also accumulated separate
source/cache directories. The persistent pipeline tree measured about 97 GiB,
including 40 GiB of runner/tooling snapshots. Native directory allocation numbers
are not additive on APFS: five qualification factory archives had matching hashes
and were already sharing extents. Re-cloning them produced no meaningful free-space
gain. Use actual filesystem free-space deltas for recovery claims.
