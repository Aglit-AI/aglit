# Provider dispatch resource guard

Provider dispatch performs a host resource-pressure check at the start of
`ChatOrchestratorService.startInvocation`, before an adapter or model-proxy request is launched.
The check is shared by every provider that uses the orchestrator.

```mermaid
sequenceDiagram
  participant Caller
  participant Orchestrator as ChatOrchestratorService
  participant Guard as ProviderDispatchResourceGuard
  participant Metrics as ComputerMetricsService
  participant Adapter as Provider adapter

  Caller->>Orchestrator: startInvocation(request)
  Orchestrator->>Guard: evaluate()
  Guard->>Metrics: getMetrics()
  Metrics-->>Guard: CPU/core/memory snapshot
  Guard-->>Orchestrator: warn/block decision
  alt mode=block and host pressured
    Orchestrator-->>Caller: throw before dispatch
  else warning or healthy
    Orchestrator->>Adapter: start invocation
  end
```

## Modes

Set `AGLIT_PROVIDER_DISPATCH_RESOURCE_GUARD_MODE` to one of:

- `warn` (default): log resource pressure and continue dispatch.
- `block`: log and reject dispatch before the provider adapter starts.
- `off`: do not alert or block.

The default remains `warn` so metric sampling cannot prevent chat completion. Operators can
enable `block` only for hosts where rejecting new work is preferable to dispatching into a
known-saturated runtime.

## Pressure thresholds

The guard reports pressure when either condition is true:

1. System CPU is at least 95% and at least 90% of logical cores are each at least 90%.
2. Memory usage is at least 95%.

Thresholds can be overridden with:

| Environment variable | Default |
| --- | ---: |
| `AGLIT_PROVIDER_DISPATCH_SYSTEM_CPU_PERCENT` | `95` |
| `AGLIT_PROVIDER_DISPATCH_CPU_CORE_PERCENT` | `90` |
| `AGLIT_PROVIDER_DISPATCH_CPU_CORE_RATIO` | `0.9` |
| `AGLIT_PROVIDER_DISPATCH_MEMORY_PERCENT` | `95` |

CPU requires both system-wide and per-core saturation to avoid false positives from a single hot
core. Memory pressure is independently sufficient.

## Operational evidence

Warning logs use the `[ProviderDispatchResourceGuard]` prefix and include the sampled CPU,
saturated-core count, memory percentage, guard mode, session ID, and provider. This makes a
generation-proxy failure directly correlatable with host pressure while preserving the original
session and provider dispatch records.

For a non-disruptive runtime smoke, temporarily force warning thresholds low while keeping the mode
at `warn`, dispatch a message through an existing real agent/session, and verify both:

1. the guard warning is emitted for that session; and
2. the same session persists a user turn and a completed assistant turn.

Restore the environment after the smoke.
