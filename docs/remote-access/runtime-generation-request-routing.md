# Runtime generation request routing

## Promoted bundle recovery

Immutable macOS promotion can leave `/Applications/Aglit AI.app` unchanged to avoid
blocking streams on a synchronous copy. Missing-active recovery therefore uses the
selected generation's app path. It must not substitute the canonical installation,
prefer an older successful health probe, or skip a missing selected directory.
A pending bootstrap candidate can be adopted only when it uses that same app path.
Packaged macOS launch checks require a readable, nonempty `app.asar` before spawning;
`app.asar.unpacked` plus a surviving executable is not an Electron application.
Development Electron launches with an explicit entry point retain their existing path.

The managed deployer verifies the archive before atomically replacing its existing
`current/*.app-path` marker. Retention protects that marker even after all runtime
processes exit and a newer unpromoted bundle exists. If a selected archive is missing
or empty, retention stops before deleting any alternatives. This is a containment
check, not evidence identifying the process that originally removed an archive.
It does not restore deleted bytes or authorize rollback to another version.
Both managed rollout adapters require `immutableBundleRecoveryVersion >= 1` from
the existing supervisor capability contract. An older controller remains subject
to the existing explicit maintenance gate; a runtime-only promotion cannot claim
to have installed this supervisor repair.

```mermaid
flowchart TD
  P[Promote immutable bundle] --> V[Verify archive and atomically update current marker]
  V --> C[Runtime exits]
  C --> R[Select persisted generation path]
  R --> A{Selected archive readable and nonempty?}
  A -->|Yes| S[Spawn same bundle with shared user data and proxy configuration]
  A -->|No| E[Report bundle failure without canonical substitution]
  V --> K[Retention preserves selected bundle without live PID]
```

Validation for this repair uses a focused supervisor typecheck/build and managed
script syntax checks. Per the task's validation constraint, it adds or changes no
unit tests. Real crash recovery with an original proxied session remains a separate
acceptance gate; compiler and syntax checks do not prove that journey.

### Development controller adoption

The existing development launcher validates the replacement controller within the
watcher's immutable build root before forwarding a runtime replacement. After
successful runtime selection it updates its own restart entry. When controller
bytes changed, it uses the existing authenticated `restart-supervisor` endpoint,
first checking that SDK status identifies its exact controller PID. Automatic
restart is refused when a live desktop publisher exists: its BrowserWindow belongs
to the controller's Electron process, so skipping lifecycle cleanup does not prove
that renderer can survive process exit. The endpoint preserves runtime generation
children; the watcher receives success only after the selected controller reports
readiness. A failed or uncertain handoff
reports failure and retains the newly selected restart entry, never silently
relaunching the original controller build. No production runtime is restarted by
this development path.

```mermaid
sequenceDiagram
  participant W as Existing watcher
  participant L as Development launcher
  participant C as Controller
  W->>L: Replace runtime from immutable build
  L->>L: Validate controller in same build root
  L->>C: Replace development generation
  C-->>L: Runtime selection succeeded
  L->>L: Select replacement controller entry
  L->>L: Refuse automatic restart if publisher is alive
  L->>C: Authenticated preserving restart (if bytes changed and no publisher)
  C->>C: Persist state; retain runtime generation children
  L->>C: Relaunch selected controller
  C-->>L: Controller ready with adopted state
  L-->>W: Replacement succeeded
```

An already-running legacy launcher does not acquire this behavior merely because
its source file changed. Its initial adoption must preserve the same runtime and
publisher ownership boundary; stopping the shared development app is not a valid
substitute for that handoff.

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
