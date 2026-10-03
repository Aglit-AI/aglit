# Shared root-workspace guidance

`aglit-workspace` is the Aglit team package: company identity, Squad/Demo roster, device assignments, accounts, agents, tasks and release guidance. It is not the global root-agent definition. `default-workspace` is the separate default/root-agent package; the runtime root is loaded from `services/agent/system/root-agent.ts`. The workspace loader's fallback slug `aglit-workspace` is a missing-metadata fallback, not a grant of global inheritance.

General source was nevertheless coupled to the team package. This first stage extracts shared coding task context/worktree guidance, manager delivery/oversight and device resource guidance into the dependency-free `@aglit-ai/root-workspace` package. Existing Aglit definitions compose those values while retaining their IDs, assignment, content, company/roster/accounts and Aglit-specific procedures. The runtime manager-role module imports its unchanged shared text from the same base. Device resource handling remains in the existing employee_device_recovery skill; no reporting checkpoint or new skill is added.

```mermaid
flowchart LR
  R[root-workspace shared source] --> A[Aglit team prompt and skill definitions]
  A --> M[Aglit manifest resources]
  M --> E[Existing defaults JSON export]
  R --> P[Existing runtime manager role injection]
  D[Default root-agent package] --> I[Existing agent inheritance]
  E --> I
  P --> I
```

The shared package is a source base, not a newly installed workspace identity or a new memory system. It has no agents, roster, accounts, device identities or live-state writes. No broad migration or global skill assignment occurs. Additional workspace adoption remains a separate stage requiring deliberate loader/assignment validation; the default-workspace manifest still has its existing skill inventory.

Saved-agent behavior stays unchanged. Ordinary saved agents retain their records; inheritance gives a nonempty explicit child systemPrompt precedence, otherwise combining the base prompt with child extendedSystemPrompt. Child provider/security settings override corresponding base fields. Managed team agents are different: the code-owned managed definition remains authoritative, while mergeManagedAgentWithPersistedState preserves its existing narrow remote-access/public-chat fields. This change neither expands nor shrinks that override contract or edits saved records.

Focused source tests compare the entire composed Aglit manifest with merged PR103 at 681c58afe592b78db239a7f73f6fde1957b31a37, exercise manager custom objectives/role boundaries/idempotency, native ESM/CommonJS loading and workspace dependency-lock agreement. The existing exporter materialization/parity test uses the composed manifest. No install, full build, installed-runtime adoption or live saved-agent migration is claimed. Normal dependency linking/packaged-runtime resolution and any broader shared-default adoption remain release/follow-up gates.
