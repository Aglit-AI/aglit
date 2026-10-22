# Tracked media and generated source sharing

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

When an old independent review HEAD is absent from the main repository, inspect
its original local recovery objects before treating the media allocation as
unrecoverable. For exact identical committed screenshots, the explicit native
`scripts/deploy/share-tracked-review-media.py` operation can preserve both
repositories and every file while sharing APFS bytes. Use its adjacent runbook,
review a bounded preview, qualify one actual file, and retain net free bytes.
This grants no source deletion or lifecycle adoption; unavailable recovery objects,
active native references, changed media/indexes and unknown metadata stay protected.

The original registered-source Google generated inputs also used the older
`packages/default-workspace` prefix: Agle measured 406 positive private files,
14.2 GB, across 58 checkouts. A root-workspace-only inventory misses this pool.
Use the bounded `share-registered-generated-inputs.py` migration for exact
registered, inactive sources; preserve every byte, index, authored edit and path.
Measure private allocation and actual free bytes, and verify fresh task-worktree
creator sharing separately before claiming this source of duplication is fixed.

An archived plain source export can fall through to an unrelated home Git index.
Do not adopt that index as provenance. The exact original-handoff mode in
share-tracked-review-media.py shared 5,120 original tracked images on Agle; a
complete native census reduced that pool's private allocation from 2.81 GB to
29.7 MB with all original media receipts paired. Remaining non-media records were
preserved. Record actual filesystem free bytes separately from shared allocation.
