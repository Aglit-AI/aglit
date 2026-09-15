# Runtime generation request routing

## Promoted bundle recovery

Immutable macOS promotion can leave `/Applications/Aglit AI.app` unchanged to avoid
blocking streams on a synchronous copy. Missing-active recovery therefore uses the
selected generation's app path. It must not substitute the canonical installation,
prefer an older successful health probe, or skip a missing selected directory.
A pending bootstrap candidate can be adopted only when it uses that same app path.
Packaged macOS launch checks require a readable, nonempty `app.asar` before spawning;
`app.asar.unpacked` plus a surviving executable is not an Electron application.
The archive check uses Electron's `original-fs` to inspect the physical file:
Electron's patched `fs.statSync` exposes an ASAR as a virtual directory and cannot
establish whether the archive is a nonempty regular file on disk.
Development Electron launches with an explicit entry point retain their existing path.

The managed deployer verifies the archive before atomically replacing its existing
`current/*.app-path` marker. Retention protects that marker even after all runtime
processes exit and a newer unpromoted bundle exists. If a selected archive is missing
or empty, retention stops before deleting any alternatives. This is a containment
check, not evidence identifying the process that originally removed an archive.
It does not restore deleted bytes or authorize rollback to another version.
Both managed rollout adapters require `immutableBundleRecoveryVersion >= 2` (physical archive checks under Electron) from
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

The development launcher validates the replacement controller within the watcher's
immutable build root, then uses the exact child IPC channel for controller adoption.
A controller must advertise `developmentControllerHandoffVersion >= 1`; there is no
process-restart branch for legacy controllers or live publishers.

The existing supervisor service is also built as a separate module without Electron
bootstrap side effects. The bootstrap imports that sibling module instead of bundling
its implementation. The managed controller fingerprint includes both the bootstrap
and sibling service bytes so a service-only correction requires controller adoption.
Adoption requires unchanged bootstrap bytes: capture handlers or
other Electron-owner changes cannot be reported as loaded by swapping only the service. The current Electron owner loads that module and exercises its existing
read-only standby startup on an ephemeral loopback port. The standby must load the
same selected generation and verify its main and remote health without triggering
recovery. The selection must remain unchanged through the durable barrier. After standby succeeds,
it verifies the controller state version and exact instance-field layout, then
persists the current state. Adoption synchronously changes the existing owner's
service prototype and development entry point. It does not close or rebind any
listener, construct a second writer, restart timers, or replace the publisher.
HTTP and WebSocket callbacks continue to reference that same owner; new requests
use the adopted methods while previously dispatched handlers finish normally.
The Electron process, BrowserWindow, IPC handlers, runtime children, volatile input
queues, health history, and durable state remain on the same object.

The retained request/upgrade listeners call methods through `this`, as do reap and
tunnel timers and generation-exit callbacks. In-flight request/child logging and
error closures retain their existing operation and references to the same state.
The extension update server also remains its existing server instance. Adoption
cannot replace these bound callback implementations: changes to their behavior or
instance-state meaning must increment `controllerStateVersion`; added
or removed fields are rejected automatically. Such incompatible changes need an
explicit migration design and cannot silently fall back to process replacement.

The watcher receives success only after adoption completes. Its comparison path
tracks the last acknowledged controller, separately from the selected restart path.
A failed adoption must not make a later identical candidate appear already loaded. Failure is
reported without process termination or substitution of an older controller entry.
The development IPC path remains development-only. Packaged maintenance uses the
existing authenticated `restart-supervisor` control action to call the same service
adoption method. Before loading the canonical service module it verifies its manifest
hash and requires unchanged Electron bootstrap and storage-worker hashes. It does
not call `close`, exit Electron, or reload launchd. Both macOS adapters check
`controllerServiceAdoptionVersion >= 1` before replacing canonical files and verify
the controller PID remains unchanged after acknowledgement. An incompatible service
is rejected while the existing listener continues serving; rollback of candidate
files must not reload launchd.

A legacy installed controller without this capability cannot acquire it through its
old close/exit restart action without interruption. The deployer refuses that path;
this is an explicit initial-adoption limitation, not proof of a seamless upgrade.
The current canary remains on that legacy contract until a preserving initial
adoption path is established and verified.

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
  L->>C: IPC controller adoption (supported owners only)
  C->>C: Preflight replacement through read-only standby
  C->>C: Check compatible state layout; persist current state
  Note over C: Keep listeners, writer, Electron and publisher on the same object
  C->>C: Adopt service prototype and entry point synchronously
  C-->>L: Adoption ready; existing requests continue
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
