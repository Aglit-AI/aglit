---
name: employee-email-setup
description: Set up or recover an employee's Google mailbox OAuth, group sender address, and email tools; verify real sending and reply routing.
---

Read the shared [employee email setup guidance](../../packages/root-workspace/skills/employee-email-setup/SKILL.md). It is the canonical instruction body also exported by root-workspace to employees. Repository paths resolve from the repository root. Preserve AGENTS.md and the user's current authorization.

For Gmail Send-as setup performed by the Aglit workspace for an existing Google Group, including other teams' external domains and consumer Gmail, also read the Aglit-only [Google Group email sender](../google-group-email-sender/SKILL.md). Keep that specialized skill in Aglit's catalog; do not distribute it to the team being onboarded.
## Browser draft recovery

When a connected mailbox cannot populate a draft, inspect the exact failed child-tool receipt and current browser action schema before repeating OAuth. A rejected browser input is a connector contract failure, not proof of expired mailbox consent. Keep the original recipient, subject, tab and send/draft intent. Use supported click/type/key actions, verify the visible body and links, and do not replay an uncertain send. Repair the owning connector in an isolated source worktree; use the authorized release path for installed code. A manually repaired draft proves that draft only, not automatic connector readiness or delivery.

Gmail enforces Trusted Types: use the supported canonical browser path and safe DOM construction for rich drafts, never a permissive Trusted Types policy. Read back the actual body and each expected href; plaintext insertion is not rich-body success. Leave a failed rich draft unsent instead of flattening links. A direct component probe is separate from installed connector acceptance.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
