# Local public-stack ownership and recovery

The hosted development proxy owns both sides of each forwarded connection. HTTP
request aborts and downstream response closure destroy the upstream request and
response, including paused SSE bodies. Upgraded connections bind error, end, and
close events in both directions before connecting. Normal request-body completion
does not cancel a response. A closed downstream receives no synthetic error response.

```mermaid
sequenceDiagram
    participant C as Hosted browser client
    participant P as Local host proxy
    participant W as Public worker or runtime
    C->>P: Open scoped stream or WebSocket
    P->>W: Forward through existing authenticated route
    W-->>P: Streaming response
    P-->>C: Forward with backpressure
    C->>P: Disconnect or abort
    P->>W: Destroy owned upstream request, response, or socket
    Note over P,W: Release paused buffers and both connection halves
```

If SSH or capture reports `No buffer space available`, check socket queues and
network buffers; low CPU and ordinary heap usage do not rule out socket pressure.
For a coordinated restart, identify the public owner and let the existing
supervisor replace it without interrupting the separate model service.

In the authenticated Staging UI, open and close an owned stream and verify that socket counts settle afterward.

The existing `scripts/dev/run-public-api-stack.sh` owns the shared public/model stack lock. `packages/public-api/infra/scripts/dev-local.js` owns the public listeners and its individual Wrangler workers. Desktop/Electron readiness and watcher handoff remain separate responsibilities.

A healthy listener set without a shared launcher still needs supervision: the launcher acquires the lock and monitors those existing services rather than exiting. Lock contention reuses an existing healthy owner.

The shared launcher supervises public and model services independently. A service exit retries after two seconds without terminating its healthy sibling. A previously running model service is reused; the launcher never takes ownership of its process merely because its port is present. A live public owner is allowed to finish startup and perform its own worker recovery instead of starting another owner. Launcher shutdown terminates only process trees it launched.

Local company-allowlist seeding starts asynchronously after the host proxy is listening and worker processes have started. It has a 120-second deadline that forcibly terminates only the seed's owned process tree, including children that ignore graceful termination; a failed seed retries after 60 seconds and reports elapsed time. Shutdown includes the seed process tree. HTTP readiness is separate from authorization-data readiness: existing consolidated authentication/authorization remains authoritative, missing records remain denied, and no permissive scoped fallback is introduced. These changes do not add routes, flags, servers, or deployment behavior.

```mermaid
sequenceDiagram
    participant L as Shared launcher
    participant P as Public owner
    participant W as Public workers and host proxy
    participant S as Local KV seed
    participant M as Model proxy
    L->>M: Reuse healthy service or supervise missing service
    L->>P: Start missing public owner
    P->>W: Start workers and host listener
    P->>S: Seed asynchronously with deadline
    Note over W,S: Auth middleware continues to deny missing authorization
    S-->>P: Success or failure with elapsed time
    opt Seed fails or exceeds deadline
        P->>S: Stop owned tree; retry after 60 seconds
    end
    opt Individual worker exits
        P->>W: Restart that worker after 2 seconds
    end
    opt Public owner exits
        L->>P: Restart after 2 seconds
        Note over L,M: Healthy model service stays running
    end
```

The public host proxy uses `resolveDevRemoteAccessOrigin(env)` from `packages/desktop-app/scripts/dev-user-data.js`, so its origin selection matches the desktop configuration. The existing shared-data flag selects the packaged stable remote listener on 49118; isolated mode defaults to 55218. Conflicting shared-mode origin overrides fail explicitly. Worker lifecycle validation must use isolated mode when checking continuity of the local desktop API.

## Verify recovery

Use a coordinated, isolated Dev session. Check an authenticated route before, during, and after an owned worker exits or the desktop restarts. Confirm the route recovers, unauthorized requests remain denied, and the model provider stays running. A successful listener restart does not prove uninterrupted availability. Slow or locked seed recovery and a live-but-hung owner are separate cases.
