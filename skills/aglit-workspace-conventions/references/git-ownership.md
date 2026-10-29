# Git ownership and integration

- Reuse an existing checkout and task branch; do not create a worktree unless the user explicitly requests one. Do not switch a shared checkout's branch underneath another active owner. Preserve all existing dirty, staged and untracked work. Record the base commit, branch, worktree path and owned files with the existing task. Fetch before starting and before integration; review upstream ancestry and overlapping changes rather than blindly pulling. Never force-push or rebase shared/published history.
- After an interrupted provider run, device restart, explicit task resumption, or roughly 15 minutes idle, re-read the canonical task and recent manager/employee updates before consequential work. Check owner, status, todos, blockers, merged commits, deployment, and remaining proof; skip work already completed elsewhere. For code, fetch and compare upstream with the dirty shared checkout, then coordinate safe integration. Keep checks bounded and avoid repeating them in rapid retries with no state change.
- Give overlapping files and schema generation one owner. Review each coherent task commit before integration through one integration owner; resolve conflicts with both diffs visible and preserve both intended behaviors. Existing live work need not move until its owner checkpoints it. In a dirty integration checkout, inspect staged paths and use a path-limited commit for owned files: ordinary git commit includes other owners' staged changes even after scoped git add.
- Independent builds may run concurrently in fixed per-target source, dependency and output directories under the configured Pipeline root; do not create per-task or per-commit worktrees for builds. Preserve ownership checks for shared mutable files, destructive maintenance and device activation; do not introduce a machine-wide build queue. Remove only an exact task-owned worktree after commits and required artifacts are integrated or preserved; never remove an active owner or deploy-source checkout.
- Never `git stash` (including `stash push`, `stash -u`, or `stash --keep-index`) to hide in-progress or other agents' working-tree files before a deploy, commit, rebase, or type-check. Leave concurrent edits in place. Commit or deploy only the files you own. If a dirty tree blocks a command, stop and coordinate; do not sweep the tree into `wip-unrelated-*` stashes.
- When the user explicitly directs an agent to commit the shared dirty worktree blindly, treat every tracked and untracked change currently present as intended shared work: stage and commit all of it together without filtering by ownership or reverting another agent's edits. This explicit instruction overrides the normal file-ownership restriction for that commit only; report the included paths and still resolve rebase conflicts without discarding either side.

## Delivery

- Summarize repository changes before committing.
- Commit feature and fix work with Conventional Commits.
- Split unrelated work into multiple focused commits.
- Push completed commits to the active branch after validation unless the user explicitly asks not to.

Update relevant durable documentation when feature behavior or architecture changes; include a diagram when it clarifies ownership, authorization or state transitions.
