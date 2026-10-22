# Original host capacity failure telemetry

The original Agle host watcher emits one bounded
`aglit-original-host-capacity-failure-v1` record when its existing guard stops
owned work. It records the fixed reason, elapsed watch time, accepted frame count,
last source-frame and receive gaps, current frame and receive ages, current and
largest observed reader-check delays, last measured free bytes and
required reserve.
Durations are rounded milliseconds clamped to one day; unavailable values are
`null`. Timing intervals use the monotonic clock; frame age retains the existing
host/guest wall-clock comparison. The error callback also receives these numeric
fields as `capacityDiagnostics`.

The watcher signals the original owned work before writing this best-effort log.
The record contains no nonce, host key, path, configuration, credential or provider
response. It creates no collector, file, timer or report contract. Healthy samples
produce no new output. A large current `checkDelayMs` is evidence that the watcher
could not check on schedule; `maxCheckDelayMs` also includes earlier delays.
Fresh checks with an aging receive timestamp instead show missing delivery.
These values alone cannot distinguish a paused remote
sampler from a transport stall, or prove the cause of memory pressure.

Sampling and frame validation run in a private worker thread, independently of
the runner's synchronous Git, signature and custody operations. Its self-contained
source also runs in the bundled public Desktop. The worker holds the same pinned
SSH connection and validates the original nonce, disk identity and private host
key file. Caller configuration binding is still checked in the caller. Readiness
requires a real streamed frame; closing waits for both SSH closure and worker
exit. A worker error or missing closure fails closed. Timing diagnostics now
describe the monitor thread; a blocked caller cannot turn fresh buffered samples
into a false stale-frame failure.

Sampling remains once per second, with the same five-second stale limit,
two-second future limit, original-host/disk/key binding and disk reserve. An
unavailable observation remains a stop; telemetry never authorizes a retry or
changes native work, traffic, VM allocation or configuration.
