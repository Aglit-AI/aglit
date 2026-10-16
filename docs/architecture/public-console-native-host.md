# Public Console inside the native host

The native host opens the public Console as its primary UI. The exact
`/setup/local-employee` document is an explicit unauthenticated, metadata-free
static shell. Its public API handler finishes before user/remote wildcard workers
and never resolves a device, workspace, user or native capability. GET and HEAD
are schema-backed exceptions; APIs and other scoped documents retain existing
consolidated authentication.

The public Pages entry redirects an actual native bridge to the worker-served
setup/product document. Pages recovery renders shared setup only, keeping the
full product dependency graph in its existing Console bundle. An ordinary
browser on the setup route sees download guidance and obtains no local capability.
No query ID or claimed native role grants backend access. Setup precedes cloud
login. A ready native connection mounts the existing full Console AppShell for
that original mini computer. Optional cloud navigation (`/devices?cloud=1`) uses
the existing authenticated Console and never borrows the guest SDK credential.
The query selects UI routing only, not authorization.

```mermaid
flowchart LR
  Public[Public Console document] --> Bridge{Native bridge present?}
  Bridge -->|No| Download[Metadata-free download guidance]
  Bridge -->|Yes| Setup[Shared no-login setup]
  Setup --> Ready[Native connection reports ready]
  Ready --> UI[Existing Console AppShell]
  UI --> Operation[Generated localSdk operation ID / params / query / body]
  Operation --> Native[Native owner / frame / original VM / policy checks]
  Native --> Guest[Authenticated guest SDK]
  UI --> Cloud[Optional normal cloud login for other devices]
```

The renderer's native adapter maps only canonical runtime operations with
`localSdk` metadata. It sends versioned operation ID, path parameters, query and
body through the native facade before any renderer SDK/auth-header assembly.
Native main independently resolves policy and authenticates the held original VM.
No URL, arbitrary header, OAuth credential or guest SDK token crosses the bridge.
Cloud `public-api-client` and remote-device authentication remain on their normal
paths. The renderer's local-view state selects presentation/transport only.

JSON/raw calls and active-session/session-event SSE use the native adapter. SSE
has cancellation, bounded chunks and a bounded renderer queue; native navigation
revokes its owner-bound stream. Full product markup is reused, and the public
style builds include the shared setup source. Generic desktop IPC is selected
only when the real `invoke` function exists; a thin setup bridge is insufficient.

Remaining acceptance seams are explicit: direct voice/audio WebSockets and
FormData uploads are not mapped by this operation adapter. Native product routes
must expose only the reviewed operation policy and regenerate source hash pins
after schema integration. Real stream/chat/task/browser behavior, private account
reuse, public Pages plus worker asset matching and offline guest fallback still
require end-to-end validation. This source change performs no deployment and
makes no desktop/model/fleet acceptance claim.
