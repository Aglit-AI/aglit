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

## Publish safety after review

Publication requires `--base <full-commit-SHA>` captured when reading the files.
There is deliberately no current-HEAD default: a whole-file write from an old
read must be merged against its actual base, not a newer checkout-wide
publication record. The helper merges each selected path against the latest
remote tip and refuses conflicts before pushing. Callers that omit the read-time
SHA fail closed; fetching a new SHA at publish time is not a substitute for
re-reading the file. This is a publication safety check, not a pause/rebase step.

For an isolated hunk in a file with unrelated local work, prepare the complete
intended published file against the read-time base outside the checkout, then
pass `--content path/to/file=/absolute/prepared-file` together with `--base`.
The working file and shared index are never swapped to publish selected content.
The normal post-publish advance merges the incoming change with local edits.
Selected sources are not recorded as if the working file grew from them.

The publish queue lock is released immediately after a successful push and its
publication record, before any checkout advance begins. An expensive advance
cannot hold other chats in the 180-second publish queue.
