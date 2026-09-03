# Runtime generation request routing

The stable supervisor has one promoted-generation pointer. Every new HTTP, websocket, SDK, MCP,
task, stream, and input request follows that pointer. Already-proxied sockets may finish during
the fixed 60-second swap grace; after that grace the previous Electron tree is terminated.
Provider CLIs, MCP descendants, leftover work counters, and connected viewers do not keep
the old runtime alive. MCP clients keep using the stable supervisor endpoint, so their target
changes with the promoted pointer rather than with a generation-specific URL.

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
runtime changed; they continue against the promoted supervisor target.
