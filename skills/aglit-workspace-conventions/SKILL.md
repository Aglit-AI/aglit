---
name: aglit-workspace-conventions
description: Reuse Aglit checkouts, manage source ownership and integration, or place generated artifacts.
---

# Workspace conventions

Apply AGENTS.md's shared safety and ownership rules. Reuse the existing checkout by default. Use this skill when editing or integrating source; read only the relevant detail:

- [Git ownership and integration](references/git-ownership.md): concurrent edits, resumption, commits and review.
- [Optional sparse worktrees and dependencies](references/sparse-worktrees.md): only for a worktree explicitly requested by the user.
- [Artifact placement and repository layout](references/artifacts.md): captures, generated outputs and reusable scripts.

Reuse an existing checkout and task branch. Create a Git worktree only when the user explicitly requests one; task startup, coding, reviews and builds do not imply that request. Coordinate overlapping edits and keep active owners' work in place. Scope searches to the owned source paths. Nested `task-worktrees/` is ignored to keep duplicate source out of ordinary discovery; never use `rg --no-ignore` or enumerate every checkout to find one task's source.

For stale Git metadata, `git worktree prune --dry-run --verbose` previews missing registrations across this repository's registered locations; ordinary `git worktree prune --verbose` prunes them without deleting checkouts or branches. Preserve locks and the default expiry. Existing checkout removal uses the guarded computer-cleanup skill, never a recursive folder deletion.

For source implementation/review/refactoring, apply [karpathy-guidelines](../karpathy-guidelines/SKILL.md). For UI creation or redesign, apply [frontend-design](../frontend-design/SKILL.md). Keep these conditional workflows out of unrelated operational tasks.
