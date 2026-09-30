# Merged worktree retention on the Dev Box

`scripts/deploy/prune-merged-worktrees.py` inventories local Git worktrees. It
removes a worktree only when its commit is an ancestor of local `master` or
`origin/master`, its tracked and untracked files are clean, its ignored files
are limited to known rebuildable outputs, and no process argument, working
directory, executable mapping, or open file references it. The main checkout,
locked worktrees, symlinked paths, paths outside the allowed root, unknown
ignored content (including `.env` and session state), and recently used
worktrees are retained. Git's ordinary `worktree remove` is used without
`--force`; a final inventory runs immediately before removal.

The command defaults to an inventory:

```sh
python3 scripts/deploy/prune-merged-worktrees.py --repo "$HOME/Projects/aglit-ai"
```

The local Dev Box LaunchAgent runs it hourly with `--apply --fetch`, a 48-hour
grace period, and a limit of two removals per run. It checks both `~/Projects`
and `/private/tmp`, where short-lived deployment worktrees can accumulate. This catches merges made on
other computers once `origin/master` is fetched. Install or refresh it with:

```sh
python3 scripts/deploy/prune-merged-worktrees.py --repo "$HOME/Projects/aglit-ai" --install-launch-agent
```

For an inspected maintenance pass, `--apply --min-age-hours 0 --max-removals N`
can remove eligible worktrees immediately. Read every JSON result and compare
`df` before and after. APFS clone accounting means summed `du` sizes are not
physical bytes reclaimed.

The pruner intentionally does not delete dirty or unmerged checkouts. Review
those separately with their owners. It also does not touch VM images, managed
application generations, native session histories, credentials, or user data.
