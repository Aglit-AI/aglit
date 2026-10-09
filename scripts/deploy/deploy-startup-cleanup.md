# Deploy startup cleanup

The desktop deploy launcher collects obsolete committed-source payloads immediately
after acquiring its deploy lock, before Git synchronization and local builds. The
collector takes each source-stage lock, preserves unknown/preparing stages and the
explicit active stage, keeps the latest reusable dependency payload, and protects
release-artifact stages. It does not delete installed apps, runtime generations,
signed release outputs, rollback bundles, user data or task worktrees.

The outer launcher also runs a registered-worktree census with a one-second metadata
budget and a 15-second subprocess timeout. Every registration is represented, even
when metadata inspection exceeds its budget. The latest timestamped inventory is
written to `<deploy workspace>/.deploy-state/maintenance/deploy-worktrees.json`.
Actual worktree removal remains with owner-aware device maintenance: the legacy
`prune-merged-worktrees.py` does not establish canonical task completion or release
pins and is therefore not invoked with `--apply` by deploys. Age, a clean checkout
and a merged branch do not establish that its owner finished using it.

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
