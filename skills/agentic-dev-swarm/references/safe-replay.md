# Reconcile the integration branch

Resolve the integration and base branches from the committed `.aglit/dev-swarm.json` as described in the skill. Fetch their exact origin refs and record both tip SHAs. Before publishing or merging, preview the two committed trees with `git merge-tree --write-tree --name-only <integration-tip> <base-tip>` (Git 2.38+). It does not change the checkout, index, or refs. Exit 1 reports merge conflicts; another failure is not a clean preview. Do not include uncommitted files implicitly. For an uncommitted candidate, preview the reviewed candidate tree separately.

After the GitHub merge, fetch both tips again and verify the approved PR head is present in the base with `git merge-base --is-ancestor <approved-head> <base-tip>`. A successful check confirms that review and attribution can still refer to the original commit IDs.

| Ancestry after fetching | Action |
| --- | --- |
| Both tips match | The branches are synchronized. |
| The base contains the integration tip | Fast-forward integration to the base with an ordinary push. |
| Integration contains the base tip | Keep the newer integration commits for the next rolling PR. |
| Each branch has new commits | Merge the base into integration under one owner, resolve overlaps against both pinned tips, and verify the resulting diff. |

Use the shared Git mutex for the short mutation window. Check the local branch, index and remote tips again before publication. A rejected push means a ref advanced. Fetch and repeat the ancestry checks. Preserve unpublished commits and active edits when updating the canonical checkout.

## Updating a shared checkout

Publishing never requires moving a local branch: build the commit in an isolated index on the fetched tip and push it. To bring the canonical checkout up to a published or reconciled commit, move its files and its branch together. For every path the move changes, replace a file that still matches the old commit, keep one that already matches the new commit, three-way merge one that carries uncommitted edits (old commit as base), and stop without writing anything if a merge conflicts or a local file collides with an incoming addition or deletion. Move the branch last, with a compare-and-swap on its old value. `git update-ref`, `git reset --soft` or `git branch -f` on a checked-out branch skip the file step and leave the checkout silently reverting the new commits.

In Aglit's repository, `node scripts/dev/advance-shared-checkout.cjs --merge origin/master` performs the reconciliation and update; `--dry-run` previews it. The `reference-transaction` guard from `scripts/dev/install-git-guards.sh` refuses any branch move that leaves changed files at their old content.
