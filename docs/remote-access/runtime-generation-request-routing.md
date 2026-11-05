# Runtime generation request routing

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](../agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

## Promoted bundle recovery

Immutable macOS promotion can leave `/Applications/Aglit AI.app` unchanged to avoid
blocking streams on a synchronous copy. Missing-active recovery therefore uses the
selected generation's app path. It must not substitute the canonical installation,
prefer an older successful health probe, or skip a missing selected directory.
A pending bootstrap candidate can be adopted only when it uses that same app path.
Crash and missing-active fallback selection accepts only the selected bundle and explicit
development entry. A healthy retired release cannot become the recovery target merely
because its process is still alive. An unrelated starting candidate cannot suppress
restarting the selected release. Explicit promotion rollback retains its separate,
verified previous-generation transition.
Packaged macOS launch checks require a readable, nonempty `app.asar` before spawning;
`app.asar.unpacked` plus a surviving executable is not an Electron application.
Full-bundle packaging excludes first-party workspace dependency `src` trees before
ASAR creation, including the SDK's nested model/provider SPI sources. Post-pack
source stripping cannot remove entries inside an archive; the existing isolation
check remains mandatory and rejects such bundles. Compiled runtime outputs and
third-party dependency contents remain available. The September 15 local repack
passed this isolation check with no findings; signing and recovery are separate gates.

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
Generation copies that start from a physical `app.asar` must finish with a nonempty
physical archive; an incomplete clone retries `ditto` and then fails closed.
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
script syntax checks plus retention tests for a missing selected archive and for
current-marker protection after process exit when a newer unpromoted bundle exists.
Real crash recovery with an original proxied session remains a separate acceptance
gate; compiler and syntax checks do not prove that journey.

### Prepared candidates and control authorization

The canonical supervisor control surface requires the existing local SDK HTTP credential.
Admission checks the entire `/__aglit/deploy` prefix before parsing a body, reading generation
state, or dispatching a handler; WebSocket upgrades use the same authorization predicate.
Unauthenticated control requests return only `401` and `local_sdk_unauthorized`. Status and
generation-specific canary probes are control metadata, so they are not public health exceptions.
Runtime callers and managed deployment clients read the configured SDK credential privately;
they never print it or send it to a public alias. Public health remains outside this control prefix.

`POST /__aglit/deploy/prepare` accepts an explicit `appPath` and `generationId`. This distinct
route is intentional: a legacy controller must return an unknown-route error rather than ignore
a prepare flag on the old combined promotion request. Supported controllers advertise
`preparedCandidateLifecycleVersion: 1`. Preparation requires a routable active generation,
copies or consumes only the isolated staged bundle into an immutable generation, and waits for
the existing generation readiness checks. It persists `preparedAt` without changing the active
pointer, canonical bundle, controller, publisher, or listeners. The original task/provider
continues on its current owner; preparing a candidate does not authorize duplicate provider work.

After the real product gate, `POST /__aglit/deploy/promote` with `phase: activate` and the same
`generationId` requires that exact ready, never-promoted prepared generation. An optional
`appPath` must match its immutable path. Activation rechecks readiness, uses existing promotion
and rollback machinery, and reconciles the persistent publisher release. An unchanged
publisher fingerprint preserves the compatible live publisher. Changed publisher code uses
the existing ready-before-stop replacement and viewer reconnect path; a PID change alone
neither proves nor disproves continuity. Explicit development entries fingerprint their
executed publisher artifacts, even when the native shell has a packaged manifest. Packaged
generations without a development entry use the manifest fingerprint. Omitting phase retains
the existing combined rollout contract.

```mermaid
sequenceDiagram
  participant Client as Authenticated deployment client
  participant Supervisor as Existing supervisor
  participant Active as Active generation
  participant Candidate as Immutable candidate
  Client->>Supervisor: Prepare explicit bundle and generation
  Supervisor->>Candidate: Copy, start, check readiness
  Supervisor-->>Client: Prepared generation, active pointer unchanged
  Note over Active: Original provider and task remain owned here
  Client->>Candidate: Execute authorized product verification
  Client->>Supervisor: Activate exact prepared generation
  Supervisor->>Candidate: Recheck readiness and existing promotion gates
  Supervisor->>Supervisor: Commit active pointer or preserve previous on failure
```

A generation's explicit entry determines the code it executes. Development startup and
replacement pass their entry explicitly; packaged preparation does not inherit the controller's
development entry, command-line entry, runtime root, or development bundle overrides. Recovery
and publisher reconciliation use the selected generation's entry, including its absence for a
packaged release. This prevents a clean candidate manifest from masking execution of older
controller-side development code. The managed fast build may contain `Resources/app` instead
of `app.asar`; it cannot establish the physical archive recovery gate. That gate requires the
existing full-bundle packaging path and verification of the loaded main, API, and publisher.

As of the September 15 local verification, the active prepared candidate still records a
controller development entry in both its persisted generation and process arguments. Its
healthy stream and successful input checks therefore do not prove isolated packaged launch
or physical archive recovery. The earlier local crash check preserved a development entry
and resumed a separate local session; it does not satisfy the original task session's
packaged crash/recovery gate. Those acceptance checks remain open until the selected
archive, executed code, and original session's model-proxy continuation are verified together.

Supervised generations bind their main server to `127.0.0.1`, matching the supervisor's
health probes and proxy targets. They must not inherit `SERVER_HOST=localhost`: on macOS
that can bind only `::1`, so the packaged process runs while IPv4 readiness never succeeds.
The signed local candidate reproduced this mismatch on September 15; its remote health
passed but main readiness failed, and it was not activated. Local supervisors also force
tunnel provisioning off and suppress the product window for their children, even when a
child executes a production-format archive. Existing local remote-chat/MCP feature flags
are retained independently of tunnel provisioning. The controller script argument is not
forwarded to the packaged child. Archive format does not confer authority to register the
managed device in production. The failed candidate and its owned children were stopped;
revalidation with these launch constraints remains required.

Preparation and activation are separate acceptance gates. Authenticated status snapshots must
show the same active generation/PID, controller/PID, publisher/PID, and listeners before and
after preparation, with only the immutable candidate added. Verify candidate retention and
failure cleanup, then verify activation reuses that candidate rather than spawning another.
Activation with a live viewer also requires behavioral recording and persisted viewer
ownership/heartbeat evidence across unchanged-code reuse or changed-code replacement.
Health, capture readiness, and process identity snapshots alone are supporting checks.

### Development controller adoption mechanism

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
A failed adoption must not make a later identical candidate appear already loaded.
The launcher captures bootstrap and service SHA-256 fingerprints before spawning and
advances the acknowledged service fingerprint only after successful adoption. Later
comparisons use those retained fingerprints rather than reopening retired build files.
Every actual spawn still reads and verifies nonempty artifacts at the selected path;
retained fingerprints never reconstruct a missing bundle or substitute older code.
The supervisor retains its acknowledged controller build independently of the selected
runtime build. Preparing or activating a runtime can retire the previous runtime process,
but cannot delete the controller artifacts still needed by the launcher's next comparison.
Only successful controller adoption advances that retention reference. Failure is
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

### Local proxy socket ownership

The supervisor opens a fresh localhost connection for each request, retaining the
existing separate concurrency budgets for short requests and SDK/stream requests.
It does not retain idle connections: a busy Electron event loop can otherwise
reuse a socket after the backend closed it but before the close event was handled.
An active stream or approval wait keeps its connection until it completes.

A client close cancels the upstream request only while its response is unfinished.
Normal response completion does not cancel another queued request's connection.
Connection failures are reported without retrying mutations. The socket lifecycle
test reproduces the stale-socket reset against a real HTTP worker and verifies
one mutation per call; cancellation tests distinguish finished and aborted responses.
