# OAuth browser sessions and desktop streams

Desktop viewers use authenticated HTTP for Realtime session creation and a cookie-authenticated WebSocket for publisher discovery. Browser WebSockets cannot attach an OAuth Authorization header.

The consolidated OAuth identity must remain OAuth when Realtime handlers consume it. Cookie-session requests still require their validated CSRF token; unknown identity provenance must not bypass that check.

For a same-origin HTTPS browser request to `/api/users/me`, a validated, non-impersonated OAuth identity is exchanged for the normal signed HttpOnly host session and its readable CSRF cookie. The registered user ID must match the authenticated identity. Cross-site requests, native requests without Fetch Metadata, model identities, and impersonation do not establish this browser session.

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
