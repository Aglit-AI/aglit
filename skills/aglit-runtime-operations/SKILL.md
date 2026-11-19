---
name: aglit-runtime-operations
description: Locate Aglit runtime state, adjust voice STT defaults, inspect learning proposals, or select a managed operations runbook.
---

Use this skill for work in the aglit-ai repository. Read [the task guidance](references/guidance.md) when this topic applies. Repository paths in that reference resolve from the aglit-ai repository root, not the skill directory. Keep universal shared-workspace rules in AGENTS.md in force.

Resolve the owning device and actual repository path before running commands. Follow [development environment identity](../../docs/agent-guidance/development-environment.md) for Agle’s current local `allen` environment and Git checkout. The older `/Users/admin/Projects/aglit-ai` guest path is historical. `C:/Users/User/Projects/aglit-ai` is a discovery hint for Eglit’s original Windows VM. Verify the current device registration and original physical host; neither checkout is a universal rollout target. Use the owning runtime’s audited tools and preserve account boundaries.

For employee task launches, manager follow-ups, todos or task approvals, use [runtime coordination](../aglit-runtime-coordination/SKILL.md). Those tool requirements apply only inside Aglit's runtime.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
