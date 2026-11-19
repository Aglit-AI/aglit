---
name: aglit-product-architecture
description: Change Aglit product architecture, authorization, API contracts, tool presentation metadata, or custom-tool execution and proof.
---

Use this skill for work in the aglit-ai repository. Read [the task guidance](references/guidance.md) when this topic applies. Repository paths in that reference resolve from the aglit-ai repository root, not the skill directory. Keep universal shared-workspace rules in AGENTS.md in force.

Before selecting a checkout or SSH target, follow [development environment identity](../../docs/agent-guidance/development-environment.md). Agle currently runs locally as `allen` on `Agle-2.local`, with Git source at `/Users/allen/Projects/monorepo`; the older `/Users/admin` managed-guest path is historical. Verify the current shell and device registration rather than SSHing to the old guest by default.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
