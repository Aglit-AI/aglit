# Persistent desktop stream control plane

A remote managed publisher cannot call the viewer worker through loopback because loopback resolves on the publisher's machine. The local worker therefore requires `DEV_PUBLISHER_CALLBACK_ORIGIN` when it wakes a remote publisher. Set it to the existing authenticated HTTPS ingress for the local public API worker. It must be an origin only, with no credentials, path, query, or fragment. The dev launcher forwards this setting from its environment. If the ingress is absent or invalid, publisher wake fails explicitly.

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
