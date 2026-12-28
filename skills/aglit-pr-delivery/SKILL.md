---
name: aglit-pr-delivery
description: Review and integrate an Aglit task PR with focused evidence and existing repository protections.
---

Default to one self-contained proof comment per coherent change, with actual media and results. Todo proof is captured automatically when you mark a todo done; reuse those saved captures here and upload them yourself with the browser or GitHub tools. Keep it concise, link the real owning task/chat ID, and use a small Before/After image table with recordings and results outside the cells. The overview may stay short and link to those comments; no shared table or duplicate media is required. Re-read current guidance on resumption. A push is only a checkpoint: upload useful partial captures during validation, then inspect the published attachments and link the exact proof comment before claiming delivery. Missing required media or actual acceptance stays unfinished; local paths and text claims are not proof.

# Aglit PR delivery

Follow the current [Agentic Dev Swarm Setup](../agentic-dev-swarm/SKILL.md): author on canonical Agle `dev-swarm`, push regularly and add code-linked before/after UI evidence directly to the current open dev-swarm-to-master PR (discover it on GitHub before posting). Do not create per-feature branches/PRs or proof/status documents. Keep work in the existing task and rolling PR. Reuse the existing checkout and shared dev-swarm branch; create a worktree only when explicitly requested. Inspect the current base and remote state, preserve other owners’ edits and avoid rewriting shared history. Follow AGENTS.md and the relevant validation skill. Verify author identity and authenticated push authority; never transfer credentials.

Publish coherent owned changes with focused checks and original evidence. Managers own review assignments. Author self-review is allowed and a separate reviewer is optional unless repository protections require one. Review the current diff, relevant behavior, access boundaries, checks and product evidence; record the checked commit, verdict and concrete remaining findings in the task or PR. Renew relevant checks and review after changes. Ordinary review steps need no separate task, evidence transfer, receiving task or acknowledgment gate.

Before merging dev-swarm into master, including focused and urgent PRs, follow [required device-owned CI](../../docs/agent-guidance/shared-checkout-concurrency.md#required-ci-before-merging-dev-swarm). Run merge-guards and verify-merge-tree --wait against the current base and exact proposed merge. Record passing results and SHAs in the PR, stop on incomplete or failed checks, and repeat when either SHA changes.

When Allen asks to merge, carry the requested changes through the normal PR path to master and verify their presence on origin/master. Use a focused PR when dev-swarm includes unrelated work. If GitHub blocks the merge, report the exact failing check or protection and the PR link. A push to dev-swarm is an intermediate checkpoint.

Merge through the authorized normal path when required protections pass, then verify the remote result. Registered [package Pipelines](../../docs/agent-guidance/package-pipelines.md#production-delivery-after-merge) handle normal production delivery of relevant master changes under existing gates; do not start a parallel manual deploy. When reporting release status, check the live run's source and actual production/store outcome. Keep implementation, validation, merge, deployment and actual product acceptance distinct when relevant. Missing access or check evidence remains an explicit gap; it grants no permission to bypass a gate. A merge does not authorize a separate manual deployment, gate changes or external messages. Preserve user pauses and release holds.

Use [PR evidence](../aglit-pr-template/SKILL.md) for a concise description and [deployment guidance](../aglit-deploy-device-identity/SKILL.md) only for an authorized release. Link original accessible evidence rather than copying transcripts or creating report tasks. Follow general Aglit conventions and regularly improve skills from verified lessons. Keep independent work moving when a dependency is blocked.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check memories (kept on our computers)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
