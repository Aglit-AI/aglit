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

On September 10, missing peer cleanup retained 101 upstream connections and 188
closed descriptors in the local host proxy. It held about 55.6 MB of unread TCP
receive queues; its worker held another 33.7 MB receive and 14 MB send. macOS network
buffer use reached 98.3%, causing `No buffer space available` in SSH and capture.
Gracefully terminating only the identified `dev-local.js` owner let the existing
per-service supervisor replace the public stack. Usage settled at 7.8%, the hosted
origin returned HTTP 200, and the separate model proxy, packaged app, Chrome, and
SSH forwards remained alive. Low CPU and ordinary JS heap size do not establish
that streaming network buffers are healthy.

Focused real-socket regression tests cover aborted streaming responses, aborts
before upstream headers, complete ordinary responses, and disconnects from either
side of upgraded connections in
`packages/public-api/infra/scripts/local-proxy-lifecycle.test.js`. Product validation
must additionally exercise the authenticated hosted UI and verify socket counts
settle after closing its owned stream.

The existing `scripts/dev/run-public-api-stack.sh` owns the shared public/model stack lock. `packages/public-api/infra/scripts/dev-local.js` owns the public listeners and its individual Wrangler workers. Desktop/Electron readiness and watcher handoff remain separate responsibilities.

A healthy listener set without a shared launcher still needs supervision: the launcher acquires the lock and monitors those existing services rather than exiting. Lock contention reuses an existing healthy owner.

If a launcher dies between creating its lock directory and recording its PID, another launcher reclaims the empty-owner lock only after ten seconds. A valid owner PID is not reclaimed by this fallback; if directory removal fails, the contender remains on the normal wait path.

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

## Validation checkpoint — 2026-09-07

This is an implementation checkpoint, not completed recovery proof. No runtime reload, deployment, competing server, unit test, or broad build was performed.

- `node --check packages/public-api/infra/scripts/dev-local.js` and `bash -n scripts/dev/run-public-api-stack.sh` passed (`LIFECYCLE_SYNTAX_OK`, inspected tool execution `454e9d9b-b5fc-42c6-92a2-7c47db2240e1`).
- Existing-service baseline at 23:20:50 UTC: `https://console.aglit.app/` HTTP 200 in 1.088721 seconds; 8788 owner PID 67251, 8787 worker PID 69811, 8789 worker PID 69807, model listener PID 805. Evidence: `df8468c4-e192-44b1-b88c-c4f9bb28e690`. This is reachability evidence, not authenticated UI or recovery proof.
- Dedicated background verification tab 694852919, window 694852808, was opened at the hosted product and redirected to the device/workspace chats route. Repeated view attempts failed with native-host timeout or debugger-busy; JavaScript inspection also failed with native messaging timeout (`0c104a34-26fa-4b71-ad79-0a4db8bbf13d`). No screenshot was accepted or claimed as proof.
- Parent AGLE-2181 was notified of script ownership and asked to coordinate canonical public-stack replacement and desktop-only restart. The healthy services were left running while shared runtime work remained active.

Additional live checks at 23:23–23:25 UTC: the original wrapper PID 68030 in tmux pane `%10` owns model PID 68070 on port 55280; it does not own public PID 67251. PID 805 on 49280 is a separate packaged model service and must not be confused with the local model. The wrapper and its model children share process group 68030 and tty `ttys060`; do not kill/respawn that pane casually because terminal hangup could disrupt active providers. Wrapper syntax passed again after retaining supervision of healthy adopted listeners (tool `0cdee7a2-5092-4dce-b4de-1390387839ff`). At 23:25:26 UTC the unauthenticated hosted device/workspace chats route returned HTTP 401 in 0.552471 seconds (tool `37f61f06-300a-4f76-8bca-a55847be84ee`). The same-tab browser capture, including the requested alternate browser capture path, still failed with native-host timeout (`c1241412-9cde-487a-8970-f4f3800aefef`). None of these checks validates the unloaded patch.

At 23:35 UTC, the task-owned idle verification tab 694852919 was closed through the background browser tool; completion confirmed it closed with 16 tabs remaining. Other users' and agents' tabs were preserved. The parent coordination follow-up (`983f1610-4399-4e49-b2c0-cbfd8bd28954`) requests a canonical reload/handoff that preserves the model provider process group. Validation remains pending; no shared pane was respawned and no recovery success is claimed.

At 23:43 UTC, the public origin was consolidated through the shared resolver and the seed deadline was tightened to force termination of its owned tree. Final `node --check`, `bash -n`, and scoped `git diff --check` passed with the terminal prompt restored (`c450117d-c83f-4b8f-a9cb-81dacfbdc8b4`). The prior owned verification tab 694852919 is now unavailable (`73c842fc-8cdf-424a-9e84-c7e5744e0ba7`); no other tab was captured. Runtime changes still require the parent's coordinated validation window. These are supporting checks, not live acceptance proof.

At 00:32–00:34 UTC on September 8, the hosted root returned HTTP 200 (`a41e75a7-8e73-4cd5-8205-d798e9c8ed85`), and both launcher syntax checks passed with `LIFECYCLE_SYNTAX_OK` and a restored prompt (`40613d4c-2f5b-4b56-b1c9-d3e91bceed7b`). Device metrics reported 96% CPU across eight saturated cores (`54970160-bb68-4b36-b51c-985e01f5524c`). The task chat tab 694852932 could not be captured in background: CDP screenshot failed, and debugger attachment attempted to resolve the Chrome window as an Electron OS window (`5598ce10-b0fd-4ddd-a7c7-9fcfd3506697`, `c848ee9b-4a2c-446e-9bba-83b042612bd0`). No foreground fallback, service restart, or deployment was performed. Resource diagnosis and the coordinated validation window were requested from the active runtime owner (`c445e698-7ab7-4aa7-b321-8d655ca0f55c`). All acceptance todos remain open; these observations do not establish worker-loss or desktop-restart continuity.

Subsequent persisted runtime evidence supersedes the earlier unloaded-patch checkpoints above. The canonical launcher loaded the changes at 00:08:39 UTC on September 8. The package README records individual-worker replacement and full-owner replacement, including observed failures during startup and unchanged model PIDs 805 and 68070. Full-owner evidence `f41428f4-aa1f-4544-be84-66964fe89131` was inspected again at 00:40 UTC: owner 18373 received SIGTERM at 00:18:50; replacement owner 34771 and workers 34878/34883 acquired the expected ports, while both model listeners remained. This establishes replacement, not uninterrupted availability. See `packages/public-api/README.md` for the full timing and subsequent HTTP evidence. Coordination correction at 00:48 UTC: no native coordinator session or active validation lease has been established; the relay session is not an owner. Parent AGLE-2181 was asked to explicitly own coordinated launcher/Vite/desktop routing, with AGLE-2182 owning subsequent public-worker validation. Do not infer a held lease from earlier relayed claims. Fresh exact-token environment inspection of public owner 34771 shows the shared-data flag absent but explicit remote origin http://127.0.0.1:49118 and port 49118 (`792e13ee-80e7-4065-aa98-1cbd0577de20`). The resolver gives that explicit origin precedence, so current HTTP checks exercise the packaged backend and cannot establish local 55218 desktop continuity. The restored task tab is 694853139 in window 694853120; background capture failed with native-host timeout and the alternate capture reported another debugger operation (`e810217e-e627-4369-8784-0ea8f8f3afa0`, `b40fbce0-a207-4290-9db9-da6c035045fd`). No settings were changed and no recording is active.

Remaining acceptance: record authenticated hosted product before/during/after public-worker loss and desktop-only restart; verify bounded slow/locked seed recovery; pair inspected UI images/recording with timed HTTP and unchanged provider PID evidence. Verify unauthenticated scoped requests remain 401/403 during warmup and after recovery. A live-but-hung owner and total shared-launcher loss remain distinct from service-exit recovery; do not claim either is covered by the current checks.
