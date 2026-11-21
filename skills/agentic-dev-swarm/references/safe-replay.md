# Reconcile dev-swarm after a merge commit

Fetch the current default and dev-swarm refs. Verify the approved PR head is present in the default branch with `git merge-base --is-ancestor <approved-head> <default-tip>`. A successful check preserves the original commit IDs for review and attribution.

| Ancestry after fetching | Action |
| --- | --- |
| Both tips match | The branches are synchronized. |
| The default branch contains the dev-swarm tip | Fast-forward dev-swarm to the default tip with an ordinary push. |
| Dev-swarm contains the default tip | Keep the newer dev-swarm commits for the next rolling PR. |
| Each branch has new commits | Merge the default branch into dev-swarm, resolve overlapping changes against both tips, and verify the resulting diff. |

Use the shared Git mutex for the short mutation window. Check the local branch, index and remote tips again before publication. A rejected push means a ref advanced. Fetch and repeat the ancestry checks. Preserve unpublished commits and active edits when updating the canonical checkout.
