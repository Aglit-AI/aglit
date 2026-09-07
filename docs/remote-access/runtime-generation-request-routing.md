# Runtime generation request routing

The stable supervisor has one promoted-generation pointer. Every new HTTP, websocket, SDK, MCP,
task, stream, and input request follows that pointer. The 60-second swap grace is a minimum,
not permission to stop a generation that still owns a live native provider. Detached providers
still have stdio pipes owned by that generation and MCP descendants using its bundle. Retirement
now consults the existing durable provider ownership registry and waits for those native PIDs
to exit, including pending approval waits. No new ownership store or routing layer is introduced.

MCP clients keep using the stable supervisor endpoint, so subsequent calls use the promoted
runtime. An already-dispatched call remains with its original handler until it resolves; it
cannot be moved or replayed mid-execution merely by changing the routing pointer.

```mermaid
flowchart TD
  R[Authenticated request reaches stable supervisor] --> A[Route to promoted generation]
  A --> CA[Per-generation admission accounting]
  CA --> H[Generation handler]
```

Short-request admission is tracked by a unique request id with the target generation id, method,
path, and start time. Capacity is isolated per generation so a retired generation cannot consume
the promoted generation's request budget. Loopback supervisor status exposes these records for
diagnosis; the public health surface does not expose them.

`request_clarification` and `respond_to_user` are durable user-input handoffs. Once their visible
message and waiting state are persisted, a later user reply resumes through the promoted
generation and persisted session lifecycle. In-flight MCP/SDK calls are not failed because the
runtime changed; their owning handler must remain alive until it returns. Subsequent calls
use the promoted supervisor target.

The retirement guard has five focused regression checks. A real managed handoff preserving the
same native PID and an outstanding MCP approval has not yet been validated; this change must
not be claimed as deployment-verified from the supporting checks alone.
