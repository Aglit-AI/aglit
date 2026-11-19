---
name: aglit-runtime-coordination
description: Operate or debug Aglit employee task launches, manager coordination, follow-ups, todos and task approvals through the Aglit runtime.
---

# Aglit runtime coordination

These instructions apply inside Aglit's authenticated employee runtime, or when implementing/debugging that runtime. They do not govern an ordinary Codex chat's bookkeeping. Use `p1_*` actions only when those tools are actually supplied by Aglit. Never invent tool calls or create a second task merely to satisfy instructions for another environment. The current user's authorization controls external messages, delegation and deployment.

Read [task and manager coordination](references/task-coordination.md) for launches, follow-ups, cancellation, audit and manager work. Read [peer approval configuration](references/peer-approvals.md) only when changing or diagnosing that boundary. For source implementation, preserve the code-owned prompt and authoritative dispatch path rather than injecting runtime instructions into user messages.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
