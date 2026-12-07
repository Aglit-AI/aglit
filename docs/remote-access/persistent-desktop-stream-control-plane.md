# Persistent desktop stream control plane

## Physical host to its enrolled VM

The native host uses the existing authenticated local access bridge: an
owner-bound private VM connection exposed to the Console main frame through
declared IPC operations. Its product HTTP endpoint must be loopback-only. The
guest's consolidated SDK boundary validates its credential, enrolled device,
agent, and persisted session before issuing a code-owned request receipt.

For that receipt only, both WebRTC connection entry points choose an explicit
empty ICE server list without invoking the public ICE resolver. The session
store, discovery response, host, and viewer preserve this empty list, so local
video uses host candidates without public STUN discovery, TURN credential APIs,
or relay fallback. The same authenticated signaling and input scope checks
remain in force. Request fields cannot opt into this authority. Failure to form
a local candidate pair must remain visible instead of silently using a public
relay.

```mermaid
sequenceDiagram
  participant UI as Native Console main frame
  participant Host as Owner-bound local access bridge
  participant VM as Enrolled VM SDK boundary
  UI->>Host: Declared operation over protected IPC
  Host->>VM: Private authenticated connection
  VM->>VM: Verify enrollment and canonical session
  VM-->>Host: WebRTC session with iceServers=[]
  Host-->>UI: Session and local signaling
  UI->>VM: Direct WebRTC host candidate pair
```

This transport policy requires the matching guest backend and Console bundle.
Existing remote viewers retain their authenticated remote access service and
configured ICE/TURN policy. Console asset delivery, account services, and model
requests remain separate online services; the local transport policy is not an
offline guarantee for the whole product.

A remote managed publisher cannot call the viewer worker through loopback because loopback resolves on the publisher's machine. The local worker therefore requires `DEV_PUBLISHER_CALLBACK_ORIGIN` when it wakes a remote publisher. Set it to the existing authenticated HTTPS ingress for the local public API worker. It must be an origin only, with no credentials, path, query, or fragment. The dev launcher forwards this setting from its environment. If the ingress is absent or invalid, publisher wake fails explicitly.

Use `https://dev.aglit.ai` for current browser validation. The legacy runtime
bindings below must remain available until each background publisher is migrated
and verified against the same Dev control plane. Browser reachability alone does
not change these bindings.

The persistent desktop publisher must register with the same public API control plane used by its viewers. Production viewer and publisher state lives on `https://console.aglit.ai`; local-development viewer and publisher state lives on `https://console.aglit.app`.

Local development uses the development Electron runtime as its native capture bridge. That runtime trusts the signed local development CA and connects to the canonical `https://console.aglit.app` control plane. A packaged production runtime always remains on `https://console.aglit.ai`; request data cannot switch a packaged publisher into development.

```mermaid
sequenceDiagram
  participant Viewer as console.aglit.app viewer
  participant Worker as local public API
  participant Remote as localhost desktop bridge
  participant Supervisor as runtime supervisor
  participant Publisher as persistent publisher

  Viewer->>Worker: request viewer source
  Worker->>Remote: orchestrate publisher<br/>publicApiBaseUrl = authenticated HTTPS ingress
  Remote->>Supervisor: forward signed orchestration
  Supervisor->>Publisher: reconcile desired stream and origin
  Publisher->>Publisher: select console.aglit.app from development runtime identity
  Publisher->>Worker: signed publisher session and tracks
  Worker-->>Viewer: publisher session and video track
```

The browser route does not own publisher lifecycle. Route transitions only transfer presentation ownership between the expanded route and compact dock while the persistent viewer handoff preserves the media object. Production and local development use the same chat, stream, and transition components; only their control-plane host differs.

## Viewer signaling and media lifetime

The viewer's WebRTC signaling subscription can reconnect without starting a new
viewer session. Closing its server-sent events response stops the 15-second
heartbeat and unsubscribes from session changes; it does not delete the viewer
session. A closed signaling response alone does not show that the media
connection failed or that the host stopped encoding.

To verify teardown, measure active host encoders before and after closing the
viewer tab and after independently cutting media transport. Check that a brief
signaling interruption can still recover without ending a healthy viewer.

## Authenticated browser discovery

Browser publisher discovery uses `fetch` with the public auth headers and explicit
workspace, device and stream scope. A browser WebSocket cannot attach those headers;
header-authenticated clients previously received a 401 and retried five viewer
sessions while presenting the failure as a warming publisher.

The existing authenticated publisher-presence GET supports `Accept: text/event-stream`.
The desktop bridge sends an initial snapshot, then committed in-process lease updates.
It filters to its own managed-device identity and expires idle subscriptions after
30 seconds. Discovery shares in-flight requests only within the same auth and scope,
rejects expired or mismatched leases, and cancels its reader as soon as a publisher is
ready. Older bridges can supply the existing JSON snapshot. Neither path introduces
background history polling or an idle Durable Object subscription.

```mermaid
sequenceDiagram
  participant Web as Authenticated web viewer
  participant API as Public API access boundary
  participant Host as Authorized desktop bridge
  Web->>API: GET publisher presence (auth headers, scope, SSE)
  API->>Host: Signed worker identity after authorization
  Host-->>Web: Initial snapshot and readiness updates
  par Publisher startup
    Web->>API: Create one viewer session
    API->>Host: Warm publisher
  and Discovery
    Host-->>Web: Live publisher lease
  end
  Web->>Web: Cancel discovery reader
  Web->>API: Negotiate video and input
```

`publisher_not_ready` is not a stale video track and does not trigger the nested
1.5/3/6/10-second session-recreation ladder. Actual missing-track recovery remains.
This change preserves application encryption, device authorization and signed worker
identity. Release both the Public API web bundle and the desktop bridge for streaming
cold-start discovery; JSON compatibility alone cannot subscribe while a host warms.
