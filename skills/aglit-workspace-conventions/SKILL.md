---
name: aglit-workspace-conventions
description: Reuse Aglit checkouts, manage source ownership and integration, or place generated artifacts.
---

# Workspace conventions

Apply AGENTS.md's shared safety and ownership rules. Author `Aglit-AI/monorepo` changes in Agle's verified shared `/Users/allen/Projects/monorepo` checkout, even when the agent runs elsewhere. An unavailable authorized connection is a blocker, not permission to edit the caller's local checkout. Use this skill when editing or integrating source; read only the relevant detail:

- [Git ownership and integration](references/git-ownership.md): branch synchronization, dirty-checkout reconciliation, concurrent edits and review.
- [Optional sparse worktrees and dependencies](references/sparse-worktrees.md): only for a worktree explicitly requested by the user.
- [Artifact placement and repository layout](references/artifacts.md): captures, generated outputs and reusable scripts.

Reuse the canonical Agle checkout and its active branch; do not switch it underneath another owner. Other devices retain their authorized build and validation roles, not independent source-authoring roles. Preserve existing work elsewhere until its owner coordinates integration. Create a Git worktree only when the user explicitly requests one; task startup, coding, reviews and builds do not imply that request. Coordinate overlapping edits and keep active owners' work in place. Scope searches to the owned source paths. Nested `task-worktrees/` is ignored to keep duplicate source out of ordinary discovery; never use `rg --no-ignore` or enumerate every checkout to find one task's source.

Keep every device's `dev-swarm` revision in sync with `origin/dev-swarm`. Fetch and compare commit IDs at task start, before integration, and before using a device for a build or QA that follows `dev-swarm`. Fast-forward existing checkouts when it is safe. Refresh runner projections through their existing workflow and verify the selected SHA. If local changes block a fast-forward or the branch has diverged, preserve the edits, report the mismatch and coordinate reconciliation with the owners before using that checkout as the current `dev-swarm` baseline. Explicitly pinned release and QA revisions retain their own provenance.

For stale Git metadata, `git worktree prune --dry-run --verbose` previews missing registrations across this repository's registered locations; ordinary `git worktree prune --verbose` prunes them without deleting checkouts or branches. Preserve locks and the default expiry. Existing checkout removal uses the guarded computer-cleanup skill, never a recursive folder deletion.

For source implementation/review/refactoring, apply [karpathy-guidelines](../karpathy-guidelines/SKILL.md). For UI creation or redesign, apply [frontend-design](../frontend-design/SKILL.md). Keep these conditional workflows out of unrelated operational tasks.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
