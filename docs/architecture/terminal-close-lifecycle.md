# Terminal close lifecycle

`TerminalService.closeTerminal` closes the terminal identified by its terminal/window ID. The conversation session ID scopes the terminal but is not the terminal identity. A missing local terminal is not proof of cleanup. If the owning runtime cannot be reached, close returns an unverified error naming the terminal ID.

Native terminals must not initialize or replenish the container warm pool during close: they never consumed a warm container. Container-backed terminals retain their existing release/destroy and pool replenishment path.

```mermaid
flowchart TD
  A[Close terminal by window ID] --> B{Pending operations?}
  B -->|Yes| C[Reject close until operations finish]
  B -->|No| D[Stop process and PTY; notify subscribers]
  D --> E{Container-backed?}
  E -->|Yes| F[Release or destroy container resources]
  F --> G[Replenish pool when a container was destroyed]
  E -->|No| H[Clean local sandbox and persist final terminal state]
  G --> H
  H --> I[Persist ended stream and unregister terminal]
```

Validation uses a real existing agent/session through the typed localhost SDK: open a native terminal, run a harmless command, close it, then list and repeat close. With container prewarming enabled and Podman unavailable, native close must finish before the tool soft timeout, disappear from the active terminal list, preserve its ended stream, and identify the terminal correctly on repeat close.

Explicit terminal actions retain their runtime owner across a generation swap while
the provider remains active. Existing metadata records the owner PID; canonical
FileStorageManager supervisor state supplies its port. The authenticated HTTP tool
boundary forwards the original request and credentials to that owner, which repeats
scope checks. No new HTTP route or alternate credential is introduced. Unknown
parameters are rejected before forwarding; a dispatched mutation is never retried
automatically after a transport error.

Native terminal creation verifies owner metadata publication before returning its ID.
Private terminals deliberately do not persist that metadata and are outside this
handoff guarantee. Keeping idle terminal-owning generations alive after provider exit
and merging historical terminal lists are separate lifecycle concerns.
