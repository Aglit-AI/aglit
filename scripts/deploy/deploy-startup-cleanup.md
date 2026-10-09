# Deploy startup cleanup

The desktop deploy launcher collects obsolete committed-source payloads immediately
after acquiring its deploy lock, before Git synchronization and local builds. The
collector takes each source-stage lock, preserves unknown/preparing stages and the
explicit active stage, keeps the latest reusable dependency payload, and protects
release-artifact stages. It does not delete installed apps, runtime generations,
signed release outputs, rollback bundles or user data.

The outer launcher also runs a registered-worktree census with a one-second metadata
budget and a 15-second subprocess timeout. Every registration is represented, even
when metadata inspection exceeds its budget. The latest timestamped inventory is
written to `<deploy workspace>/.deploy-state/maintenance/deploy-worktrees.json`.
Deploys now invoke the existing merged-worktree pruner on macOS under the user's
explicit authorization to use merge status instead of canonical task completion.
It refreshes `origin/master` and requires the checkout's actual HEAD to be its
ancestor; local-only merges do not qualify. Squash/rebase merges with different
commit ancestry are conservatively retained.

Only clean checkouts at least 48 hours old are eligible, with at most two removals
per deploy and a 30-second inspection budget. The primary and launching checkouts,
locked checkouts, unmerged commits, staged/untracked files, unknown ignored content,
desktop compiler generations and live process/cwd/open-file references are retained.
Immediately before removal the pruner rechecks registration, Git and native activity;
Git removal is non-force. Local and remote branch refs remain as recovery pointers.
Paused reusable checkouts should be protected with `git worktree lock <path>`.
This is an explicit merge-based disposal policy; it does not infer that a canonical
Aglit/Codex task is completed.

The complete per-registration disposition ledger is written alongside the census
as `deploy-worktree-cleanup.jsonl`. Failed fetches or native inventories preserve
all candidates. Rows that exceed inspection/removal budgets are explicitly kept.
The collector's subprocess timeout is 120 seconds (including bounded non-force
Git removals); the 30-second inspection budget is not a hard total duration.
Other platforms retain the census and defer deletion until native guards exist.

Dry runs, scan-only invocations and `--skip-startup-cleanup` skip this startup step.
Committed-source children skip it to avoid repeating the inventory. Missing Python,
failed inventories and collector errors are logged and defer cleanup rather than
preventing a release. Source collection itself is synchronous and may take longer
when obsolete dependency trees are large; the census timeout does not bound deletion.

The log records elapsed time and the actual filesystem free-byte change, including
concurrent writes. No directory-size estimate is presented as reclaimed allocation.
Deleting files frees disk space; it does not release running processes' RAM or swap.
This step occurs inside deploy.js, after the outer heavy-build admission guard; it
does not bypass memory admission or make a previously blocked deploy start.
