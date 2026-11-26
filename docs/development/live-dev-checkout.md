# Live Dev checkout — EFTO-451

Dev serves the project host's working files. Publishing a Git object alone does
not change those files. A conflict in one file must not prevent unrelated files
from reaching Dev.

## First increment

After a successful owned-path publish, call the guarded checkout advance in
partial mode. Plan only changed paths, retain local edits with a three-way
merge, and skip conflicting or leased paths. Serialize advances and lease
acquisition; recheck disk content immediately before each replacement. Keep
HEAD and the shared index unchanged while any path is waiting. Record the
incoming blob and commit for each applied path in Git-local metadata, so a
later publish/advance merges from the applied version rather than stale HEAD.
When all paths are reconciled, the existing advance updates index and HEAD
together. No stash, reset, history rewrite, editor pause or Dev restart is needed.
Normal file replacement drives the existing Dev watchers.

Publication succeeds independently of checkout reconciliation. Report skipped
paths and keep their incoming commit available; never retry the push because
a post-publish update failed. A busy advance can be retried safely.

## Remaining increments

Apply the same post-publish route to base/Review merges and external publishers.
Persist and display mixed-checkout state, including HEAD, target, behind count,
waiting paths and lease owners, in Notifications → Deploys with manual Sync.
Route actual conflict notifications to the owning chat with incoming changes;
an unknown owner must remain explicit. Do not infer full runtime adoption from
Git state. A whole-tree merge conflict still requires explicit reconciliation;
partial mode initially handles fast-forward publication targets.
Freeze is for release cuts, never ordinary Dev propagation.
