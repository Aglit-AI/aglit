# OAuth browser sessions and desktop streams

Desktop viewers use authenticated HTTP for Realtime session creation and a cookie-authenticated WebSocket for publisher discovery. Browser WebSockets cannot attach an OAuth Authorization header.

The consolidated OAuth identity must remain OAuth when Realtime handlers consume it. Cookie-session requests still require their validated CSRF token; unknown identity provenance must not bypass that check.

For a same-origin HTTPS browser request to `/api/users/me`, a validated, non-impersonated OAuth identity is exchanged for the normal signed HttpOnly host session and its readable CSRF cookie. The registered user ID must match the authenticated identity. Cross-site requests, native requests without Fetch Metadata, model identities, and impersonation do not establish this browser session.

A restored same-origin HTTPS browser may authenticate with its validated public-session header while the host cookie is missing. `/api/users/me` reissues the signed cookie from that verified session without creating another session or repeating the session lookup. Cross-site requests and impersonated identities do not receive this handoff.

```mermaid
sequenceDiagram
    Browser->>API: GET /api/users/me with OAuth authorization
    API->>API: Validate OAuth and registered identity
    API-->>Browser: Signed HttpOnly session + CSRF cookie
    Browser->>API: Create viewer with session + CSRF
    Browser->>API: Open device-scoped publisher socket with session cookie
    API-->>Browser: Publisher source
    Browser->>SFU: Subscribe to video
```

Release acceptance requires fresh OAuth and existing cookie-session viewers, invalid-CSRF rejection, explicit device selection, publisher discovery, nonzero decoded video dimensions and advancing frame counters, plus reconnect after an idle publisher. Process readiness and HTTP 201 alone are insufficient. A failed video gate leaves stream acceptance open.

## Refresh and concurrent viewers

The September 18 simplification (`7514b1842`) replaced HTTP source discovery with a shared presence WebSocket and removed publisher heartbeats. The replacement device-side presence record still expired after 60 seconds, so a connected viewer could continue playing while a refreshed page or another client received no publisher. The socket also omitted its device routing query.

Keep the shared device-scoped socket and renew discovery after an authorized viewer wakes/reuses the publisher. This is connection-driven work, not periodic polling. Viewer cleanup must only close that viewer's SFU session; the shared publisher and other viewers remain alive. Regression coverage advances past lease expiry, connects another viewer to the same publisher, and closes the first independently.

Validate in local dev and production with two real browser clients: both decode advancing frames, refresh one after at least 60 seconds, verify the other keeps advancing, then close one and verify the remaining client and input. Repeat with a new page after publisher idle. Record exact request counts as well as video proof; retries must not become a polling storm.

Idle cleanup can also strand a publisher: local media closes before the remote session DELETE, and an ECONNRESET previously skipped the closed-state notification. Cleanup now publishes closed even on remote failure, the renderer clears its capture state in finally, and authorized wakes recheck renderer readiness instead of reusing an old scope acknowledgement. If orchestration reports success but the worker has no publisher registration, the worker requests one preserving lifecycle recovery before renewing discovery. This recovery runs on viewer demand, not a new polling timer.
