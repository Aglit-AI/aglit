---
name: completion-proof
description: Choose and inspect matching todo completion proof for phone viewing; use versioned guidance and small real-task experiments to improve skills.
---

# Completion proof

Mark verified work done as you go with a short outcome caption and matching evidence; leave unfinished or unverified work open. Files are appropriate for reading or review. For a visible bug fix, inspect the actual finished product and attach a focused real screenshot or short recording with identifying context. For PR publication, attach the live PR link and readable title, number and current status; that proves publication, not feature acceptance. Preserve access to the original artifact. Inspect the delivered preview at phone size.

Choose proof for the todo's claimed outcome, not the last tool used. A source-file read does not demonstrate an implemented UI; a verification note does not demonstrate passing checks; a manifest alone does not demonstrate a digest match. Attach the actual behavior or check result, and keep the caption within what it establishes.

Use [phone-focused v2](references/proof-guidance-v2-phone.md) for proof selection. Keep [minimal v1](references/proof-guidance-v1-minimal.md) as the comparison baseline. The [six real-chat results](references/proof-experiment-2026-10-09.md) are provisional: live feature-fix and physical-phone acceptance remain untested. Check the completion tool result; a queued request or failed renderer does not complete the todo. Use supported proof.filePath, proof.assetUri or a successful source proof.toolExecutionId. A newly written completion receipt is not proof of a fix or file inspection.

Agents should evolve relevant skills when authorized work reveals recurring friction. Read the [small experiment protocol](references/skill-experiments.md), preserve tested versions, compare one small candidate on real tasks and inspect persisted outcomes and delivered evidence. Promote only the smallest supported improvement. Standups should surface a useful task lesson or recurring skill problem and route a bounded improvement through the existing authorized owner. Do not require experiments for routine completion or turn standups into experiment wait loops. Skill improvements do not expand deployment, messaging, account or tool permissions.

The [recent saved-proof audit](references/proof-audit-2026-10-09-evening.md) motivates [outcome-first v3](references/proof-guidance-v3-outcome.md). V3 is a candidate for the next authorized real-task comparison; it has not passed a new agent trial or physical-phone acceptance.

The [short hint variants](references/proof-hints-v4-short.md) and [rapid-fire results](references/proof-experiment-2026-10-09-rapidfire.md) preserve outcome, counterfactual, caption and phone prompts. Reading trials exposed previews that omit the passage supporting the answer; the original file alone does not make that answer visible on mobile. No variant is a measured winner.

For UI state changes, inspect [UI hints v5](references/proof-hints-v5-ui.md) and the [real UI comparisons](references/proof-experiment-2026-10-09-ui.md). “Focus the screenshot” alone produced a header-only crop that removed the outcome. Keep the changed component and its title visible; use a tightly cropped before/after pair when the transition would otherwise be ambiguous, then inspect at about 390px wide. E1 produced the best saved modal proof in this round; feature-fix and physical-phone acceptance remain untested. Preserve original captures.
