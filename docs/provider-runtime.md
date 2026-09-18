# Provider runtime configuration

Native provider adapters are the only employee invocation path. The Hermes and
LongHorizon runtime integrations have been removed; agent and session configuration
no longer expose a `harness` selector. Historical experiment reports remain under
`docs/benchmarks/` and do not describe supported runtime configuration.

Configure an employee using `providerSettings.chatProvider`, `chatModel`, and
`reasoningEffort`. Aglit Squad uses Codex. Its code-owned `runtime.models` policy in
`packages/aglit-workspace/src/model-config.ts` defines workspace defaults, manager
and individual-contributor defaults, and optional per-agent model overrides.
Explicit task and session selections retain precedence.

```mermaid
flowchart LR
  Workspace[Workspace model defaults] --> Policy[Resolve model policy]
  Role[Role and employee settings] --> Policy
  Explicit[Task and session overrides] --> Invocation[Native provider invocation]
  Policy --> Invocation
  Invocation --> Codex[Codex CLI]
  Codex --> MCP[Aglit MCP tools and exact schemas]
  MCP --> Proof[Existing todo proof and user reply validation]
```

The exact MCP action schemas, native Codex shell/patch guard, existing todo proof
validation, task ownership, and native provider continuation remain in place.
There are no separate manager/executor/auditor episodes or LongHorizon ledgers for
new invocations. This repository removal does not delete historical task records
or change deployed production runtimes.
