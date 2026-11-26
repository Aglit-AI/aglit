# Live Dev checkout — EFTO-451

Dev serves the project host's shared folder. Agent-written content is authoritative.
Publication selects complete file content; the last successful publisher wins.
Ownership is advisory and routes follow-ups to the chat already working in an area.
No edit-time or publish-time stale-base check, exclusive file lease, waiting-file queue,
parking, ordinary pause/rebase or fleet freeze is required.

## Checkout updates

After publishing, release the publish lock before advancing Dev. Install incoming
versions of unedited files, merge non-overlapping local edits, and retain the local
version when edits overlap or a file was saved while planning. Advance the baseline
and HEAD even for retained local files; these remain ordinary uncommitted edits.
Divergent targets are merged so both committed histories remain reachable. Sync keeps
current-branch overlapping hunks; post-publish merges keep the just-published hunks.
Both retain independent edits from either side. Only structural conflicts (including
delete/rename/binary/mode changes) need a whole-file choice. Outstanding resolution
notices accumulate across unrelated advances and clear when that path is explicitly
resolved or its committed content changes. Master/release push policy is unchanged.
Normal file replacements drive Dev's existing hot reload. No app restart is needed.

## Publication

Use commit-owned-paths.cjs with --branch, message and selected paths. --base and
--lease are accepted for caller compatibility but do not gate publication. Selected
--content path=/prepared/file remains available to publish an isolated change without
swapping the shared working file. Plain fast-forward push retries and the short
publish lock serialize Git ref updates, not ownership of edited files.

## Removed checks (previous protection)

- Required read-time --base: prevented stale whole-file content replacing newer published content.
- Publish three-way conflict/add-delete refusal and unchanged-base skip: preserved newer remote edits.
- Lease overlap refusal at claim, publish and advance: gave one chat exclusive path ownership.
- Applied-base history refusal: prevented integration content being replaced by a base-branch version.
- Published branch-merge conflict refusal: required explicit reconciliation of divergent branch content.
- Target-must-contain-HEAD refusal: prevented moving the local baseline across divergent history.
- Local merge/mode/add-delete/submodule refusal: prevented advances while local content differed.
- Save-during-advance refusal: stopped the advance after a concurrent editor save; now that save is kept.
- Local stale-content ref veto: prevented HEAD moving when retained agent bytes matched the old baseline.
- All-path waiting gate: held HEAD/index until every file reconciled; HEAD now advances with local edits.

Master/release push guards, repository hooks and Production approval are unchanged.

## Remaining original recovery acceptance

Verified Console sign-in on Agle/Mike, restart persistence and viewer/resource checks
remain separate acceptance work. Git convergence alone is not runtime adoption proof.
