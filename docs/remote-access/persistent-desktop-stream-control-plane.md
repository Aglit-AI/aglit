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
