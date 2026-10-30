---
name: aglit-workspace-conventions
description: Manage Aglit source ownership, shared-checkout integration and generated artifact placement.
---

# Workspace conventions

Apply AGENTS.md's shared safety and ownership rules. Reuse the existing checkout by default. Use this skill when editing or integrating source; read only the relevant detail:

- [Git ownership and integration](references/git-ownership.md): concurrent edits, resumption, commits and review.
- [Artifact placement and repository layout](references/artifacts.md): captures, generated outputs and reusable scripts.

Coordinate ownership of overlapping files before editing. Do not switch or reset a shared checkout to prepare a task, and do not create a worktree or dependency installation as a routine task step. Scope searches to the owned source paths; never enumerate legacy checkouts to find one task's source.

For stale Git metadata, `git worktree prune --dry-run --verbose` previews missing registrations across this repository's registered locations; ordinary `git worktree prune --verbose` prunes them without deleting checkouts or branches. Preserve locks and the default expiry. Existing checkout removal uses the guarded computer-cleanup skill, never a recursive folder deletion.

For source implementation/review/refactoring, apply [karpathy-guidelines](../karpathy-guidelines/SKILL.md). For UI creation or redesign, apply [frontend-design](../frontend-design/SKILL.md). Keep these conditional workflows out of unrelated operational tasks.
