# Desktop stream identity, input, and narrow layout

> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](../agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

## Employee identity

The employee selector is keyed by canonical `deviceId`, never by display name and never by
`deviceId + workspaceId`. Every managed employee registry entry owns exactly one workspace. Adding
a workspace requires a separate employee entry with its own canonical device identity and a unique
agent name; a second workspace must never be attached to an existing employee such as Milly.
Device names and resolved agent names are case-insensitively unique across the managed registry.
Both the device-level and workspace-level allowlists must retain `allen@aglit.ai` for fleet
administration.

```mermaid
flowchart LR
  W[New managed workspace] --> E[New uniquely named employee]
  E --> D[Dedicated deviceId]
  D --> R[One registry entry]
  R --> O[Exactly one workspace]
```

Registry entries with `runtimeTarget: "host"` are orchestration transports, not employee desktops.
They must not be presented as healthy app/stream targets. A user-facing employee needs a guest/app
device identity with its own managed keypair, runtime registration, last frame, and stream health.

Remote desktop media keeps its shared workspace/device stream identity across chat changes.
Its source creation, publisher orchestration, and input use the agent resolved by the backend
for that exact workspace/device, then the returned employee assignment. The conversation's
manager is not a fallback owner. Until matching owner metadata arrives, desktop creation and
input wait; ordinary chat and application streams retain their existing scope. Input admission
continues to check the persisted stream's agent, session, and stream binding.

The viewer's authorization binding includes the resolved owner agent even when its media identity
does not. If that owner changes while the viewer is mounted, close the old viewer and create a
new authorized viewer session. Reuse the device's existing publisher and capture; never restart
the publisher or relax input admission to repair a stale viewer binding. The publisher stores
the new ownership scope per viewer, so another viewer cannot overwrite its input target.

```mermaid
sequenceDiagram
  participant Scope as Backend owner context
  participant UI as Desktop viewer
  participant API as Authorized realtime API
  participant Publisher as Shared device publisher
  Scope->>UI: Resolved owner changes
  UI->>API: Close old viewer; create viewer for resolved owner
  API->>Publisher: Attach exact viewer with its ownership scope
  Note over Publisher: Existing capture and other viewers remain active
  UI->>Publisher: Input on the new viewer binding
```

## Low-latency desktop typing

Browser key events are coalesced for at most 16 ms. Cloudflare Realtime carries them over a
persistent reliable data channel on the same viewer peer and session as video. The viewer uses
Cloudflare's provider offer without a bootstrap channel, adds the negotiated local input channel,
and performs the required post-channel renegotiation. The durable publisher attaches that exact
viewer channel with `waitForAck` and `canReply`. A failed control negotiation replaces the combined
viewer promptly. Clicks, keys, and text never switch to the legacy chat-scoped HTTP input route.
The worker must preserve Cloudflare's exact `dataChannel` request spelling; an unknown field is
rejected and leaves interaction disabled until the viewer recovers. The host
coalesces input for at most another 8 ms. macOS type and key packets are written to the
persistent native helper without waiting for an acknowledgement; stdin ordering preserves key/type
order while preventing a delayed helper acknowledgement from blocking the reliable-input queue for
seconds. A desktop click clears the prior keyboard binding before injection, acknowledges the click
without waiting for frontmost-window discovery, and captures the selected window asynchronously.
Capture generations prevent a slow older lookup from overwriting a newer click. The first type or
key packet waits at most 1.5 seconds for an in-progress capture; later packets reuse the captured
binding and post directly to the PID without enumerating or refocusing the frontmost window on the
keyboard hot path. A failed or superseded capture leaves no binding, so keyboard input cannot drift
to an unrelated or previously selected application.

```mermaid
sequenceDiagram
  participant UI as Stream viewer
  participant Control as Shared SFU media/control peer
  participant Host as Desktop WebRTC host
  participant Helper as Native input helper
  participant App as Click-bound remote app PID
  UI->>Control: type(text, clientSentAtEpochMs)
  Control->>Host: reliable input data channel
  opt control channel unavailable
    UI->>UI: disable input and replace the viewer session
  end
  Host->>Host: resolve session-bound PID (memory only)
  Host->>Helper: ordered fire-and-forget type/key packet + PID
  Helper->>App: native keyboard events posted to PID
  App-->>UI: next WebRTC video frame
```

Latency investigations should keep other automation idle and record both the packet timestamp and
the first video frame that visibly contains the marker. Dispatch logs alone are not visible-render
proof.

Persisted input actions include `clientSentAtEpochMs`, `viewerToHostDispatchMs`, and
`inputDebugId`. Those fields let an investigation separate viewer/network delay from host-to-frame
delay without adding another input transport. A healthy run should pair the persisted action with
the first decoded video frame containing the same unique marker.

The host preserves `seq`, `sentAt`, `clientSentAtEpochMs`, and `inputDebugId` from the negotiated
control channel. Unknown fields remain rejected. It emits a slow reliable-input warning when queue
time, dispatch time, or end-to-end input age reaches 250 ms, even when verbose input debugging is
disabled. The warning includes current queue depth. Stream teardown marks the queue closed and
discards buffered input so a delayed packet cannot cross a recovery boundary.

When the negotiated control channel is unavailable, input fails closed until the direct channel is
ready; there is no HTTP replay queue. Hidden browser viewers release their WebRTC peer and provider
session immediately while preserving the last decoded frame. This prevents duplicate tabs from
retaining independent input ownership or filling the durable publisher with stale per-viewer
channels. Returning to the tab creates one foreground viewer.

An `open` DataChannel is not sufficient health evidence because an SFU path can remain nominally
open while buffering ordered messages. The viewer first sends `inputControlHello` and enables the
versioned health protocol only after the publisher replies `inputControlReady`; this keeps mixed
viewer/publisher releases compatible. It then sends an ordered `inputPing` every second, and the
publisher answers with `inputPong` on the same channel. Each reliable action also requires a
correlated `inputAck`. If neither the expected pong nor action acknowledgement returns within three
seconds, the viewer replaces the combined media/control peer. Input stays disabled during that
bounded rebuild; it is never rerouted through a second transport. If the initial protocol-ready
reply never arrives, the viewer retries after ten seconds instead of leaving input dead for a
minute.
Publisher and runtime dispatch boundaries independently reject pointer state older than two seconds
and reliable actions older than three seconds before side effects, ensuring a delayed click can
never execute after the recovery boundary.

Each viewer input subscription uses one negotiated channel on the durable publisher's existing
media/control peer. SCTP channel ids are scoped to one peer connection, so the viewer's local id is
discovery metadata and is never reused as the publisher id. Publisher-side SDP mutations are
serialized; Cloudflare's returned publisher-local id creates the reliable channel, followed by the
required renegotiation and versioned ready handshake. Invalid or duplicate ids fail closed without
creating another publisher, capture stack, or fallback transport.

```mermaid
sequenceDiagram
  participant V as Viewer
  participant SFU as Cloudflare control channel
  participant P as Persistent publisher
  participant API as Runtime input dispatch
  P->>SFU: establish SCTP (browser offer + bootstrap channel)
  P->>SFU: attach viewer input (no waitForAck)
  SFU-->>P: publisher-local negotiated channel id
  P->>P: create reliable negotiated channel on existing SCTP
  V->>SFU: inputControlHello(protocolVersion=2)
  SFU->>P: capability request
  P-->>V: inputControlReady(protocolVersion=2)
  V->>SFU: inputPing(nonce, sentAt)
  SFU->>P: ordered heartbeat
  P-->>SFU: inputPong(nonce, hostReceivedAt)
  SFU-->>V: matching pong
  alt pong or reliable action ack missing for 3 seconds
    V->>V: close stale control peer/session
    V->>V: disable input
    V->>SFU: create replacement control peer/session
  end
  P->>P: reject stale packet before forwarding
  P->>API: current input only
  API->>API: reject stale packet again before side effects
```

Mobile gesture cleanup follows the same fail-closed rule. The second touch immediately suppresses
remote pointer input, cancels queued animation-frame drag samples and any atomic fallback, and
releases an already-latched remote button before local pinch/pan begins. `pointercancel`,
`touchcancel`, and lost pointer capture are cleanup boundaries: they may release an existing button
but never commit a new drag. Suppression remains active until every touch in the multi-touch
sequence has ended, preventing the surviving first finger from becoming a remote click or drag.

Every printable batch receives one monotonically increasing client `seq` and one `inputDebugId`.
Viewer rerenders may preserve a batch only while the explicit chat, stream, and WebRTC session
identity is unchanged. A brief reliable-channel transition retains a not-yet-dispatched batch and
flushes it when that same input session becomes ready again. An unmount or target-identity change
discards pending text, and timer callbacks carry a batch generation so an obsolete callback cannot
flush text owned by a later surface. The host treats
`chatSessionId + streamId + webrtcSessionId + inputDebugId` as an
idempotency key for two minutes: concurrent or replayed copies await the first dispatch and are not
injected or persisted again, while a failed first dispatch releases the key for a safe retry.

Remote copy sends the platform shortcut globally (`Command+C` on macOS and `Ctrl+C` on Windows or
Linux). Before the shortcut, the viewer writes a unique sensitive sentinel to the remote clipboard,
then polls until the shortcut replaces it. Only the replaced value is written to the viewer's local
clipboard, so a slow terminal copy cannot return an older clipboard value after a fixed delay.

## Viewer and transport lifecycle

### Completed activity review and explicit focus

Clicking a completed browser, app, or desktop stream preview opens
`ActivityStreamDialog` on the latest captured visual frame with the persisted frame timeline
visible. Opening the dialog and selecting historical frames are review-only operations: they must
not activate the recorded browser tab, raise an application window, or change the user's current
foreground app.

The dialog owns the single explicit focus boundary. Its **Bring to front** action resolves the
target from backend-provided stream identity and calls the generated `p1_browser` or `p1_desktop`
client with user-initiated context. Browser targets use the recorded tab/window identity and
`focus_window: true`; app targets focus the recorded numeric window. Chat, workspace, session,
agent, and device identifiers remain routing and authorization context, never evidence that a
different target may be inferred or focused.

```mermaid
sequenceDiagram
  participant User
  participant Chat as Chat timeline
  participant Dialog as ActivityStreamDialog
  participant Frames as Persisted stream frames
  participant Tool as Generated browser/desktop client
  participant Target as Recorded tab or app window
  User->>Chat: Click completed visual activity
  Chat->>Dialog: Open with exact LiveStream
  Dialog->>Frames: Render latest frame and history
  Note over Dialog,Target: Foreground application remains unchanged
  User->>Dialog: Bring to front
  Dialog->>Tool: User-initiated focus request
  Tool->>Target: Activate exact recorded target
```

The Cloudflare Realtime transport is keyed only by `deviceId + streamId`. Workspace, chat session,
and agent values may accompany the request so the UI can navigate and the desktop can retain audit
context, but they are not stream identity and are never authorization evidence. Viewers pass
the consolidated user-to-device authorization boundary; publishers pass the managed-device
signature boundary. After those checks, one persistent publisher can fan out to every authorized
viewer of that device stream, including viewers opened from different chats or workspace pages.

```mermaid
flowchart LR
  D[Signed device publisher] --> S[Cloudflare SFU\ndeviceId + streamId]
  V1[Authorized viewer A] --> S
  V2[Authorized viewer B] --> S
  S --> V1
  S --> V2
  C[Chat / workspace / agent context] -. UI and input context only .-> V1
  C -. never stream identity .-> V2
```

Creating a viewer must not probe or hydrate a chat. Publisher discovery compares only device and
stream identity; each viewer's control commands use its authorized runtime API scope. This keeps
new-chat, existing-chat, and multi-tab
viewers on the same transport and removes chat lifecycle failures from desktop connectivity.

Viewer creation asks the device runtime to orchestrate the persistent publisher with a full
body-bound and path-bound public-worker signature. That internal control request is authenticated
by the consolidated remote middleware and must bypass viewer remote-session/2FA binding; it never
borrows a browser cookie. The same verified request object then reaches the remote-worker route
gate, which reuses the cached verification. Managed deployment derives the matching public key
from the worker signing key (or accepts an explicit public key), persists it in the managed
LaunchAgent, and treats a missing/mismatched grant as a plist repair condition on every rollout.

The supervisor-owned publisher is considered alive only when its renderer has a positive OS PID
and has answered its latest orchestration request. A renderer crash can leave an Electron
`BrowserWindow` object behind with PID `0`; that state is dead and the next orchestration replaces
it through one serialized lifecycle operation. The replacement must publish successfully before
the stale window is discarded. Every managed generation promotion scopes the publisher release
fingerprint to that generation. This forces an overlapping publisher replacement even when a
source fingerprint already matches a locally built candidate while the live renderer still has
the previous canonical bundle in memory.

Cloudflare may reject a recorded publisher with `track not found` even while that publisher's
local peer still reports a live track. The worker removes that invalid source record. When the next
viewer observes that no source record remains, its normal publisher orchestration carries a
one-shot `forceRestart` recovery signal. The supervisor replaces an already-ready publisher, but
does not replace a publisher which is still bootstrapping; this prevents parallel viewers from
churning cold capture. Viewer-side `track not found` and `publisher_not_ready` failures remain in
bounded backoff until the replacement registers. No agent, workspace, or chat identifier is added
to transport identity by this recovery path.

Canonical macOS promotion stages and validates the complete replacement bundle before changing
`/Applications/Aglit AI.app`. Commit uses the same-volume `renameatx_np(RENAME_SWAP)` operation so
the canonical path is never absent. Moving the live bundle to backup and then copying the new app
is prohibited: if Chromium restarts its GPU or network helper during that gap, helper resolution
fails and tears down the otherwise healthy generation and desktop stream.

Managed TCC repair is idempotent. If the app and helper grants already contain the expected signed
designated requirements, deployment does not rewrite the rows and does not reload `tccd`. When a
grant genuinely changes, dialog cleanup is limited to permission-warning processes created after
that reload; pre-existing dialogs are never terminated. Publisher readiness, rather than helper
startup alone, is the final capture proof.

The supervisor-owned publisher is also the capture-readiness authority during a runtime
generation rotation. When that publisher is alive, the replaceable API/UI candidate is gated on
its private health checks and public canary without starting a competing generation-local capture
helper. The same publisher remains available through the atomic cutover. A generation-local native
helper probe is used only when no persistent publisher lifecycle is available; running both capture
owners during promotion can make a healthy candidate fail with ScreenCaptureKit contention.

A browser tab owns a local WebRTC media peer only while it is visible. When the document becomes
hidden, the viewer closes its peer and remote provider session but preserves the last decoded
frame. Returning to the tab performs one foreground reconnect. First connect and reconnect both
look up the publisher source while creating the viewer session, and they send ICE as soon as the
first candidate is ready instead of waiting up to eight seconds for gathering to finish. While
that last decoded frame is still on screen, the connecting overlay stays hidden so reconnect does
not flash a spinner over the desktop. The same rule applies to a last audit snapshot while WebRTC is bootstrapping: paint
the last known desktop immediately and connect in the background. The overlay returns only when
there is no last frame to paint, or once live video is decoded again.

Reconnect timers, startup loops, and focus retries must remain idle while the document is hidden.

Direct desktop WebRTC first connect does not wait for the hidden host renderer to poll. Session
create emits on the in-process request bus; if that bus has no subscribers, the same process event
fallback still reaches Electron main. Main immediately forwards `remote-desktop:webrtc-request` to
the isolated host window, which accepts the offer regardless of chat session id, and that host keeps
a 1-second discovery poll only as fallback. Offer and answer send ICE as soon as the first candidate
is ready instead of waiting a full gathering timeout. A hidden product window may still back off to
5 seconds; the isolated host renderer must not.

```mermaid
sequenceDiagram
  participant Viewer as Remote viewer
  participant API as Desktop API
  participant Bus as Request bus
  participant Main as Electron main
  participant Host as Isolated host renderer
  Viewer->>API: create WebRTC session / offer
  API->>Bus: emitRemoteDesktopWebRtcRequest
  Bus->>Main: subscribed forwarder
  Main->>Host: remote-desktop:webrtc-request
  Host->>Host: startHostForRequest immediately
  Host-->>Viewer: host answer
  opt IPC miss or host still booting
    Host->>API: 1s pending-session poll fallback
  end
```

Sending a chat message must not unmount or restart an already-open desktop viewer. Message dispatch
can briefly expose an empty or ended live-stream snapshot while the session transitions back to
streaming. The chat stream selector retains the last running visual stream through that transient
state and replaces it only when a current running snapshot arrives or the session is explicitly
ended/stopped. This retention applies to both local desktop chat and public remote layouts.

```mermaid
sequenceDiagram
  participant User
  participant Chat as Chat runtime
  participant Store as Live-stream store
  participant View as Stream selector
  participant RTC as Mounted WebRTC viewer
  User->>Chat: Send message
  Chat->>Store: Mark session streaming
  Store-->>View: Transient empty / ended snapshot
  View-->>RTC: Retain last running desktop stream
  Store-->>View: Current running snapshot
  View-->>RTC: Reconcile without remount
```

Every publisher/viewer disconnect records a reason-coded diagnostic. It includes the peer, ICE,
signaling, and gathering states; reconnect delay and attempt; online/visibility state; capture-track
and input-channel state; selected candidate-pair RTT and available bitrate; RTP frame, packet, and
QP counters; and any thrown provider error. Publisher diagnostics cross the internal status IPC
boundary into the managed process log. Renderer termination separately records Chromium's exit
reason and code. This distinguishes transport loss, capture loss, renderer crashes, and deliberate
promotion cleanup without inferring a cause from memory pressure alone.

This boundary is important because each retained hidden peer allocates host-side ICE and DTLS,
capture, and renderer resources. Unbounded hidden peers can make input delivery progressively slow
and eventually take down the desktop generation, which simultaneously disconnects live streams,
terminal tools, and the MCP/SDK transport.

Remote signaling uses the typed runtime API over HTTP. An empty legacy WebRTC event read is held by
the authenticated device runtime for up to 25–30 seconds and returns immediately when an event
arrives. This retains the existing deny-by-default route middleware while avoiding a fresh public
auth/KV read every 250 ms. Cloudflare Realtime remains the primary media path; long polling is the
bounded compatibility path, not a second stream identity or automation stack.

The MCP stdio bridge and task-launched Codex
processes likewise use the supervisor-owned stable HTTP endpoint. The supervisor starts and health
checks a candidate on private ports, atomically changes its in-memory current target, gives
already-proxied requests a fixed 60-second overlap, and then stops the old generation.
New localhost SDK requests never follow chat/session routing pins and never
discover generation-specific ports from `deploy.json`.
IPC remains an explicitly requested compatibility mode only.

```mermaid
sequenceDiagram
  participant SDK as MCP / SDK client
  participant S as Stable supervisor :49118
  participant A as Active generation
  participant C as Candidate private ports
  S->>S: stage complete app beside live canonical app
  S->>C: start and health-check
  SDK->>S: request before swap
  S->>A: proxy
  S->>S: atomically swap app directories
  S->>S: atomic currentTarget = candidate
  SDK->>S: request after swap (same URL)
  S->>C: proxy
  S->>A: stop after fixed 15s grace
```

Remote bootstrap deduplicates an in-flight authorization check by the full
`deviceId:workspaceId:sessionId:view` scope. A second render for the same scope waits for the existing
check instead of creating duplicate auth, workspace, chat, frame, and stream requests. A different
scope is never collapsed into that request.

## Narrow stream layout

The new-chat page keeps the desktop stage mounted at every viewport width, including its
connecting and failure states. It never substitutes an employee thumbnail in the empty stage.
Existing conversations can use the shared collapsed-preview row when the window is `960px`
or narrower and no live or explicitly expanded stream exists. A narrow split pane on a wide
window does not force thumbnail mode. Selecting a conversation thumbnail opens its desktop;
new-chat resize preserves the primary stream and its connection status.

Fresh employee URLs omit workspace metadata. The server resolves the employee's single registered
workspace before constructing its authenticated bootstrap, including the workspace's desktop
owner. Without this context, the UI must wait rather than infer an owner or start the wrong desktop.

Realtime requests preserve the authentication mechanism established by the consolidated public
API middleware. Verified OAuth bearer requests remain OAuth requests; cookie-session requests
still require their validated session and matching CSRF token. Missing authentication provenance
must not be treated as OAuth. This prevents a successful bearer-authenticated `/api/users/me`
refresh from looping into `csrf_invalid` during viewer creation.

Publisher-presence WebSockets carry the selected device explicitly. After an authorized viewer
wakes a reusable publisher, the worker refreshes the device-side discovery lease from the verified
SFU source record. A warm publisher does not publish its tracks again, so discovery cannot depend
only on the original track-registration event. Stale provider tracks still use the existing
invalidation and publisher-restart path.

Local product verification (2026-09-08): the existing scoped chat at `console.aglit.app` showed
Desktop and Files side by side in the thumbnail row at a constrained split width, with zero
primary stream surfaces mounted. Clicking Desktop mounted one fullscreen primary surface;
Exit live stream restored the thumbnail row and zero primary surfaces. The thumbnail showed
Connecting during this check; advancing video was not part of the layout proof. Screenshot:
`/session-assets/root-agent/codex-cli-aglit/browsers/ext-codex-cli-aglit/screenshots/view-1788912989486.png`.
The two focused narrow-layout/thumbnail-selection Jest checks passed.

Thumbnail media uses `object-fit: contain` on a black surface. Any aspect-ratio letterboxing is
therefore black, never inherited white page chrome.

## Chat visual system

Remote and embedded chat panels are monochrome. Legacy timeline or approval components that still
emit slate utility classes are normalized only inside `.aglit-new-chat-embedded-panel` and
`.aglit-remote-chat-light-theme`; the normalization must not leak into unrelated dark application
surfaces.

Visual tool previews use one compact black icon/text header followed by one primary screenshot or
live surface. When an image is available, implementation IDs, window IDs, coordinate cards, raw
JSON, duplicate structured-preview images, and secondary image galleries are omitted. Text-first
results such as task details, todo lists, OCR text, and code/terminal output remain structured text
because that content is the result rather than redundant image metadata.

## Verification

- Employee rows: verify one row per `deviceId`, workspace buttons remain navigable, and same-name
  distinct device IDs are not collapsed.
- Health: pair selector screenshots with a current JSON health response and a current last-frame
  timestamp for the exact device.
- Input: record dispatch-to-visible-frame latency with a unique marker in a harmless app; require
  one persisted `type` action, one matching client `inputDebugId`/`seq`, the same explicit target
  identity, and no chat turn.
- Lifecycle: background and foreground the existing tab, confirm the hidden peer is closed without
  a remote terminate request, then confirm exactly one fresh live track after foregrounding.
- Publisher recovery: terminate the hidden publisher renderer, confirm status does not report PID
  `0` as alive, and verify the next orchestration creates one replacement and returns advancing
  video.
- Stale provider recovery: invalidate a published Cloudflare track, verify the worker removes the
  source, the next viewer replaces the already-ready publisher exactly once, and the same visible
  tab advances again without employee reselection.
- Publisher authorization: send a signed orchestration POST without a viewer remote-session
  cookie, verify the consolidated middleware accepts it, and verify an unsigned request still
  receives `401`/`403` before the supervisor handler.
- Media/control isolation: force Cloudflare's data-channel endpoint to return `502`, verify the
  dedicated control peer closes without mutating the media peer, video continues advancing, input
  is visibly unavailable, and no click/type HTTP request is issued. In the healthy case, verify the
  viewer's local input channel is attached by the publisher's separate control session and typing
  issues no HTTP input requests.
- Signaling load: with no pending events, verify one 25–30 second request replaces the previous
  250 ms polling loop and that a new answer/ICE event releases the request immediately.
- Layout: verify a viewport wider than 960px with a stage wider than 640px keeps the large stream,
  then narrow the viewport to 960px or the stage to 640px, select a thumbnail, and verify the large view appears only after selection.
- Styling: verify legacy cards and approval surfaces are black/white in the real chat while stream
  letterboxing and compact thumbnail padding remain black.


### Ended native capture recovery

A publisher process and its WebRTC peer can remain healthy after the native screen-capture track ends. An ended track must not satisfy capture reuse. The persistent renderer checks video-track liveness on orchestration and during its existing five-second reconciliation loop. Capture replacement is serialized with scope changes and suspension; it replaces the sender track in the existing peer, then releases the old capture. Failed replacements release only the new candidate capture and retry through the existing bounded capture/reconciliation path. Viewer and task identities remain intact.

```mermaid
sequenceDiagram
    participant Native as Native capture
    participant Publisher as Persistent publisher
    participant Peer as Existing WebRTC sender
    participant Viewer as Employee desktop viewer
    Native-->>Publisher: Video track ends
    Publisher->>Publisher: Reconcile and serialize liveness check
    Publisher->>Native: Acquire replacement capture
    Native-->>Publisher: Live video track
    Publisher->>Peer: Replace track
    Publisher->>Publisher: Release old capture
    Peer-->>Viewer: Resume frames on existing connection
```


## Whole-screen recovery for system dialogs

`p1_desktop` with `action: view, display: <get_displays id>` selects that entire display before app/window discovery. `appId: desktop` selects full-screen capture across displays. System dialogs can be controlled with `action: click, appId: desktop, coordinateSystem: screen, x, y`; no fabricated window ID is needed. Window-relative clicks retain their explicit window requirement. Capture proof and input annotations stay in the originating agent/session and display stream.

The generated per-action execution contracts retain JSON Schema unions and literal constraints; only provider-facing presentation schemas are flattened. The consolidated validation boundary rejects missing/invalid targets before side effects.

```mermaid
sequenceDiagram
  participant Agent
  participant Boundary as Tool validation
  participant Desktop
  participant OS
  Agent->>Boundary: view(display)
  Boundary->>Desktop: Validated explicit display
  Desktop->>OS: Capture display including system dialogs
  OS-->>Agent: Session-scoped screenshot and display geometry
  Agent->>Boundary: click(desktop, screen, x, y)
  Boundary->>Desktop: Validated global target
  Desktop->>OS: Global input using existing native helper
  Desktop-->>Agent: Display-scoped input proof
```

Employees with one registered device do not render a device picker. Multiple screen devices retain the existing picker; non-screen peripherals retain the existing capability list.

### Mobile fullscreen clipping recovery (September 9)

On the real Android AGLI-13 conversation, the video decoded at 1440×900 but only
32 CSS pixels were visible. The fullscreen desktop split rule reserved
`min(panel-width, 100vw - 2rem)` for the chat drawer. Its specificity overrode
the mobile expanded-stage rule even though the mobile drawer was hidden.
The split reservation now applies only at desktop widths (961px and above),
so the mobile stage occupies the viewport and preserves the existing player,
peer, and input controls. The focused existing desktop-resize regression also
checks that the reservation lives within the desktop media query.

Physical Android diagnosis verified the exact rule correction on the same live
production stream (stage 32→411 CSS pixels, right inset→0, decoded frames kept
advancing). This in-page diagnostic is not deployed-source proof. Canonical
console.aglit.app source validation uses the original Mike AGLI-13 in an owned
488px browser window; the source-layout gate passes (488px stage, right inset zero)
and its focused desktop regression passes. Local remote publisher discovery still
returns publisher_not_ready, so local video decoding is a separate open gate.
Owned local window closed. Production CSS rollout is running through the normal
public deployment wrapper; do not call the mobile feature complete before fresh
deployed phone visual verification, without the diagnostic CSS patch.

Production rollout completed with API version `c43a6c90-3919-4b52-8a82-e5073447895a`.
Fresh `B0p2ST8n.css` returns HTTP200 and contains the desktop media restriction.
Physical post-reload acceptance remains open until the phone owner records full
stream bounds, advancing frames and usable exit controls without CSS injection.
