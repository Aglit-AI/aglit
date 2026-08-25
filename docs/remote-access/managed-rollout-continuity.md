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
  Stable->>Active: Keep connected WebRTC session routes pinned
  loop Until provider work and desktop peers finish
    Stable->>Active: Read loopback drain status
    Active-->>Stable: Active provider/task/tool work
    Active-->>Stable: Renderer reports WebRTC peer state
  end
  Stable->>Active: Stop only after work drains and peers migrate/disconnect
```

Operational invariants:

- UI/API-only fast rollouts do not restart an unchanged stable supervisor.
- Canonical macOS app replacement uses an atomic directory swap; the canonical path is never
  absent or populated by an in-place copy.
- Every managed macOS promotion derives TCC code requirements from the team-signed staged bundle,
  grants Screen Recording and Audio Capture to the app, capture helper, and renderer helper, and
  grants Accessibility and event-posting control only to the capture/input helper. The deploy
  verifies those exact code requirements before promotion so upgrades do not reopen approval UI.
- Input Monitoring is intentionally not granted on macOS: the helper posts remote input and does
  not install an event tap or read local input. If that behavior changes, the managed permission
  contract and its least-privilege tests must change together.
- Windows has no TCC-equivalent approval store. Its deploy-time input/capture boundary is the
  interactive desktop: the canonical app must run as the runtime user in active console session 1
  with the highest interactive task principal, never in SSH/service session 0.
- Changed supervisor code may require a launchd handoff, but rollback keeps a complete previous
  app bundle available. A handoff is successful only when the relaunched controller reports the
  requested active generation (not merely any active generation), the expected supervisor build
  fingerprint, healthy main and remote APIs, and durable desktop-capture readiness.
- A promotion response may be interrupted by the intentional supervisor handoff after the commit.
  The deploy treats that transport loss as recoverable only after independently proving the exact
  requested generation and controller fingerprint, rechecking the stable public alias, and
  persisting the recovered generation path. Stale stdout and a healthy prior generation never
  count as promotion success.
- A generation swap never terminates a live Codex/provider invocation. The retired generation
  remains routed and running until its runtime reports zero active provider invocations and its
  captured process tree contains no provider CLI, MCP bridge, or provider-owned tool descendant.
  Process-tree residency is a fail-closed backstop for stale or incomplete drain telemetry.
- Provider startup applies the immutable terminal-security snapshot persisted in the session
  before consulting mutable profile storage. Legacy sessions without a snapshot may resolve their
  referenced profile, but a current session must not block launch on profile-store initialization
  or inherit a profile mutation made after the session boundary was captured.
- Codex native repository search is a capability-selected optimization. It is enabled only when
  the authorized workspace, `p1_file` search permission, and an executable `rg` binary are all
  present. A packaged runtime without `rg` keeps native search disabled and uses the normal MCP
  file-search path; config generation must never request a native hook that session preparation
  could not materialize.
- A connected desktop WebRTC session pins its signaling routes to the generation that owns its
  renderer peer. Promotion marks that generation as awaiting replacement and the reaper preserves
  it while the peer remains connected; a replacement connection moves the route pin atomically,
  and a disconnected owner becomes eligible for ordinary drain cleanup.
- A transient WebRTC `disconnected` state does not release that pin. The renderer keeps ownership
  through its ICE recovery grace and reports disconnection only when the grace expires; stale
  capture-track callbacks are ignored when a replacement host already owns the session.
- Post-promotion verification failure rolls the active pointer back to the still-running previous
  generation before the failed candidate is terminated. The same peer pins remain valid, so
  rollback does not require the viewer to renegotiate through a process that has already exited.
- The desktop publisher is not generation-scoped. Ordinary UI/API rotations preserve the same
  publisher process and Cloudflare track identity; it rotates only when the publisher-specific
  build fingerprint changes.
- Unreadable drain state is treated as unknown rather than idle for a bounded 30-minute safety
  window, with 15-second retries. A forced administrative reap remains an explicit override.
- Build children run at low priority with a bounded run/pause duty cycle. Pre-build load above
  0.75 per logical CPU waits rather than competing with a serving canary runtime.
- Managed UI builds allow 20 minutes by default so governor pause time cannot turn a protected,
  throttled build into an avoidable eight-minute timeout.
- Fleet rollouts stage and promote up to three independent managed hosts concurrently by default.
  Set `AGLIT_MANAGED_ROLLOUT_CONCURRENCY=1` for a bandwidth-constrained serial rollout, or raise it
  deliberately when the deploy source and target links can sustain more parallel full-bundle
  transfers. Targets sharing one physical host remain serialized behind that host's deploy lock;
  each host retains its own supervisor health gates and rollback boundary.
- A full-fleet rollout uploads a full bundle only once per physical host. That host fans the same
  staged payload out to every rollout-enabled guest or host-runtime target registered behind it;
  device-specific and tag-scoped rollouts retain their narrower target selection.
- If a fleet rollout is interrupted after packaging, retrying the same source commit reuses the
  existing signed bundle even when not every host was promoted. Resumable host transfers continue
  from their partial archives instead of rebuilding or retransmitting completed bytes.
- Canary continuity validation samples the stable `/health` listener throughout build and
  promotion; deploy completion alone is not continuity proof.
- If guest promotion succeeds but the nested Public API publish fails, rerun the managed command
  with `--managed-public-api-only` and `AGLIT_DEPLOY_SOURCE_REVISION` set to the pushed commit. The
  parent command materializes committed source and retains the heavy-deploy lease; the child
  rebuilds and publishes the remote-access bundle without packaging or promoting the guest again.
