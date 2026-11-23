# Frontend refresh continuity

The React root remains mounted for ordinary component edits. Keep component
exports separate from non-component runtime exports; the existing Vite React
plugin owns Fast Refresh. Native Metro and an embedded Vite renderer have separate
update connections.

## Shared contracts

The private desktop contract prebundle compares a hash of emitted bundled runtime
JavaScript before restarting Vite. Identical writes and type-only contract edits
leave the running renderer alone. Changes are coalesced for 500 ms and comparisons
are serialized. A compilation failure leaves the existing runtime in place and a
corrective edit retries. Executable contract changes still re-optimize and reload
to avoid mixing optimized module generations. This launcher change takes effect
when its owning private-web service next loads the updated launcher; editing the
file does not hot-replace an already-running Node function.

## Mobile document and authentication

The development WebView no longer reloads after 30 seconds in the background or
on every Vite socket reconnect. A reconnect warning explicitly notes that missed
updates may require a manual refresh after the current action. It does not claim
to replay missed Vite updates. Vite's own server-restart recovery and incompatible
module invalidation remain possible; this is not a universal no-reload guarantee.

The authenticated mobile WebView observes security-code challenge visibility
through the existing trusted-origin injection boundary. It reports only a boolean,
never a code, and holds native Metro Fast Refresh while a challenge is present.
Closing the challenge releases queued native updates through RN's existing HMR
client. Component unmount also releases the hold. This is development update
scheduling only; it grants no authentication or device access. Production
navigation, account revocation and confirmed native renderer-death recovery keep
their existing boundaries.

```text
trusted challenge visible -> hold Metro updates -> challenge closes -> resume
mobile app resumes        -> retain WebView document
contract source edit      -> compare emitted JS -> unchanged: retain renderer
                                               -> changed: re-optimize/reload
```

Browser settings checks and native mobile acceptance are separate. Compilation,
a Metro working directory or a browser-only check does not establish that the
installed native shell adopted the changes or completed a two-factor flow.

## Computer Use development launcher

`dev-computer-use.cjs` and the private Dev runtime start their native watcher
with automatic blue-green replacement, and there is no switch to turn it off.
Each relevant source edit compiles a candidate generation beside the running app,
then replaces it through the guarded native update path, which keeps the busy-work
and shutdown checks. If the working tree does not build (for example another
agent's unfinished file), the watcher builds the branch's committed tree instead;
see [backend hot reload](backend-hot-reload.md). Renderer Vite HMR is independent.
The former `AGLIT_DEV_RELOAD_NATIVE` variable is ignored.

During the November 6 investigation, Agle's old launcher had started the PM
profile watcher with unconditional `--reload-native`. Its verified watcher was
stopped gracefully while the original Electron PID and API listener remained.
No accounts, provider jobs, other runtimes or authentication approvals were
terminated. Host load and WebRTC signaling/capture remain separate diagnostics.

## Bounded native updates and idle signaling

From November 6 to November 23 both launchers defaulted to report-only
watching. They now follow source changes automatically (Allen's decision,
2026-11-23). `--once` still bounds an explicit update to one coherent native
generation. Edits racing a compilation retry until a coherent generation
succeeds. Existing busy-work checks remain in force. Already-running old watcher code needs a graceful stop to adopt
this behavior; stopping its watcher does not directly signal the native app.

Connected Electron stream hosts back off empty signaling polls from 80 ms to
1000 ms. Initial negotiation and polls carrying events retain the fast cadence.
Media and input remain on peer channels. Every poll retains its existing session
and revocation checks; no grant cache or authentication bypass was introduced.
The reduced cadence is for signaling, not capture frame rate. Source syntax checks
do not establish that existing mounted hosts adopted a new closure.

The native Metro banner can indicate either a normal update or a full reload.
The registry, persistence and local-host modules no longer explicitly request a
full reload. A small development-only holder preserves their opaque reference
bindings, revoked/deleted capability tombstones, computer/session/task caches,
and identity-write queue across compatible module replacement. Existing account
scope keys and deletion/retirement operations are unchanged. Production keeps
normal module lifetime. Modules propagate updates to React refresh boundaries
instead of accepting an update by restarting the entire app.

Retaining state does not make arbitrary data-format or native-binary changes
compatible. A retained cache can continue an existing in-flight implementation;
new calls use refreshed consumers. Changes to initialization code outside React
can still reach an entrypoint and require a reload. The old forced-reload hook may
cause one adoption reload while this change itself arrives; subsequent compatible
edits should not invoke it. Native partial-refresh acceptance must be checked on
the actual installed Dev app; compilation alone is not that acceptance.

## Native entrypoint boundary

The native entrypoint now only imports App and registers the root. Notification
setup previously imported computer registry/runtime code directly from index.js;
telemetry, language setup and the refresh adapter were also entry dependencies.
Updates reaching that non-component entry can fall back to replacing the entire
JavaScript application, blanking its WebViews.

MobileRuntimeBootstrap is a component-only export mounted beside AppContent under
the startup boundary. It imports language setup before rendering and installs
notifications, telemetry, the error handler and the existing refresh adapter in
an effect. Its cleanup restores only its own error handler and refresh hooks.
This gives startup dependencies a React refresh boundary without changing the
router or reconstructing screens. Existing native state holders remain shared.

```text
index.js -> registerRootComponent(App)
  App -> MobileStartupBoundary
    MobileRuntimeBootstrap -> startup dependencies / effect cleanup
    MobileLegalDocuments -> AppContent -> retained WebViews
```

Changing the old entrypoint itself may produce one adoption reload. That does not
qualify subsequent updates: verify that screen, draft and security-code progress
survive later component/module edits. The serving Metro graph includes the new
bootstrap; connected sockets and a fresh bundle response do not prove that every
installed client has applied it. No new native binary is required by this change.
