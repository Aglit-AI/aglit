# Socket metrics collection

`ComputerMetricsService` refreshes OS probes asynchronously. Initial socket
counts remain `null` until a probe completes; repeated requests share a pending
refresh rather than starting duplicate probes. Explicit `computer_metrics` calls
await that existing bounded refresh, as task admission already does. UI reads
remain nonblocking.

On macOS, the collector probes the supervisor and generation TCP ports with
`lsof -nP` and multiple `-iTCP:<port>` selectors. An unused selector can cause
exit code 1 even when other selectors produce valid socket rows. Preserve that
output only when the exit code is numeric `1`, there is no signal or killed
process, stdout and stderr are strings, and stderr is empty after trimming.
Empty accepted stdout means zero occupied sockets, not unknown occupancy.

Timeouts, signals, missing executables, diagnostic stderr, other exit codes,
and malformed error payloads are not accepted as successful measurements.
The collector tries `/usr/sbin/lsof` first and `/usr/bin/lsof` only after a
nonrecoverable first-probe failure. If both fail, both counts remain `null`.
Each executable keeps the existing 1500 ms timeout and SIGKILL limit.

```mermaid
flowchart TD
  Refresh[Background refresh] --> Platform{Windows?}
  Platform -->|Yes| Unknown[Unknown socket counts]
  Platform -->|No| Primary[Probe /usr/sbin/lsof]
  Primary --> PrimaryResult{Success or clean exit 1?}
  PrimaryResult -->|Yes| Parse[Parse accepted stdout]
  PrimaryResult -->|No| Fallback[Probe /usr/bin/lsof]
  Fallback --> FallbackResult{Success or clean exit 1?}
  FallbackResult -->|Yes| Parse
  FallbackResult -->|No| Unknown
  Parse --> Counts[Publish occupied socket counts]
```

Counts include local inbound connection rows for the supervisor and generation
ports. Listening rows and reverse peer-side connections do not count.
Windows socket occupancy remains unsupported and returns `null`; a Windows
tool invocation cannot prove the macOS partial-output recovery.

## Validation

Use the actual `computer_metrics` tool on macOS after its background refresh,
plus the authenticated `console.aglit.app` product surface. Retain the tool result
and an inspected session-scoped screenshot showing populated metrics. Initial
null values are not proof of a failed probe; Windows does not implement this
socket probe.

The recovery investigation reproduced exit code 1 with 19 real socket rows and
empty stderr using the collector's configured ports. The selected local dev generation subsequently returned real socket counts
through `computer_metrics`. Rendered preview and production validation remain
separate acceptance gates.
