# Persistent desktop stream control plane

The persistent desktop publisher must register with the same public API control plane used by its viewers. Production viewer and publisher state lives on `https://app.aglit.ai`; local-development viewer and publisher state lives on `https://app.aglit.dev`.

Local development uses the development Electron runtime as its native capture bridge. That runtime trusts the signed local development CA and connects to the canonical `https://app.aglit.dev` control plane. A packaged production runtime always remains on `https://app.aglit.ai`; request data cannot switch a packaged publisher into development.

```mermaid
sequenceDiagram
  participant Viewer as app.aglit.dev viewer
  participant Worker as local public API
  participant Remote as localhost desktop bridge
  participant Supervisor as runtime supervisor
  participant Publisher as persistent publisher

  Viewer->>Worker: request viewer source
  Worker->>Remote: orchestrate publisher<br/>publicApiBaseUrl = loopback worker
  Remote->>Supervisor: forward signed orchestration
  Supervisor->>Publisher: reconcile desired stream and origin
  Publisher->>Publisher: select app.aglit.dev from development runtime identity
  Publisher->>Worker: signed publisher session and tracks
  Worker-->>Viewer: publisher session and video track
```

The browser route does not own publisher lifecycle. Route transitions only transfer presentation ownership between the expanded route and compact dock while the persistent viewer handoff preserves the media object. Production and local development use the same chat, stream, and transition components; only their control-plane host differs.
