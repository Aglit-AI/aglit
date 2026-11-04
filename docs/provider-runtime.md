# Provider runtime configuration

Current workflow and tool replacements: [runtime tools and chat continuity](agent-guidance/current-runtime-tools.md). Common follow-up discovery and reuse guidance is composed by `runtime-api/provider/prompt`; platform adapters expose the available tools.

Native provider adapters are the only employee invocation path. The Hermes and
LongHorizon runtime integrations have been removed; agent and session configuration
no longer expose a `harness` selector.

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


## Complete human input delivery

Codex noninteractive invocations use the native app-server protocol. Human follow-ups
travel through native `turn/steer` or `turn/start` user input, independently of MCP
tool results and `functions.exec` script output. Scripts can shorten their own printed
output without shortening the human input delivered to the model.

The durable pending-input store retains each human message until native
`item/completed` confirms its client ID and complete text. Resume reconciles native
history before replaying pending input, covering a crash after provider acceptance
and before local acknowledgement. Pending human input skips stale tool effects;
that tool response contains runtime coordination only. Agent coordination retains
its existing tool channel.

Oversized persisted user entries use a digest-addressed full-content sidecar and a
bounded timeline index. Readers hydrate and verify the sidecar and message identity;
missing or corrupt full content is an error, never a shortened recovered message.
Pending-input records also carry content integrity checks. Provider prompt adapters
preserve the submitted text rather than heuristically shortening it.

Native app-server startup lists and verifies the runtime-owned tool guard, trusts
only its exact current hash through the supported configuration API, then verifies
that guard is enabled and trusted before starting a thread. There is no global
hook-trust bypass.

```mermaid
sequenceDiagram
  participant Human
  participant Queue as Durable input store
  participant Runtime as Native Codex invocation
  participant Provider as Codex app-server
  Human->>Queue: Full text + client ID + integrity check
  Queue->>Runtime: Pending complete human input
  Runtime->>Provider: turn/steer or turn/start user input
  Provider-->>Runtime: item/completed(client ID, complete text)
  Runtime->>Queue: Acknowledge exact content
  Note over Queue,Provider: Resume checks native history before replay
```
