# Terminal generation WebRTC reconciliation

A failed or stopped runtime can retain historical WebRTC peer IDs after its
process exited. Its dead publisher cannot report peer closure, and the live
draining-owner reconciliation intentionally requires a reachable publisher.
Those retained IDs must not permanently prevent normal guarded retirement.

The supervisor now reconciles this terminal case through positive native
closure evidence. The target must be a packaged failed/stopped generation,
outside the active and rollback pointers, with a recorded PID that is absent.
The same read-only process, generation port and native reference checks used by
retirement must pass. A reused native PID, orphan helper, runtime-code reference,
unknown port owner or unhealthy active generation refuses reconciliation. The
active and target objects, pointers, PID and peer collection are rechecked after
the observations yield.

Only then does the supervisor durably retire the dead owner's signaling peer
metadata. This is an observed dead-owner reconciliation, not a viewer ACK. It
does not stop a process, delete a bundle/profile, change a task/approval, or mark
retirement complete. The existing normal reaper still separately enforces
provider/native I/O ownership, task leases, work pins, worker leases, network
connections, rollback preservation and final native closure before retirement.
Live draining publishers keep their existing authenticated signaling path.

```mermaid
sequenceDiagram
  participant Reaper as Normal non-forced reaper
  participant Native as Native process/port inspection
  participant Active as Current serving generation
  participant State as Supervisor durable state
  Reaper->>Native: Verify terminal owner PID and references absent
  Reaper->>Native: Verify retired ports closed or positively bound to replacement
  Reaper->>Active: Read-only health with recovery disabled
  Reaper->>Reaper: Recheck original objects, pointers, PID and peer collection
  Reaper->>State: Retire dead-owner signaling metadata
  Reaper->>Reaper: Continue existing independent task/provider/session guards
```

Native acceptance requires a signed controller-service artifact and a preserving
SDK adoption on the original device. Source compilation alone does not prove
the installed controller reconciled a particular retained generation.
