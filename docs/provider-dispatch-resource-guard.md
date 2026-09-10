# Provider dispatch resource guard

## Email debug log retention

The email relay's diagnostic append path now uses the existing in-place log
rotation at 8 MiB. Normal rotation keeps one backup; an already oversized file
above 32 MiB is truncated without making another large copy. Email routing stays
independent of logging failures. This covers `email-relay-debug.log`, not session
records or email contents used by tasks.

On September 9, Milly's live log measured 3,504,668,010 bytes. A bounded tail
contained repeated inbound-session resolution diagnostics, confirming ongoing
growth in an unbounded debug log. A focused regression verifies oversized-file
recovery and preservation of the next diagnostic record. Fleet runtime validation
and deployment of this correction remain pending; this is not evidence that all
memory or storage leaks are resolved.

Provider dispatch performs a host resource-pressure check at the start of
`ChatOrchestratorService.startInvocation`, before an adapter or model-proxy request is launched.
The check is shared by every provider that uses the orchestrator.

macOS memory utilization uses the asynchronous `vm_stat` available-memory estimate,
including reclaimable pages. Before that sample arrives, after it expires, or when
the probe fails, memory utilization is unknown (`null`), not `1 - os.freemem()`.
The latter excludes reclaimable memory and caused false 97–99% warnings during
runtime refreshes. Unknown samples do not trigger memory warnings or admission
blocks. CPU utilization and per-core saturation remain separate measurements.

Local runtime validation on 2026-09-08 used `p1_system computer_metrics` through
the existing SDK supervisor: the initial sample returned null memory values and
the refreshed sample returned 65% used memory, 17.4% system CPU and zero saturated
cores. Evidence: `/tmp/agle-memory-fixed-metrics.json` and
`/tmp/agle-memory-fixed-metrics-warm3.json`. This is local evidence; production
requires the subsequent managed rollout.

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

### Build scheduling on interactive devices

The managed/public deployment lease wrapper lowers its own process priority to the platform's below-normal class before spawning the deployment command. Build descendants inherit that priority; an already lower priority is preserved. This keeps CPU-heavy bundling subordinate to interactive browser, desktop-control, and app processes without altering rollout ownership or the existing per-family leases. Unsupported priority changes are reported and do not masquerade as successful throttling.

A September9 real validation spike overlapped a Vite production build (about2.5GiB RSS and several CPU cores) with Metro bundling. Browser inspection timed out during the overlap, then the build exited and Metro returned idle. A focused real-process wrapper probe verifies inherited priority and lease cleanup. This scheduling change does not cap memory or prove that every reported leak is fixed; avoid overlapping heavy builds and initial mobile bundles during visual validation.
