# Managed rollout continuity

Managed desktop rollout must preserve the stable supervisor listener and the currently active
generation until a replacement has passed main API, remote API, public alias, and desktop-capture
health gates.

```mermaid
sequenceDiagram
  participant Deploy as Managed deploy
  participant Guard as Host pressure guard
  participant Stable as Stable supervisor
  participant Active as Active generation
  participant Stage as Isolated staged app

  Deploy->>Guard: Request build/package work
  Guard-->>Deploy: Wait or refuse while serving VM is saturated
  Deploy->>Stage: Build, sign, and verify complete candidate
  Deploy->>Stable: Promote staged app
  Stable->>Stage: Atomically swap candidate into canonical path
  Stable->>Stage: Start candidate generation
  Stable->>Stage: Verify API, alias, and capture readiness
  Stable-->>Deploy: Commit active-generation pointer
  loop Until provider work finishes
    Stable->>Active: Read loopback drain status
    Active-->>Stable: Active provider invocation count
  end
  Stable->>Active: Stop only after provider count reaches zero
```

Operational invariants:

- UI/API-only fast rollouts do not restart an unchanged stable supervisor.
- Canonical macOS app replacement uses an atomic directory swap; the canonical path is never
  absent or populated by an in-place copy.
- Changed supervisor code may require a launchd handoff, but rollback keeps a complete previous
  app bundle available.
- A generation swap never terminates a live Codex/provider invocation. The retired generation
  remains routed and running until its runtime reports zero active provider invocations.
- The desktop publisher is not generation-scoped. Ordinary UI/API rotations preserve the same
  publisher process and Cloudflare track identity; it rotates only when the publisher-specific
  build fingerprint changes.
- Unreadable drain state is treated as unknown rather than idle for a bounded 30-minute safety
  window, with 15-second retries. A forced administrative reap remains an explicit override.
- Build children run at low priority with a bounded run/pause duty cycle. Pre-build load above
  0.75 per logical CPU waits rather than competing with a serving canary runtime.
- Managed UI builds allow 20 minutes by default so governor pause time cannot turn a protected,
  throttled build into an avoidable eight-minute timeout.
- Canary continuity validation samples the stable `/health` listener throughout build and
  promotion; deploy completion alone is not continuity proof.
