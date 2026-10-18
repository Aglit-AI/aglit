# Fresh tooling input reuse

Agle's 991ac619 and 34da4af8 listener checkouts each occupied about 388 MB of
private APFS storage. Seven tracked Google schema/type inputs contained the same
244,875,444 bytes. Per-revision listener preparation materialized them again;
ordinary reusable build lanes did not cover this separate tooling pool.

The original `prepareListenerSource` already registers a tooling use only when it
creates a new successor. `registerTooling` now shares those seven inputs during
that exclusive original lifecycle registration, before the successor is selected
or its use pin is returned. Standalone listeners, existing lifecycle records,
retained sources and Windows registration do not enter this path.

The donor is the frozen source executing the registration. Agle's configured
operator pin intentionally omits these files, so that narrower checkout cannot
provide the donor. The serving donor is only read. The native helper compares
HEAD/index identities and verifies the original target and cloned bytes against
the frozen Git blob; it preserves mode, ownership, native attributes and exact
modification time, and retains the target index. It uses APFS clonefile with no
copy or hard-link fallback, a private creator-bound intent, fsynced per-file
receipts and atomic replacement. Another source process/reference, changed
source/index or unsupported metadata defers sharing. Only the exact owned
unpublished temporary inode may be cleaned after a failed attempt.

A six-second soft budget bounds opportunistic work, with a twenty-second outer
watchdog. Every child metadata command also has a bounded timeout. The helper
starts with native cwd/open-file inspection; each replacement rechecks the
creator transaction, source process references, target identity and index. A
final complete source/owner check precedes registration completion. Busy/slow
machines can share fewer files; inspect the actual receipt rather than assuming
all seven were shared. No scheduler, service selector, release or runtime pin
settlement changes are included.

For a read-only native comparison, use:

```
python3 scripts/deploy/pipeline-fresh-tooling-inputs.py --inspect \
  --source /absolute/canonical/release-tooling/runner-SHA/source \
  --donor /absolute/frozen/serving/source
```

The mutation mode is creator-pipe-only. Do not manufacture its fresh lifecycle
or reuse it to modify an existing snapshot. Historical recovery remains the
separate guarded `share-tooling-inputs.py` operation. A merge, read-only preview
or earlier manual APFS recovery does not prove that the installed next fresh
registration adopted this producer path; retain that acceptance gate.

The retention catalog distinguishes materialized sources from preserved audit-only
parents. The native qualification observed 99 parent entries, 69 source entries and 30
parents without a source. Unknown source entries still count. The existing
128-source bound remains; absent sources keep all audit files without consuming
that bound or contributing stale Git-object references. A separate 4,096-entry
metadata bound and all original source/native/runtime/recovery guards remain.
This does not adopt an unknown owner or create new source admission capacity.
