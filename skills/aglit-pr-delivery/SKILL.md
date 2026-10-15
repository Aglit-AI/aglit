---
name: aglit-pr-delivery
description: Review and integrate an Aglit task PR with focused evidence and existing repository protections.
---

# Aglit PR delivery

Keep work in the existing task and PR. Use an isolated owned branch/worktree, inspect the current base and remote state, preserve other owners’ edits and avoid rewriting shared history. Follow AGENTS.md and the relevant validation skill. Verify author identity and authenticated push authority; never transfer credentials.

Publish coherent owned changes with focused checks and original evidence. Managers own review assignments. Author self-review is allowed and a separate reviewer is optional unless repository protections require one. Review the current diff, relevant behavior, access boundaries, checks and product evidence; record the checked commit, verdict and concrete remaining findings in the task or PR. Renew relevant checks and review after changes. Ordinary review steps need no separate task, evidence transfer, receiving task or acknowledgment gate.

Merge through the authorized normal path when required protections pass, then verify the remote result. Keep implementation, validation, merge, deployment and actual product acceptance distinct when relevant. Missing access or check evidence remains an explicit gap; it grants no permission to bypass a gate. A merge does not authorize deployment or external messages. Preserve user pauses and release holds.

Use [PR evidence](../aglit-pr-template/SKILL.md) for a concise description and [deployment guidance](../aglit-deploy-device-identity/SKILL.md) only for an authorized release. Link original accessible evidence rather than copying transcripts or creating report tasks. Follow general Aglit conventions and regularly improve skills from verified lessons. Keep independent work moving when a dependency is blocked.
