# Standalone Codex browser and computer control

`p1_codex_browser` executes through `CodexBrowserService` and the preinstalled Codex
browser extension. `p1_codex_computer` executes through `CodexComputerService` and
native CUA. These are separate registry tools and services, without a model turn,
legacy browser ownership records, or legacy browser recovery/recapture dispatch.
The registry retains authentication, approval and audit. Unrestricted native code
requires authoritative browser/terminal profiles (and an unrestricted desktop
profile for the computer tool); unknown inputs and unsupported native requests fail
before side effects. Caller IDs and labels grant no access.

## Contract

Both tools expose `execute`, `capture`, `start_stream`, `stop_stream`, `focus`, and
`close`. Each persistent runtime has one native turn; each registry call has a
separate audit/proof invocation ID. Changing the native turn on every call clears
Codex handoff marks and can strand debugger state. Explicit close, idle close,
dev API shutdown and HMR send the documented native Stop hook with that actual
turn before terminating the child. Abrupt crashes and hard cancellation of arbitrary
input code are not equivalent to graceful cleanup.

`capture` and `start_stream` accept a bound native variable, not arbitrary repeated
code. Host-generated capture code returns a private nonce receipt containing the
native Tab ID, or the current native app window title. Arbitrary execute output
cannot supply that receipt. This resolves duplicate URLs without URL guessing.
Window titles bind only to an exact, unique enumerated OS window. Duplicate titles
or missing windows do not select the first/frontmost window.

Original image bytes enter the existing proof assets, live events, snapshots,
thumbnail history and session-resource paths. The snapshot repository retains
`captureTransport: native-screenshot-frames`, tab identity, URLs and stream type,
including terminal snapshots. The shared viewer uses original frames rather than
sending native tab IDs to an OS-window WebRTC endpoint. Existing desktop WebRTC
and controls remain available through their existing paths.

`start_stream` delivers non-overlapping captures on a bounded 500 ms target cadence,
for at most 120 seconds. Actual cadence depends on native capture duration. Stop
cancels publication and drains an in-flight screenshot without killing the debugger.
This is continuous image delivery, not encoded 30 fps video or verified remote viewer
input. Native-frame viewers do not dispatch legacy input using native IDs.

`focus` accepts the returned stream ID. Durable `native-control/targets.json` stores
routing receipts under the authenticated session; these are not ownership grants.
Current registry permissions are revalidated on every focus request. The viewer
calls the separate native tool directly, without `p1_browser switch_tab` or
`p1_desktop focus` dispatch.

Agle's installed Codex extension advertises neither management nor tab CDP. Exact
Chrome foreground focus therefore uses a small macOS platform adapter: it requires
Chrome already running, matches its string tab ID, focuses only that tab/window,
and verifies the selected ID. It does not depend on the Aglit Chrome extension,
launch/recovery, or legacy ownership records. Chrome Automation permission remains
necessary. Desktop focus currently reuses the exact-window OS primitive underneath
DesktopService, not the legacy registry tool. Windows/Linux/non-Chrome focus has not
been verified or implemented by the Chrome adapter.

Root guidance supplies task ID/title naming through the native naming API. Final
user-facing pages are marked deliverables; unfinished pages use handoff marks.
Marks must precede idle/explicit cleanup. No task-isolated video requirement is imposed.

## Agle local development evidence, October 11, 2026

Validation used the original Agle guest and an isolated API on ports 57317–57321,
plus an owned renderer on 57322. No production/canary promotion or physical-host
operation was performed. The isolated development device namespace differs from
the managed device ID by design; the managed identity guard was not bypassed.

Verified through the authenticated registry and stream API:

- Native browser and Finder discovery, original screenshots and Finder Escape/AX input.
- Exact browser foreground focus: Chrome reported the requested tab ID and `frontmost=true`.
- Exact Finder focus between original window 11837 and owned window 15284; the native
  AX guard verified the owned title before closing only the fixture.
- Native handoff survives intervening captures, Stop cleanup and fresh runtime rebind
  for tab 694861324. Native focus bindings survive API/module restart independently.
- Exact bounded capture with duplicate example.com URLs, cancellation followed by capture,
  non-overlapping browser/Finder frame delivery, expiry and ended events.
- Original browser and Finder content images match saved proof SHA-256 bytes exactly.
- Persisted snapshots retain native transport, browser tab ID and stream type.
- Concurrent browser/Finder capture publishes through a serialized session projection,
  avoiding shared target-receipt write races; both captures passed on Agle.
- Browser-only app denial, unknown-field rejection and missing/closed focus-target rejection.
- Focused source syntax, generated contracts/types compilation, and renderer module
  transformation with the native focus dispatch. These do not prove rendered product QA.

Five successful warm captures per tool, including SDK/registry delivery:

| Operation | Median | Range |
| --- | ---: | ---: |
| Browser proof | 75 ms | 71–118 ms |
| Finder proof with native AX window binding | 944 ms | 892–1,098 ms |

Observed browser focus was 598–1,464 ms; owned Finder focus was 920 ms. These are
small device samples, not a representative benchmark or capture-to-viewer latency.
Earlier historical legacy browser view was 26,954 ms and legacy frame publication
was 25,190 ms (browser) / 4,383 ms (CUA). These different runs/operations cannot
establish an apples-to-apples speed ratio. The current isolated registry lacks
`p1_desktop`, and its Aglit Chrome native host is unavailable. One cold browser create
exceeded the registry's 10-second soft timeout; its deferred receipt remained pending
although subsequent native capture succeeded. Warm failures were excluded from timings.

## Remaining migration gates

Keep the old tools until these pass; this change is not a production release:

- Authenticated canonical web/mobile viewer rendering, focus-button interaction and
  capture-to-viewer latency against the modified source. The canonical console navigation returned `net::ERR_CONNECTION_CLOSED` on Agle.
  The owned renderer module transformation and actual backend/device operations passed.
- Native-frame remote user input, packaged-runtime shutdown, crash recovery and the
  unresolved deferred-result completion path under slow cold startup.
- Upload/download, logs, scripting/recording, menus/bounds/displays and existing custom
  tool callers, restricted profiles and other supported platforms.
- Managed remote routing/readiness and any required WebRTC video migration. Native
  screenshot frames do not establish offer/answer, ICE or advancing remote video.

The managed readiness/controller repair belongs to the other active owners. Preserve
those services, signed bundles and retained work. The previously observed missing
`sqlite-storage-request-scope.cjs` controller sibling is a historical blocker, not proof
that all current readiness issues have the same cause.
