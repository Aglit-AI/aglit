# Original registered generated inputs

The October 18 read-only native inventory found 406 fixed Google API generated
inputs in 58 original registered worktrees under `packages/default-workspace`:
14,203,359,232 private allocated bytes. The earlier release-tooling collector
only covered `packages/root-workspace`; that inventory did not cover these files.
These are source inputs, including unmerged source, and must not be deleted.

`share-registered-generated-inputs.py` preserves every source path and byte using
native APFS clones. It accepts only the original Agle account, original common
Git registry, a bounded explicit root list, and the seven fixed input suffixes
under the three known workspace names. It protects primary, locked, prunable,
runtime/configuration-pinned and natively referenced sources. An authenticated
idle Watchman read-only root directory handle is retained; every other native
file/cwd/map/process owner blocks the source.

Run a preview and then a small apply batch from the same committed, SHA-verified
helper cohort, outside Git, under the existing machine heavy lease:

```
node scripts/deploy/with-heavy-deploy-lease.js \
  --label pipeline-registered-input-sharing --wait-ms 0 -- \
  python3 scripts/deploy/share-registered-generated-inputs.py \
  --roots-file /private/var/tmp/<owned-run>/roots.json \
  --ledger /private/var/tmp/<owned-run>/sharing.jsonl --max-files 14
```

Add `--apply` only after examining the native preview. Donors and targets must
match the index and current HEAD's raw Git blob. All local metadata, ACLs,
extended attributes, original index hashes, registration, locks and configured
pins are checked. Unknown or changed data stays. Replacement uses a verified
exclusive clone, fsynced original intent, atomic replacement and a completion
record. An incomplete intent remains protected. There is no full-copy fallback,
source deletion, branch disposal, dependency mutation or scheduler installation.

Before another recovery, use fresh native per-file private allocation to select
positive candidates. Already shared files contribute zero private allocation;
re-cloning them cannot deliver their nominal file size as new free space.
Record actual filesystem free bytes separately, since concurrent writers can
change free space during a batch. `create-task-worktree.py` now also attempts native sharing of these seven inputs
immediately after creating its own exclusive sparse checkout. It checks the new
index/HEAD, original bytes, native attributes and ACLs, has a bounded hashing
budget, preserves a full original copy on an unavailable donor/clone, and reports
actual shared/skipped counts. Native creator adoption is a separate acceptance
check from manual recovery.

Native checks on original Agle: a seven-file manual pilot completed in 37.9s,
with unchanged source index hashes and free bytes 77,583,347,712 to
77,968,474,112 during the interval. A real fresh sparse task checkout completed
in 5.18s: four inputs (110,865,065 logical bytes) reported shared; the native
allocation census confirmed zero private bytes for all four. Three inputs with
no matching original-source content were retained as full originals. The new
checkout had clean native Git status. The 200 GB recovery goal remains unmet.
